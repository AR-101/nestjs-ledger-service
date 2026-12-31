import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { formatMinor } from '../common/money';
import { parseAmountOrThrow } from '../common/parse-amount';
import { balanceOf } from '../accounts/accounts.service';
import { PG_POOL } from '../database/database.module';
import { CreateDepositDto } from './dto/create-deposit.dto';
import { CreateRefundDto } from './dto/create-refund.dto';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { computeRefundAmountMinor } from './refund-policy';

export interface EntryView {
  id: string;
  accountId: string;
  direction: 'debit' | 'credit';
  amount: string;
  currency: string;
}

export interface TransactionView {
  id: string;
  kind: 'transfer' | 'refund' | 'deposit';
  description: string | null;
  idempotencyKey: string | null;
  reversesTransactionId: string | null;
  createdAt: string;
  entries: EntryView[];
}

interface AccountRow {
  id: string;
  owner_id: string;
  currency: string;
}

interface TransactionRow {
  id: string;
  kind: 'transfer' | 'refund' | 'deposit';
  description: string | null;
  idempotency_key: string | null;
  reverses_transaction_id: string | null;
  created_at: Date;
}

interface EntryRow {
  id: string;
  account_id: string;
  direction: 'debit' | 'credit';
  amount_minor: string;
  currency: string;
}

const UNIQUE_VIOLATION = '23505';

/** The system user that owns the external funding accounts. Created by migration 0002. */
export const FUNDING_USER_ID = '00000000-0000-0000-0000-000000000001';

@Injectable()
export class TransfersService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Moves money between two accounts the caller owns, as one balanced double-entry transaction.
   * Passing the same Idempotency-Key twice returns the original transaction instead of moving
   * money twice.
   */
  async createTransfer(
    userId: string,
    dto: CreateTransferDto,
    idempotencyKey?: string,
  ): Promise<TransactionView> {
    if (dto.fromAccountId === dto.toAccountId) {
      throw new BadRequestException('fromAccountId and toAccountId must be different accounts');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const accounts = await this.lockAccounts(client, [dto.fromAccountId, dto.toAccountId]);
      const from = accounts.get(dto.fromAccountId);
      const to = accounts.get(dto.toAccountId);
      // The sender must own the account the money leaves. The recipient can be anyone.
      if (!from || !to || from.owner_id !== userId) {
        throw new NotFoundException('Account not found');
      }

      const currency = from.currency.trim();
      if (currency !== to.currency.trim()) {
        throw new BadRequestException('Both accounts must use the same currency');
      }

      const amountMinor = parseAmountOrThrow(dto.amount, currency);

      if (idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(client, userId, idempotencyKey);
        if (existing) {
          await client.query('COMMIT');
          return this.loadTransaction(existing.id);
        }
      }

      const senderBalance = await balanceOf(client, from.id);
      if (senderBalance < amountMinor) {
        throw new UnprocessableEntityException('Insufficient funds for this transfer');
      }

      const transactionId = await this.insertTransaction(client, {
        ownerId: userId,
        kind: 'transfer',
        idempotencyKey: idempotencyKey ?? null,
        description: dto.description ?? null,
        reversesTransactionId: null,
      });

      await this.insertEntry(client, transactionId, from.id, 'debit', amountMinor, currency);
      await this.insertEntry(client, transactionId, to.id, 'credit', amountMinor, currency);

      await client.query('COMMIT');
      return this.loadTransaction(transactionId);
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === UNIQUE_VIOLATION && idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(this.pool, userId, idempotencyKey);
        if (existing) {
          return this.loadTransaction(existing.id);
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Reverses all or part of a transfer. The money goes back from the original receiver to the
   * original sender, and the receiver must have the balance to cover it.
   */
  async createRefund(
    userId: string,
    transferId: string,
    dto: CreateRefundDto,
    idempotencyKey?: string,
  ): Promise<TransactionView> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const original = await client.query<TransactionRow>(
        `SELECT id, kind, description, idempotency_key, reverses_transaction_id, created_at
           FROM ledger_transactions
          WHERE id = $1 AND owner_id = $2
          FOR UPDATE`,
        [transferId, userId],
      );
      if (original.rowCount === 0) {
        throw new NotFoundException('Transaction not found');
      }
      if (original.rows[0].kind !== 'transfer') {
        throw new BadRequestException('Only transfers can be refunded');
      }

      if (idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(client, userId, idempotencyKey);
        if (existing) {
          await client.query('COMMIT');
          return this.loadTransaction(existing.id);
        }
      }

      const legs = await client.query<EntryRow>(
        `SELECT id, account_id, direction, amount_minor, currency
           FROM ledger_entries
          WHERE transaction_id = $1`,
        [transferId],
      );
      const debitLeg = legs.rows.find((row) => row.direction === 'debit');
      const creditLeg = legs.rows.find((row) => row.direction === 'credit');
      if (!debitLeg || !creditLeg) {
        throw new ConflictException('Transaction is not a balanced transfer');
      }

      const currency = debitLeg.currency.trim();
      const originalAmountMinor = BigInt(debitLeg.amount_minor);

      const refunded = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(e.amount_minor), 0)::text AS total
           FROM ledger_entries e
           JOIN ledger_transactions t ON t.id = e.transaction_id
          WHERE t.reverses_transaction_id = $1 AND e.direction = 'credit'`,
        [transferId],
      );
      const alreadyRefundedMinor = BigInt(refunded.rows[0].total);

      const amountMinor = computeRefundAmountMinor({
        requestedAmount: dto.amount,
        currency,
        originalAmountMinor,
        alreadyRefundedMinor,
      });

      // The original receiver pays the money back, so it must hold it.
      const accounts = await this.lockAccounts(client, [debitLeg.account_id, creditLeg.account_id]);
      const receiverAccount = accounts.get(creditLeg.account_id);
      if (!receiverAccount) {
        throw new NotFoundException('Account not found');
      }
      const receiverBalance = await balanceOf(client, creditLeg.account_id);
      if (receiverBalance < amountMinor) {
        throw new UnprocessableEntityException(
          'The receiving account does not have enough balance to cover this refund',
        );
      }

      const refundId = await this.insertTransaction(client, {
        ownerId: userId,
        kind: 'refund',
        idempotencyKey: idempotencyKey ?? null,
        description: dto.description ?? `Refund of transaction ${transferId}`,
        reversesTransactionId: transferId,
      });

      await this.insertEntry(client, refundId, creditLeg.account_id, 'debit', amountMinor, currency);
      await this.insertEntry(client, refundId, debitLeg.account_id, 'credit', amountMinor, currency);

      await client.query('COMMIT');
      return this.loadTransaction(refundId);
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === UNIQUE_VIOLATION && idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(this.pool, userId, idempotencyKey);
        if (existing) {
          return this.loadTransaction(existing.id);
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Credits an account from the external funding account for its currency. This is how money
   * enters the ledger; there is no card processing behind it.
   */
  async createDeposit(
    userId: string,
    accountId: string,
    dto: CreateDepositDto,
    idempotencyKey?: string,
  ): Promise<TransactionView> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const account = await client.query<AccountRow>(
        `SELECT id, owner_id, currency FROM accounts WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [accountId, userId],
      );
      if (account.rowCount === 0) {
        throw new NotFoundException('Account not found');
      }
      const currency = account.rows[0].currency.trim();
      const amountMinor = parseAmountOrThrow(dto.amount, currency);

      if (idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(client, userId, idempotencyKey);
        if (existing) {
          await client.query('COMMIT');
          return this.loadTransaction(existing.id);
        }
      }

      const funding = await client.query<{ id: string }>(
        `SELECT id FROM accounts WHERE owner_id = $1 AND currency = $2`,
        [FUNDING_USER_ID, currency],
      );
      if (funding.rowCount === 0) {
        throw new ConflictException(`No funding account exists for ${currency}`);
      }

      const transactionId = await this.insertTransaction(client, {
        ownerId: userId,
        kind: 'deposit',
        idempotencyKey: idempotencyKey ?? null,
        description: dto.description ?? 'Deposit from external funding account',
        reversesTransactionId: null,
      });

      await this.insertEntry(client, transactionId, funding.rows[0].id, 'debit', amountMinor, currency);
      await this.insertEntry(client, transactionId, accountId, 'credit', amountMinor, currency);

      await client.query('COMMIT');
      return this.loadTransaction(transactionId);
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === UNIQUE_VIOLATION && idempotencyKey) {
        const existing = await this.findTransactionByIdempotencyKey(this.pool, userId, idempotencyKey);
        if (existing) {
          return this.loadTransaction(existing.id);
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async getForOwner(userId: string, transactionId: string): Promise<TransactionView> {
    const { rows } = await this.pool.query<TransactionRow>(
      `SELECT id, kind, description, idempotency_key, reverses_transaction_id, created_at
         FROM ledger_transactions
        WHERE id = $1 AND owner_id = $2`,
      [transactionId, userId],
    );
    if (rows.length === 0) {
      throw new NotFoundException('Transaction not found');
    }
    return this.toView(rows[0]);
  }

  /**
   * Locks the given accounts in a stable order. Two transfers in opposite directions therefore
   * take their row locks in the same order and cannot deadlock each other.
   */
  private async lockAccounts(
    client: PoolClient,
    accountIds: string[],
  ): Promise<Map<string, AccountRow>> {
    const unique = Array.from(new Set(accountIds));
    const { rows } = await client.query<AccountRow>(
      `SELECT id, owner_id, currency
         FROM accounts
        WHERE id = ANY($1::uuid[])
        ORDER BY id
        FOR UPDATE`,
      [unique],
    );
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async findTransactionByIdempotencyKey(
    client: Pool | PoolClient,
    userId: string,
    idempotencyKey: string,
  ): Promise<{ id: string } | null> {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM ledger_transactions WHERE owner_id = $1 AND idempotency_key = $2`,
      [userId, idempotencyKey],
    );
    return rows.length > 0 ? rows[0] : null;
  }

  private async insertTransaction(
    client: PoolClient,
    values: {
      ownerId: string;
      kind: 'transfer' | 'refund' | 'deposit';
      idempotencyKey: string | null;
      description: string | null;
      reversesTransactionId: string | null;
    },
  ): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO ledger_transactions (owner_id, kind, idempotency_key, description, reverses_transaction_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        values.ownerId,
        values.kind,
        values.idempotencyKey,
        values.description,
        values.reversesTransactionId,
      ],
    );
    return rows[0].id;
  }

  private async insertEntry(
    client: PoolClient,
    transactionId: string,
    accountId: string,
    direction: 'debit' | 'credit',
    amountMinor: bigint,
    currency: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5)`,
      [transactionId, accountId, direction, amountMinor.toString(), currency],
    );
  }

  private async loadTransaction(transactionId: string): Promise<TransactionView> {
    const { rows } = await this.pool.query<TransactionRow>(
      `SELECT id, kind, description, idempotency_key, reverses_transaction_id, created_at
         FROM ledger_transactions
        WHERE id = $1`,
      [transactionId],
    );
    if (rows.length === 0) {
      throw new NotFoundException('Transaction not found');
    }
    return this.toView(rows[0]);
  }

  private async toView(row: TransactionRow): Promise<TransactionView> {
    const entries = await this.pool.query<EntryRow>(
      `SELECT id, account_id, direction, amount_minor, currency
         FROM ledger_entries
        WHERE transaction_id = $1
        ORDER BY id`,
      [row.id],
    );

    return {
      id: row.id,
      kind: row.kind,
      description: row.description,
      idempotencyKey: row.idempotency_key,
      reversesTransactionId: row.reverses_transaction_id,
      createdAt: row.created_at.toISOString(),
      entries: entries.rows.map((entry) => ({
        id: entry.id,
        accountId: entry.account_id,
        direction: entry.direction,
        amount: formatMinor(BigInt(entry.amount_minor), entry.currency.trim()),
        currency: entry.currency.trim(),
      })),
    };
  }
}

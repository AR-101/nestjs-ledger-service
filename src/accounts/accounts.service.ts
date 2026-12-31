import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { PG_POOL } from '../database/database.module';
import { formatMinor } from '../common/money';
import { CreateAccountDto } from './dto/create-account.dto';

export interface AccountView {
  id: string;
  name: string;
  currency: string;
  balance: string;
  createdAt: string;
}

export interface LedgerEntryView {
  id: string;
  transactionId: string;
  direction: 'debit' | 'credit';
  amount: string;
  currency: string;
  createdAt: string;
}

interface AccountRow {
  id: string;
  name: string;
  currency: string;
  balance_minor: string;
  created_at: Date;
}

interface EntryRow {
  id: string;
  transaction_id: string;
  direction: 'debit' | 'credit';
  amount_minor: string;
  currency: string;
  created_at: Date;
}

/**
 * Balance of an account is credits minus debits: a transfer debits the sender and credits the
 * receiver, so money moving out reduces a balance and money moving in increases it.
 */
export const BALANCE_SQL = `
  SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_minor ELSE -amount_minor END), 0)::text
    FROM ledger_entries
   WHERE account_id = $1
`;

export async function balanceOf(client: PoolClient | Pool, accountId: string): Promise<bigint> {
  const { rows } = await client.query<{ balance: string }>(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_minor ELSE -amount_minor END), 0)::text AS balance
       FROM ledger_entries
      WHERE account_id = $1`,
    [accountId],
  );
  return BigInt(rows[0].balance);
}

@Injectable()
export class AccountsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(userId: string, dto: CreateAccountDto): Promise<AccountView> {
    const { rows } = await this.pool.query<AccountRow>(
      `INSERT INTO accounts (owner_id, name, currency)
       VALUES ($1, $2, $3)
       RETURNING id, name, currency, created_at, '0' AS balance_minor`,
      [userId, dto.name.trim(), dto.currency],
    );
    return this.toView(rows[0]);
  }

  async listForOwner(userId: string): Promise<AccountView[]> {
    const { rows } = await this.pool.query<AccountRow>(
      `SELECT a.id,
              a.name,
              a.currency,
              a.created_at,
              COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_minor ELSE -e.amount_minor END), 0)::text
                AS balance_minor
         FROM accounts a
         LEFT JOIN ledger_entries e ON e.account_id = a.id
        WHERE a.owner_id = $1
        GROUP BY a.id
        ORDER BY a.created_at, a.id`,
      [userId],
    );
    return rows.map((row) => this.toView(row));
  }

  async getForOwner(userId: string, accountId: string): Promise<AccountView> {
    const { rows } = await this.pool.query<AccountRow>(
      `SELECT a.id,
              a.name,
              a.currency,
              a.created_at,
              COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_minor ELSE -e.amount_minor END), 0)::text
                AS balance_minor
         FROM accounts a
         LEFT JOIN ledger_entries e ON e.account_id = a.id
        WHERE a.owner_id = $1 AND a.id = $2
        GROUP BY a.id`,
      [userId, accountId],
    );
    if (rows.length === 0) {
      throw new NotFoundException('Account not found');
    }
    return this.toView(rows[0]);
  }

  async listEntries(
    userId: string,
    accountId: string,
    limit: number,
    before?: string,
  ): Promise<LedgerEntryView[]> {
    await this.getForOwner(userId, accountId);

    const { rows } = await this.pool.query<EntryRow>(
      `SELECT id, transaction_id, direction, amount_minor, currency, created_at
         FROM ledger_entries
        WHERE account_id = $1
          AND ($2::bigint IS NULL OR id < $2::bigint)
        ORDER BY id DESC
        LIMIT $3`,
      [accountId, before ?? null, limit],
    );

    return rows.map((row) => ({
      id: row.id,
      transactionId: row.transaction_id,
      direction: row.direction,
      amount: formatMinor(BigInt(row.amount_minor), row.currency.trim()),
      currency: row.currency.trim(),
      createdAt: row.created_at.toISOString(),
    }));
  }

  private toView(row: AccountRow): AccountView {
    const currency = row.currency.trim();
    return {
      id: row.id,
      name: row.name,
      currency,
      balance: formatMinor(BigInt(row.balance_minor), currency),
      createdAt: row.created_at.toISOString(),
    };
  }
}

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { runMigrations } from '../src/database/migrator';
import { FUNDING_USER_ID } from '../src/transfers/transfers.service';

const SYSTEM_USER_ID = FUNDING_USER_ID;

describe('ledger-service (e2e)', () => {
  let app: INestApplication;
  let pool: Pool;

  let aliceToken: string;
  let bobToken: string;
  let aliceWalletId: string;
  let aliceSavingsId: string;
  let aliceEurId: string;
  let bobWalletId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const register = async (email: string, password: string) => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password })
      .expect(201);
    return response.body.accessToken as string;
  };

  const createAccount = async (token: string, name: string, currency = 'USD') => {
    const response = await request(app.getHttpServer())
      .post('/accounts')
      .set(auth(token))
      .send({ name, currency })
      .expect(201);
    return response.body.id as string;
  };

  const deposit = async (token: string, accountId: string, amount: string) => {
    await request(app.getHttpServer())
      .post(`/accounts/${accountId}/deposits`)
      .set(auth(token))
      .send({ amount })
      .expect(201);
  };

  const balanceOf = async (token: string, accountId: string) => {
    const response = await request(app.getHttpServer())
      .get(`/accounts/${accountId}`)
      .set(auth(token))
      .expect(200);
    return response.body.balance as string;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await runMigrations(pool);
    await pool.query('DELETE FROM ledger_entries');
    await pool.query('DELETE FROM ledger_transactions');
    await pool.query('DELETE FROM accounts WHERE owner_id <> $1', [SYSTEM_USER_ID]);
    await pool.query('DELETE FROM users WHERE id <> $1', [SYSTEM_USER_ID]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    aliceToken = await register('alice@example.com', 'alice-password-1');
    bobToken = await register('bob@example.com', 'bob-password-123');

    aliceWalletId = await createAccount(aliceToken, 'Alice wallet');
    aliceSavingsId = await createAccount(aliceToken, 'Alice savings');
    aliceEurId = await createAccount(aliceToken, 'Alice euro wallet', 'EUR');
    bobWalletId = await createAccount(bobToken, 'Bob wallet');

    await deposit(aliceToken, aliceWalletId, '500.00');
    await deposit(aliceToken, aliceSavingsId, '1000.00');
    await deposit(bobToken, bobWalletId, '25.00');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('reports health', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200);
    expect(response.body).toEqual({ status: 'ok', database: 'reachable' });
  });

  describe('auth', () => {
    it('rejects a duplicate email', async () => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: 'alice@example.com', password: 'another-password' })
        .expect(409);
    });

    it('rejects a password that is too short', async () => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: 'short@example.com', password: 'short' })
        .expect(400);
    });

    it('logs in with the right password', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'alice@example.com', password: 'alice-password-1' })
        .expect(200);
      expect(response.body.accessToken).toBeDefined();
    });

    it('rejects a wrong password and an unknown email the same way', async () => {
      const wrongPassword = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'alice@example.com', password: 'not-the-password' })
        .expect(401);
      const unknownEmail = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: 'not-the-password' })
        .expect(401);
      expect(wrongPassword.body.message).toBe(unknownEmail.body.message);
    });

    it('requires a token on protected routes', async () => {
      await request(app.getHttpServer()).get('/accounts').expect(401);
      await request(app.getHttpServer()).get('/accounts').set(auth('not-a-jwt')).expect(401);
    });
  });

  describe('accounts', () => {
    it('lists accounts with their balances', async () => {
      const response = await request(app.getHttpServer())
        .get('/accounts')
        .set(auth(aliceToken))
        .expect(200);

      const byId = new Map(response.body.map((account: { id: string }) => [account.id, account]));
      expect(byId.get(aliceWalletId)).toMatchObject({ balance: '500.00', currency: 'USD' });
      expect(byId.get(aliceSavingsId)).toMatchObject({ balance: '1000.00' });
      expect(byId.get(aliceEurId)).toMatchObject({ balance: '0.00', currency: 'EUR' });
      expect(byId.size).toBe(3);
    });

    it('does not let one user read another user\'s account', async () => {
      await request(app.getHttpServer())
        .get(`/accounts/${aliceWalletId}`)
        .set(auth(bobToken))
        .expect(404);
      await request(app.getHttpServer())
        .get(`/accounts/${aliceWalletId}/entries`)
        .set(auth(bobToken))
        .expect(404);
      await request(app.getHttpServer())
        .post(`/accounts/${aliceWalletId}/deposits`)
        .set(auth(bobToken))
        .send({ amount: '10.00' })
        .expect(404);
    });

    it('rejects an unknown account id', async () => {
      await request(app.getHttpServer())
        .get('/accounts/2b1f2f0e-0000-4000-8000-000000000000')
        .set(auth(aliceToken))
        .expect(404);
    });

    it('rejects an unsupported currency', async () => {
      await request(app.getHttpServer())
        .post('/accounts')
        .set(auth(aliceToken))
        .send({ name: 'Crypto wallet', currency: 'BTC' })
        .expect(400);
    });

    it('lists ledger entries newest first', async () => {
      const response = await request(app.getHttpServer())
        .get(`/accounts/${aliceWalletId}/entries?limit=1`)
        .set(auth(aliceToken))
        .expect(200);
      expect(response.body).toHaveLength(1);
      expect(response.body[0]).toMatchObject({ direction: 'credit', amount: '500.00' });
    });
  });

  describe('transfers', () => {
    it('moves money between two accounts', async () => {
      const response = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: bobWalletId, amount: '120.50' })
        .expect(201);

      expect(response.body.kind).toBe('transfer');
      expect(response.body.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountId: aliceWalletId, direction: 'debit', amount: '120.50' }),
          expect.objectContaining({ accountId: bobWalletId, direction: 'credit', amount: '120.50' }),
        ]),
      );

      expect(await balanceOf(aliceToken, aliceWalletId)).toBe('379.50');
      expect(await balanceOf(bobToken, bobWalletId)).toBe('145.50');
    });

    it('rejects a transfer larger than the balance and moves nothing', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: bobWalletId, amount: '99999.00' })
        .expect(422);

      expect(await balanceOf(aliceToken, aliceWalletId)).toBe('379.50');
      expect(await balanceOf(bobToken, bobWalletId)).toBe('145.50');
    });

    it('rejects a transfer to the same account', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: aliceWalletId, amount: '1.00' })
        .expect(400);
    });

    it('rejects a transfer between different currencies', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: aliceEurId, amount: '1.00' })
        .expect(400);
    });

    it('rejects an amount with too many decimal places', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: bobWalletId, amount: '1.005' })
        .expect(400);
    });

    it('rejects unknown fields', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({
          fromAccountId: aliceWalletId,
          toAccountId: bobWalletId,
          amount: '1.00',
          fee: '0.50',
        })
        .expect(400);
    });

    it('does not let a user spend from an account they do not own', async () => {
      await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(bobToken))
        .send({ fromAccountId: aliceWalletId, toAccountId: bobWalletId, amount: '1.00' })
        .expect(404);
    });

    it('treats a repeated Idempotency-Key as the same transfer', async () => {
      const key = 'transfer-idempotency-1';
      const first = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .set('Idempotency-Key', key)
        .send({ fromAccountId: aliceSavingsId, toAccountId: bobWalletId, amount: '10.00' })
        .expect(201);

      const second = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .set('Idempotency-Key', key)
        .send({ fromAccountId: aliceSavingsId, toAccountId: bobWalletId, amount: '10.00' })
        .expect(201);

      expect(second.body.id).toBe(first.body.id);
      expect(await balanceOf(aliceToken, aliceSavingsId)).toBe('990.00');
      expect(await balanceOf(bobToken, bobWalletId)).toBe('155.50');
    });

    it('hides another user\'s transaction', async () => {
      const created = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceSavingsId, toAccountId: bobWalletId, amount: '5.00' })
        .expect(201);

      await request(app.getHttpServer())
        .get(`/transfers/${created.body.id}`)
        .set(auth(bobToken))
        .expect(404);
    });
  });

  describe('refunds', () => {
    let transferId: string;

    beforeAll(async () => {
      const created = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({
          fromAccountId: aliceWalletId,
          toAccountId: bobWalletId,
          amount: '50.00',
          description: 'Invoice 1042',
        })
        .expect(201);
      transferId = created.body.id;
    });

    it('refunds part of a transfer', async () => {
      const aliceBefore = await balanceOf(aliceToken, aliceWalletId);
      const bobBefore = await balanceOf(bobToken, bobWalletId);

      const refund = await request(app.getHttpServer())
        .post(`/transfers/${transferId}/refunds`)
        .set(auth(aliceToken))
        .send({ amount: '20.00' })
        .expect(201);

      expect(refund.body.kind).toBe('refund');
      expect(refund.body.reversesTransactionId).toBe(transferId);
      expect(await balanceOf(aliceToken, aliceWalletId)).toBe(
        (Number(aliceBefore) + 20).toFixed(2),
      );
      expect(await balanceOf(bobToken, bobWalletId)).toBe((Number(bobBefore) - 20).toFixed(2));
    });

    it('refuses a refund larger than what is left', async () => {
      await request(app.getHttpServer())
        .post(`/transfers/${transferId}/refunds`)
        .set(auth(aliceToken))
        .send({ amount: '40.00' })
        .expect(422);
    });

    it('refunds the remainder and then refuses a second refund', async () => {
      const aliceBefore = await balanceOf(aliceToken, aliceWalletId);

      await request(app.getHttpServer())
        .post(`/transfers/${transferId}/refunds`)
        .set(auth(aliceToken))
        .send({})
        .expect(201);

      expect(await balanceOf(aliceToken, aliceWalletId)).toBe(
        (Number(aliceBefore) + 30).toFixed(2),
      );

      await request(app.getHttpServer())
        .post(`/transfers/${transferId}/refunds`)
        .set(auth(aliceToken))
        .send({})
        .expect(409);
    });

    it('refuses to refund a refund', async () => {
      const refund = await request(app.getHttpServer())
        .post('/transfers')
        .set(auth(aliceToken))
        .send({ fromAccountId: aliceSavingsId, toAccountId: bobWalletId, amount: '2.00' })
        .expect(201);

      const refundOfRefund = await request(app.getHttpServer())
        .post(`/transfers/${refund.body.id}/refunds`)
        .set(auth(aliceToken))
        .send({ amount: '1.00' })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/transfers/${refundOfRefund.body.id}/refunds`)
        .set(auth(aliceToken))
        .send({ amount: '1.00' })
        .expect(400);
    });
  });

  describe('database invariants', () => {
    it('refuses to store an unbalanced transaction', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO ledger_transactions (owner_id, kind, description)
           VALUES ($1, 'transfer', 'unbalanced test') RETURNING id`,
          [SYSTEM_USER_ID],
        );
        await client.query(
          `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor, currency)
           SELECT $1, id, 'debit', 100, currency FROM accounts
            WHERE owner_id = $2 AND currency = 'USD' LIMIT 1`,
          [rows[0].id, SYSTEM_USER_ID],
        );
        await expect(client.query('COMMIT')).rejects.toThrow(/unbalanced transaction/);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    });

    it('keeps the ledger balanced overall', async () => {
      const { rows } = await pool.query<{ debits: string; credits: string }>(
        `SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0)::text AS debits,
                COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0)::text AS credits
           FROM ledger_entries`,
      );
      expect(rows[0].debits).toBe(rows[0].credits);
    });
  });
});

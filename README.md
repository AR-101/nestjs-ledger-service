# ledger-service

[![CI](https://github.com/AR-101/nestjs-ledger-service/actions/workflows/ci.yml/badge.svg)](https://github.com/AR-101/nestjs-ledger-service/actions/workflows/ci.yml)

A small double-entry ledger API: accounts, deposits, transfers between accounts, and full or partial refunds. Built with **NestJS**, **TypeScript** and **PostgreSQL**.

I built this to work through NestJS properly (modules, guards, DI, validation, testing) on a problem where correctness is visible: money that has to add up.

---

## What it does

- Users register and log in, and get a JWT.
- A user can hold several accounts, each in one currency.
- Money enters an account through a **deposit**, which is a balanced transfer from a per-currency external funding account.
- A **transfer** moves money from one account to another as one atomic, balanced transaction. The sender must own the source account; the recipient can be any account.
- A **refund** reverses all or part of a transfer, at most up to the original amount.
- Every money movement is a double-entry transaction: the debits and the credits of a transaction always sum to the same amount, and PostgreSQL enforces that.

## Architecture

```
src/
  main.ts                  bootstrap: global validation pipe, shutdown hooks
  app.module.ts            wires the feature modules together
  config/config.ts         environment parsing, fails fast on a missing variable
  database/
    database.module.ts     one shared pg Pool, closed on shutdown
    migrator.ts            forward-only SQL migration runner (schema_migrations)
    run-migrations.ts      CLI entry point: npm run migrate
  auth/                    register, login, JWT strategy, guard, @CurrentUser()
  accounts/                account CRUD, balances, paginated ledger entries
  transfers/               deposits, transfers, refunds, refund policy
  health/                  GET /health with a database round trip
migrations/                plain SQL, applied in filename order
test/                      e2e suite against a real PostgreSQL database
```

There is no ORM. The SQL is written out in the services, which keeps the locking and transaction boundaries visible: `BEGIN`, `SELECT ... FOR UPDATE` on the accounts in a stable order, the balance check, the entries, `COMMIT`.

### Data model

| Table | Purpose |
| --- | --- |
| `users` | email + bcrypt password hash |
| `accounts` | one row per account: owner, name, currency |
| `ledger_transactions` | one row per transfer, refund or deposit, with an optional idempotency key |
| `ledger_entries` | the legs: `(transaction, account, debit|credit, amount_minor, currency)` |
| `schema_migrations` | which migration files have been applied |

Two invariants live in the database rather than only in the code:

1. **Balanced transactions.** A deferred constraint trigger sums the entries of each transaction at commit and raises if debits and credits differ. A bug in application code cannot leave an unbalanced transaction behind.
2. **Currency matches the account.** A trigger rejects an entry whose currency differs from the account's currency.

A balance is `SUM(credits) - SUM(debits)` for the account. Nothing stores a running balance, so the entries are the only source of truth and a balance cannot drift away from them.

### Money

Amounts are integers in minor units (cents) everywhere: `BIGINT` in the database, `bigint` in the service, decimal strings like `"120.50"` at the API edge. There is no floating point arithmetic anywhere in the money path.

`parseAmountToMinor` rejects negative amounts, zero, exponents, thousands separators, more decimal places than the currency allows (`10.999` in USD), and amounts above the service limit. Unsupported currencies are rejected before anything is written.

### Idempotency

`POST /transfers`, `POST /accounts/:id/deposits` and `POST /transfers/:id/refunds` accept an `Idempotency-Key` header. A repeat with the same key returns the original transaction instead of moving money again. A unique index on `(owner_id, idempotency_key)` is the real guard, so two concurrent requests with the same key cannot both succeed.

## API

All routes except `/health`, `/auth/register` and `/auth/login` need `Authorization: Bearer <token>`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | service and database status |
| POST | `/auth/register` | `{ email, password }` → access token |
| POST | `/auth/login` | `{ email, password }` → access token |
| POST | `/accounts` | `{ name, currency }` → the new account |
| GET | `/accounts` | the caller's accounts with balances |
| GET | `/accounts/:id` | one account with its balance |
| GET | `/accounts/:id/entries?limit=50&before=<entryId>` | ledger entries, newest first |
| POST | `/accounts/:id/deposits` | `{ amount }` → credits the account from the funding account |
| POST | `/transfers` | `{ fromAccountId, toAccountId, amount, description? }` |
| GET | `/transfers/:id` | one transaction with its entries |
| POST | `/transfers/:id/refunds` | `{ amount? }` → full or partial refund |

### Walkthrough

```bash
# 1. register and keep the token
TOKEN=$(curl -s -X POST localhost:3000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"sam@example.com","password":"a-long-password"}' | jq -r .accessToken)

# 2. two accounts, funded from the external funding account
WALLET=$(curl -s -X POST localhost:3000/accounts -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"name":"Wallet","currency":"USD"}' | jq -r .id)
SAVINGS=$(curl -s -X POST localhost:3000/accounts -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"name":"Savings","currency":"USD"}' | jq -r .id)

curl -s -X POST localhost:3000/accounts/$WALLET/deposits -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"amount":"500.00"}'

# 3. transfer 120.50, idempotently
curl -s -X POST localhost:3000/transfers -H "authorization: Bearer $TOKEN" \
  -H 'idempotency-key: demo-1' -H 'content-type: application/json' \
  -d "{\"fromAccountId\":\"$WALLET\",\"toAccountId\":\"$SAVINGS\",\"amount\":\"120.50\"}"

# 4. refund part of it
curl -s -X POST localhost:3000/transfers/<transferId>/refunds -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"amount":"20.00"}'
```

Errors are the usual Nest HTTP exceptions: `400` for a malformed request or a bad amount, `401` for a missing or invalid token, `404` when an account or transaction is not the caller's, `409` for a duplicate email or a transaction that has already been fully refunded, and `422` for insufficient funds or a refund larger than what is left.

## Running it

With Docker (API + Postgres, migrations run on start):

```bash
docker compose up --build
curl localhost:3000/health
```

Locally:

```bash
cp .env.example .env          # then set DATABASE_URL and JWT_SECRET
npm ci
npm run migrate               # applies migrations/
npm run start:dev             # or: npm run build && npm start
```

## Tests

```bash
npm test          # unit tests
npm run test:e2e  # end-to-end tests, needs a real PostgreSQL
```

The e2e suite needs `TEST_DATABASE_URL` (it defaults to `postgres://postgres@localhost:5432/ledger_test`) and runs migrations itself. `npm run test:e2e` uses `--runInBand` because the suites share one database.

**45 tests, all passing:**

*Unit (19)*
- `money.spec.ts`: parsing and formatting minor units, zero-decimal currencies, rejection of negative, zero, too-precise, exponent, junk and oversized amounts.
- `refund-policy.spec.ts`: full refund, partial refund, over-refund, already-refunded, invalid amount.
- `auth.service.spec.ts`: passwords are hashed and never stored raw, duplicate registration is rejected, wrong password and unknown email give the same error.

*End-to-end (26), against real PostgreSQL*
- Health, registration, duplicate email, short password, login, wrong password, missing and malformed tokens.
- Account creation, balances, listing, cross-user access (404), unsupported currency.
- Deposits and the resulting balance.
- Transfers: balances on both sides, entries recorded as debit and credit, insufficient funds moves nothing, same-account rejected, cross-currency rejected, over-precise amount rejected, unknown fields rejected, sending from someone else's account rejected.
- Idempotency: the same key returns the same transaction and the balance moves once.
- Refunds: partial, over-refund rejected, remainder refunded, second refund rejected, refund of a refund rejected.
- Database invariants: an unbalanced transaction is refused by the deferred constraint trigger, and the whole ledger's debits equal its credits.

GitHub Actions runs typecheck, unit tests, e2e tests against a Postgres service container, the build, and the Docker build on every push.

## Deliberately out of scope

This is a learning project, not a payment system. Missing on purpose:

- **No real payment rails.** Deposits come from an internal funding account. There is no card processing, bank transfer or payout integration.
- **No multi-currency conversion.** Accounts have a currency, transfers must be within one currency, and there are no FX rates.
- **No negative balances.** A transfer or refund that would overdraw an account is refused; there is no credit or overdraft model.
- **Refunds assume the receiver still holds the money.** A refund fails if the receiving account cannot cover it, rather than allowing the receiving account to go negative.
- **Auth is basic.** Access tokens only: no refresh tokens, no rotation, no email verification, no password reset, no roles or permissions beyond "owns the account".
- **No idempotency-key expiry or cleanup**, and no request rate limiting.
- **No operational features**: no metrics, tracing, structured request logging or audit export.
- **No pagination beyond a simple `before` cursor** on account entries.

## If I kept going

- Refresh tokens and key rotation.
- A reconciliation job that asserts the global debit/credit sum and reports per-account balances against a snapshot.
- Property-based tests that generate random transaction sequences and check the invariants after each one.
- Structured logging with a request id threaded through the ledger writes.

---

**Abdurrahman Ihthisham** — senior product and UX designer moving into backend engineering. This repository is a personal project to build real NestJS and PostgreSQL experience; it is not client work.

- Portfolio: https://ardesign-portfolio.netlify.app/
- GitHub: https://github.com/AR-101

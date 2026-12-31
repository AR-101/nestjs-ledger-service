-- Money has to enter the ledger from somewhere. Each supported currency gets one funding
-- account owned by a system user; a deposit debits the funding account and credits the
-- customer account, so every transaction stays balanced.

ALTER TYPE ledger_transaction_kind ADD VALUE IF NOT EXISTS 'deposit';

INSERT INTO users (id, email, password_hash)
VALUES ('00000000-0000-0000-0000-000000000001', 'system+funding@ledger.local', '!disabled')
ON CONFLICT (email) DO NOTHING;

CREATE UNIQUE INDEX accounts_funding_unique
    ON accounts (owner_id, currency)
    WHERE owner_id = '00000000-0000-0000-0000-000000000001';

INSERT INTO accounts (owner_id, name, currency)
SELECT '00000000-0000-0000-0000-000000000001', 'External funding ' || currency, currency
  FROM unnest(ARRAY['USD', 'EUR', 'GBP', 'LKR', 'AUD', 'CAD', 'SGD', 'AED', 'INR', 'JPY']) AS currency;

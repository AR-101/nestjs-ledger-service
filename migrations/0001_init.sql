-- Core schema for the ledger service.
-- Money is always stored as an integer number of minor units (cents), never as a float.

CREATE TABLE users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email         text NOT NULL,
    password_hash text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_email_unique UNIQUE (email)
);

CREATE TABLE accounts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       text NOT NULL,
    currency   char(3) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT accounts_currency_uppercase CHECK (currency = upper(currency)),
    CONSTRAINT accounts_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE INDEX accounts_owner_idx ON accounts (owner_id);

CREATE TYPE ledger_transaction_kind AS ENUM ('transfer', 'refund');
CREATE TYPE ledger_entry_direction AS ENUM ('debit', 'credit');

CREATE TABLE ledger_transactions (
    id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id                   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind                       ledger_transaction_kind NOT NULL,
    idempotency_key            text,
    description                text,
    reverses_transaction_id    uuid REFERENCES ledger_transactions (id),
    created_at                 timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ledger_transactions_idempotency_unique UNIQUE (owner_id, idempotency_key),
    CONSTRAINT ledger_transactions_refund_has_original
        CHECK ((kind = 'refund') = (reverses_transaction_id IS NOT NULL))
);

CREATE TABLE ledger_entries (
    id             bigserial PRIMARY KEY,
    transaction_id uuid NOT NULL REFERENCES ledger_transactions (id) ON DELETE CASCADE,
    account_id     uuid NOT NULL REFERENCES accounts (id),
    direction      ledger_entry_direction NOT NULL,
    amount_minor   bigint NOT NULL,
    currency       char(3) NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ledger_entries_amount_positive CHECK (amount_minor > 0)
);

CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id, id);
CREATE INDEX ledger_entries_transaction_idx ON ledger_entries (transaction_id);

-- An entry may only be posted in the currency of the account it touches.
CREATE FUNCTION ledger_entries_check_currency() RETURNS trigger AS $$
DECLARE
    account_currency char(3);
BEGIN
    SELECT currency INTO account_currency FROM accounts WHERE id = NEW.account_id;
    IF account_currency IS DISTINCT FROM NEW.currency THEN
        RAISE EXCEPTION 'entry currency % does not match account currency %', NEW.currency, account_currency;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_check_currency_trg
    BEFORE INSERT ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION ledger_entries_check_currency();

-- Double-entry invariant: every transaction must have debits equal to credits.
-- Deferred to commit so the two (or more) legs of a transaction can be inserted one at a time.
CREATE FUNCTION ledger_entries_check_balanced() RETURNS trigger AS $$
DECLARE
    total_debits  bigint;
    total_credits bigint;
BEGIN
    SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'), 0),
           COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0)
      INTO total_debits, total_credits
      FROM ledger_entries
     WHERE transaction_id = NEW.transaction_id;

    IF total_debits <> total_credits THEN
        RAISE EXCEPTION 'unbalanced transaction %: debits %, credits %',
            NEW.transaction_id, total_debits, total_credits;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_entries_check_balanced_trg
    AFTER INSERT ON ledger_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ledger_entries_check_balanced();

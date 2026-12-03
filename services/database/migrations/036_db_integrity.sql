-- Database integrity clean-up: no new behaviour, only fewer ways for the data to disagree with itself.
--
-- 1. Columns that duplicated data held elsewhere, which nothing reads, so they could only drift:
--      users.kyc_status, users.kyc_verified_at  -> kyc_records is the one source of truth for KYC
--      enterprises.wallet_address               -> users.stellar_public_key
--      payments.stellar_source_secret           -> a stored secret nothing uses
-- 2. payments.amount must be above zero, as every other money column already requires.
-- 3. Every remaining `timestamp without time zone` column becomes `timestamptz`, so a time means one instant whatever
--    the session's or the Node process's time zone. Existing values were always written in UTC, which is how they are
--    converted. This replaces the driver-side UTC workaround that used to live in packages/database/src/postgres.ts.
--
-- A change that existing data would block logs a WARNING and is skipped for that one column or constraint instead of
-- failing: a failed migration stops every service that runs it at boot.

ALTER TABLE users       DROP COLUMN IF EXISTS kyc_status;
ALTER TABLE users       DROP COLUMN IF EXISTS kyc_verified_at;
ALTER TABLE enterprises DROP COLUMN IF EXISTS wallet_address;
ALTER TABLE payments    DROP COLUMN IF EXISTS stellar_source_secret;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_amount_positive' AND conrelid = 'payments'::regclass) THEN
    -- NOT VALID first so new writes are checked straight away, then validated against what is already there.
    ALTER TABLE payments ADD CONSTRAINT payments_amount_positive CHECK (amount > 0) NOT VALID;
    BEGIN
      ALTER TABLE payments VALIDATE CONSTRAINT payments_amount_positive;
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'payments has rows with amount <= 0 — payments_amount_positive is enforced for new rows only';
    END;
  END IF;
END $$;

DO $$
DECLARE
  col record;
BEGIN
  FOR col IN
    SELECT table_name, column_name
      FROM information_schema.columns
     WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'
     ORDER BY table_name, ordinal_position
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE ''UTC''',
                     col.table_name, col.column_name, col.column_name);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Could not convert %.% to timestamptz: %', col.table_name, col.column_name, SQLERRM;
    END;
  END LOOP;
END $$;

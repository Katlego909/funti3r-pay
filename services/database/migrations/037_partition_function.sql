-- Lets the runtime database role (no DDL rights) keep the analytics events table's monthly partitions ahead of time.
--
-- The services run as a role that can read and write rows but cannot create or alter anything, so a stolen service
-- credential cannot drop or reshape tables. The one runtime job that needs DDL is creating next month's `events`
-- partition. It is done here instead: this function runs with its owner's rights (the migrating role), does exactly one
-- thing, and refuses anything but the first day of a month. The runtime role is granted EXECUTE on it only
-- (packages/database/src/migrations/runtimeRole.ts).

CREATE OR REPLACE FUNCTION ensure_events_partition(month_start DATE) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF month_start IS NULL OR month_start <> date_trunc('month', month_start)::date THEN
    RAISE EXCEPTION 'ensure_events_partition takes the first day of a month, got %', month_start;
  END IF;
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF events FOR VALUES FROM (%L) TO (%L)',
    'events_y' || to_char(month_start, 'YYYY') || 'm' || to_char(month_start, 'MM'),
    month_start,
    (month_start + INTERVAL '1 month')::date
  );
END;
$$;

REVOKE ALL ON FUNCTION ensure_events_partition(DATE) FROM PUBLIC;

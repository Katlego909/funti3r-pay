-- The occurrence (next_run_at) of a payroll schedule the employer was last warned about for being underfunded, so each
-- upcoming run is warned about once, not at every check.
ALTER TABLE payment_schedules ADD COLUMN IF NOT EXISTS funding_warned_for TIMESTAMPTZ;

-- A cash-out can be funded by selling the worker's local currency for USDC, as XLM already can (xlm_spent).
ALTER TABLE cashouts ADD COLUMN IF NOT EXISTS sold_currency VARCHAR(12);
ALTER TABLE cashouts ADD COLUMN IF NOT EXISTS sold_amount NUMERIC(20, 7);

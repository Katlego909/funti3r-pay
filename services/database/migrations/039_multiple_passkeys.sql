-- An account may hold several passkeys on the same site (a laptop and a phone), so a new device no longer replaces the
-- old one and locks it out. Each passkey gets a name the user can recognise and a last-used time, so a lost device's
-- passkey can be spotted and removed.
ALTER TABLE user_credentials DROP CONSTRAINT IF EXISTS user_credentials_user_id_origin_key;
ALTER TABLE user_credentials ADD COLUMN IF NOT EXISTS label VARCHAR(60);
ALTER TABLE user_credentials ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
-- The (user_id, origin) constraint's index served lookups by user (migration 029); without it they need their own.
CREATE INDEX IF NOT EXISTS idx_user_credentials_user_id ON user_credentials(user_id);

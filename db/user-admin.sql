-- The install's admin, who may change install-wide settings such as the market data provider
-- (app_setting). The first user is the admin: sign-up marks them, and this marks the lowest id
-- on a database that already has users.
ALTER TABLE user ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE user SET is_admin = TRUE ORDER BY id LIMIT 1;

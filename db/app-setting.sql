-- Install-wide settings the admin changes in the app, which override the matching .env value.
-- One row per setting, e.g. ('market_data_provider', 'massive').
CREATE TABLE app_setting (
  name VARCHAR(64) PRIMARY KEY,
  value VARCHAR(255) NOT NULL,
  updated_at BIGINT NOT NULL,
  updated_by INT NULL
);

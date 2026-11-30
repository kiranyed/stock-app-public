# Self-host with Docker Compose

This setup runs the public strategy app and MySQL on one machine. It publishes only to the host's loopback address, keeps MySQL data in a named volume, disables the separate Schwab token listener, and does not expose either service to your LAN or the internet. Do not remove the loopback bindings or expose this setup publicly without first designing authentication, TLS/reverse-proxy, signup, secret-management, and backup controls.

## Requirements

- Docker Engine with Docker Compose v2.
- A Schwab developer app if using Schwab market data. Register the callback URI you configure below. Alternatively use Massive market data and its API key.

## Configure

1. Copy `.env.docker.example` to `.env.docker`.
2. Replace the sample database/root passwords and `JWT_SECRET` with separate strong random values. Keep `.env.docker` private; it is ignored by Git and excluded from the Docker build context.
3. For Schwab market data, set `SCHWAB_APP_KEY`, `SCHWAB_SECRET`, and `SCHWAB_REDIRECT_URI` to the values registered in your Schwab developer app. To use Massive, set `MARKET_DATA_PROVIDER=massive` and provide `MASSIVE_API_KEY` instead.
4. Optional email and SMS alerts require all four settings for their channel. Unset channels are disabled.

The first run uses `SIGN_UP=first-user`. Create the operator account at `http://localhost:3001/register`; after the first account is created, signup closes automatically. Do not change this to `open` for an internet-facing deployment.

## Start and sign in

```sh
cp .env.docker.example .env.docker
# Edit .env.docker with your local values before continuing.
docker compose --env-file .env.docker up --build -d
```

Open `http://localhost:3001`, create the first user, then sign in to Schwab from the app's Settings page. The redirect URI must match the one registered with Schwab. If you change application code, rebuild with `docker compose up --build -d`.

Check startup with `docker compose --env-file .env.docker ps` and `docker compose --env-file .env.docker logs -f app`. MySQL has a health check; a one-shot Liquibase service applies pending schema changes before the app starts. The image includes Java, Liquibase and the MySQL JDBC driver. The app does not currently expose a dedicated health endpoint. If the migration service fails, inspect its logs and do not point this fresh-install Compose setup at an existing database unless you have a verified backup and have reviewed the migration behavior.

## Data and maintenance

- MySQL persists in the `mysql_data` named volume. Stopping or replacing containers preserves the volume; deleting the volume destroys the database. Back it up before upgrades or other maintenance.
- MySQL is not published to the host; only the app is reachable, via host loopback.
- The app listens inside Docker on `0.0.0.0:3001`, but Docker publishes it only as `127.0.0.1:3001` on the host. A remote user cannot connect through this mapping.
- `/schwab-token` remains disabled, and port 3002 is not published.
- `docker compose --env-file .env.docker down` stops and removes the containers but preserves the volume. Adding `-v` also deletes persisted database data; use it only when you intend to erase the installation.

This guide targets a fresh local self-hosted install. It does not configure the private trading app, restore data from another install, or provide a hosted/cloud deployment template.

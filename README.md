# stock-app
Stock trading application

For a containerized self-hosted install, see [DOCKER.md](DOCKER.md).


node 20.19 or later (the tests use Vitest 4, whose Vite 8 needs `^20.19.0 || >=22.12.0`)

`npm test` runs the unit tests, which need no database or market data. `npm run test:integration` runs the integration suites in `src/tests/integration/`, against the MySQL schema in `.env` (`DB_*`) and, for some of them, Schwab or Massive market data.
npm 10
mysql 8.0.19

https://www.npmjs.com/package/liquibase
-to get liquibase working. in the node-liquibase command set --classpath='./db/<mysql connector jar file name>'
and make sure the mysql connector jar is in the root folder.  download from
https://downloads.mysql.com/archives/c-j/

then run "npm run liquibase-scorch-and-update"

A new database doesn't keep the `positions` and `transaction_real` tables, which belonged to
real-money trading (now in a separate private app). A database made by an older version keeps
them. See the `new-install-marker` and `drop-trading-tables-on-new-install` changesets in
`db/changelog.xml`.

running in dev mode: npm run start-dev
to run the UI

cd to src/public/react/stock-app-frontend
npm start

The UI's dev server (port 3000) forwards only `/api/...` and `/user/...` to the app on port 3001, which is all the frontend calls; everything else, `/schwab-token` included, stays on the dev server. It answers only a `Host` that is `localhost`, a `*.localhost` name or an IP address (webpack's default `allowedHosts`), which stops DNS rebinding. To open it by a host name, add that name to `allowedHosts` in `webpack.config.js`. It listens on `127.0.0.1` only (see `DEV_SERVER_HOST` under "Listen address"), because it forwards the API's login and sign-up. The dev server is for development; to run the app for real, use the production build (see "PM2" below).


## Running the server

The settings below go in `.env`, and all are optional.

### Who can sign up (`SIGN_UP`)

A self-hosted copy belongs to one person: the Schwab sign-in, the data credentials and the MCP server belong to the install, not to a user. Any logged-in user can re-sign the install into their own Schwab account, and with a second user the MCP server no longer knows whom to act for. So sign-up is limited:
- `first-user` (the self-hosted default): only while the install has no users. Sign up once, right after installing; after that the app answers `403` with "This install already has its user, so sign-up is closed. Log in instead." Two sign-ups racing on an empty install can't both get in, whatever MySQL's isolation level: the check and the insert are one SQL statement, and the first user always gets id 1, so the primary key refuses a second one.
- `closed` (the default for `DEPLOYMENT=hosted`): nobody. A hosted site is on the internet with no email verification yet, so an open sign-up would let anyone in, and `first-user` would give a fresh site to whoever finds it first. To create the operator's account, start once with `SIGN_UP=first-user`, sign up, then take the setting out.
- `open`: anyone who can reach the app. Only for an install whose users you trust: every one of them can change the install's Schwab sign-in.

Existing users always log in, whatever the setting. An install that already has its user changes nothing.

### Listen address (`LISTEN_HOST`, `PORT`)

- `LISTEN_HOST`: where the app accepts connections. `localhost`, or IP addresses, comma separated.
  - Self-hosted default: `localhost`, which means both `127.0.0.1` and `::1`, so only programs on this machine reach the app. Both, because `localhost` resolves to `::1` first on macOS and to `127.0.0.1` first elsewhere, and a tool may try only one of them. On a machine without IPv6 the app listens on `127.0.0.1` alone and says so in the log.
  - Hosted default: `0.0.0.0`, every IPv4 interface.
  - **In Docker, or on a VPS without a reverse proxy, set `LISTEN_HOST=0.0.0.0`** (or `::` for IPv4 and IPv6), or nothing outside the container or machine can connect. With a reverse proxy on the same machine, keep the default, so the app can only be reached through the proxy.
  - A name other than `localhost` isn't accepted, because the app would listen on only one of its addresses. Write the address itself, e.g. `LISTEN_HOST=192.168.1.20`.
- `PORT`: the main app port, 3001 by default. The UI's dev server forwards to 3001, so change `target` in `webpack.config.js` too if you change it.
- `SCHWAB_TOKEN_PORT`: the loopback-only local-tool port, 3002 by default. It must differ from `PORT`; local tools use `http://localhost:3002/schwab-token` (or the configured port). The hosted profile leaves this listener off unless `SCHWAB_TOKEN_ROUTE=true`.
- `DEV_SERVER_HOST`: where the UI's dev server (port 3000, `npm start` in the frontend folder) listens. The default is `127.0.0.1`. Not `localhost`, which would bind only the address it resolves to first (`::1` on macOS); browsers find `http://localhost:3000` on `127.0.0.1` too. Set `DEV_SERVER_HOST=0.0.0.0` in the shell that starts it to try the UI from another device, and only on a network you trust: anyone who reaches it reaches the API's login and sign-up.

### Running behind a reverse proxy

A reverse proxy or tunnel on the same machine (nginx, Caddy, Apache, `cloudflared`, `tailscale serve`) connects to the app from `127.0.0.1`, so every outside request comes from loopback. Most of the app doesn't care: the API needs the login token, and sign-up is `first-user`. Sign up before you expose the app.

`/schwab-token` has no login. It is served only by a separate listener on `127.0.0.1` and `::1` at `SCHWAB_TOKEN_PORT` (3002 by default), not by the main app port. A reverse proxy or tunnel pointed at the main port therefore cannot expose the token route, regardless of its forwarded headers or `Host` configuration. The dedicated listener still rejects browser-originated requests, DNS-rebinding Host headers, proxy headers, and (when configured) requests without `SCHWAB_TOKEN_SECRET`. Set `SCHWAB_TOKEN_ROUTE=false` if no local tool needs the token.

Local tools such as elliott-wave-trader must use `http://localhost:3002/schwab-token` (or the configured `SCHWAB_TOKEN_PORT`) and must not rely on the main app port. The listener binds only inside the app's network namespace; tools in another container cannot reach it. Supporting cross-container access would require a separately designed listen-host setting and a required secret.

The dev server forwards only `/api/` and `/user/`; it does not expose the token listener.


## Market data

Set `MARKET_DATA_PROVIDER` in `.env` to choose where candles, quotes and market hours come from:
- `schwab` (the default): your own Schwab developer app. See "Schwab sign-in" below.
- `massive`: a Massive (formerly Polygon.io) key in `MASSIVE_API_KEY`. Live quotes and market status may need a paid Massive plan. This provider hasn't been tested against the live service yet.

One provider is in use at a time, for back tests and live runs alike.

**Switching from the app.** The install's admin can switch the provider on the Settings page (`PUT /api/settings/market-data`). The admin is the first user: the one who signed up first, or the lowest id on a database from before admins existed. The choice is stored in the database and overrides `MARKET_DATA_PROVIDER` from then on, in the web server and the MCP server.
- Only a provider whose credentials are in `.env` can be picked. Credentials belong to the install, so they stay in `.env`.
- The switch is refused while any live run is active or paused, because each was warmed up on the old provider's data. End them first.
- After a switch, the Settings page lists your strategies the new provider can't run, because it doesn't serve a bar period they use. Their back tests and live starts are refused until you change them or switch back. The app also checks this at startup, so a switch made in `.env` gets the same check.

## Schwab sign-in

The app signs in to Schwab itself; there is no separate token server.

Settings in `.env`:
- `SCHWAB_APP_KEY` and `SCHWAB_SECRET`: from your app on developer.schwab.com.
- `SCHWAB_REDIRECT_URI`: the callback URL registered for that app, for example `https://127.0.0.1`.

Sign in once a week, because Schwab ends every sign-in after 7 days:

    npm run schwab-login

1. A browser opens on Schwab's login page.
2. After you log in, Schwab sends the browser to your callback URL. That page won't load, which is expected.
3. Copy the page's full address and paste it at the prompt within about 30 seconds.

The refresh token is stored in the `properties` table, and a running app picks up the new sign-in without a restart. The app logs a warning when fewer than 2 days are left.

You can also sign in from the app's Settings page, which shows the sign-in's expiry, the data provider, which alert channels are set up, and the back-test settings (all read only; they come from `.env`). Or through the API:
- `GET /api/schwab/authorize-url`
- `POST /api/schwab/sign-in` with `{ "url": "<the pasted address>" }`
- `GET /api/schwab/status` shows the expiry.

### The access token for other tools on this machine

Other programs on the same machine (scripts, CLI tools, servers such as elliott-wave-trader) can get the current access token from `GET http://localhost:3002/schwab-token` (or the configured `SCHWAB_TOKEN_PORT`). It returns `{ token, accessToken, refreshTime }`, with `Cache-Control: no-store`. It has no login, so it only answers a program on this machine talking directly to the dedicated listener:
- the connection comes from loopback (`127.0.0.1` or `::1`);
- the `Host` header is `localhost`, `127.0.0.1` or `[::1]`, with the token listener's port or none. This stops DNS rebinding: a page on `http://rebind.example:3002` whose name is made to resolve to 127.0.0.1. Its fetch of `/schwab-token` is same-origin over plain http, so the browser sends neither `Origin` nor `Sec-Fetch-*`, and only `Host` gives it away;
- there's no `Origin` or `Sec-Fetch-Site` header. This stops a page on another site that gets your browser to ask `http://localhost:3002/schwab-token` directly: a cross-origin request carries `Origin`, and browsers send `Sec-Fetch-*` to `localhost`, `127.0.0.1` and `[::1]` (they send Fetch Metadata only to https and local addresses, not on every request). Node's own `fetch` sends `Sec-Fetch-Mode` but not `Sec-Fetch-Site`, so it still works;
- there's no `Forwarded`, `X-Forwarded-*`, `Via` or `X-Real-IP` header, so it didn't come through a reverse proxy that marks what it forwards. nginx doesn't by default; see "Running behind a reverse proxy". The UI's dev server doesn't forward this route at all, and marks what it does forward.

Anything else gets `403 {"error":"Forbidden"}`; the server log says which check failed. There are no CORS headers on this route. The main app port always returns 404 for `/schwab-token`; the endpoint exists only on the separate loopback listener. `curl http://localhost:3002/schwab-token`, axios and Node's `fetch` work. If the tool's environment sets `HTTP_PROXY`, make sure `NO_PROXY` includes `localhost`, or the request goes through that proxy and won't reach the listener directly.

Settings in `.env`, both optional:
- `SCHWAB_TOKEN_ROUTE`: `true` or `false`. On by default for a self-hosted copy and off for `DEPLOYMENT=hosted`; when it's off the route answers 404.
- `SCHWAB_TOKEN_PORT`: the token listener's port, 3002 by default; it must differ from `PORT`.
- `SCHWAB_TOKEN_SECRET`: when set, callers must also send `Authorization: Bearer <the secret>` (`Bearer` in any case), or they get `401 {"error":"Unauthorized"}`. Not needed on a machine only you use. Set it if other processes share this machine's loopback or if a proxy is explicitly configured to forward the token port. Then give the tool the same secret, e.g. `curl -H "Authorization: Bearer $SCHWAB_TOKEN_SECRET" http://localhost:3002/schwab-token`.

## Back tests

Back tests, analyses and variable checks run on worker threads, so a long one doesn't hold up the rest of the app. Settings in `.env`, all optional:
- `BACKTEST_WORKERS`: how many run at once. The default is one less than your CPU cores, at most 4. `0` runs them on the main thread.
- `BACKTEST_MAX_PER_USER`: how many one user may have running or waiting; past that, the request gets a 429. The default `0` means no limit.
- `BACKTEST_TIMEOUT_MS`: a back test running longer is stopped. The default is 10 minutes; `0` means no limit. At most 2147483647 (about 24.8 days), Node's longest timer.
- `BACKTEST_MAX_WAITING`: how many back tests, from all users, may wait for a free worker; past that, the request gets a 503. The default is 20; `0` means no limit.
- `BACKTEST_MAX_WAIT_MS`: a back test still waiting for a worker after this long is dropped with a 503. The default is 5 minutes; `0` means no limit.
- `DEPLOYMENT`: `self-hosted` (the default) or `hosted`. It only changes defaults: the hosted profile allows 2 back tests per user, stops them after 5 minutes, lets 50 wait for at most 1 minute, turns off `/schwab-token` (see "Schwab sign-in" above), closes sign-up and listens on every interface (see "Running the server").

## Logs

The app logs to stdout (debug and info) and stderr (warnings and errors). Nothing is written to files; a live run's entries, exits, pauses and ends are log lines tagged with its run id.

- `LOG_FORMAT`: `text` or `json`. Text, the default for a self-hosted copy, is for reading in a terminal. JSON, the default for `DEPLOYMENT=hosted`, writes one object per line for a host that collects logs (Docker, a log service): `time`, `level`, `component` (the `[tag]` a line starts with, such as `scheduler` or `run`), `msg`, an `error` with its stack when there is one, and fields such as `runId`.
- `DEBUG=true` adds the engine's debug lines.

Older versions wrote each run's lines to `outputFolder/`. Nothing reads those files, and they can be deleted.

## Browser access (CORS)

The frontend doesn't need CORS: in production the app serves it from its own origin, and in development the webpack dev server (port 3000) proxies the API calls to port 3001, so the browser sees one origin. So by default the API sends no CORS headers, and a page on another site can't read its answers.

To let a frontend on another origin call the API, list its origins in `CORS_ORIGINS`, comma separated, for example `CORS_ORIGINS=https://stocks.example,http://localhost:8080`. Each entry is a bare origin (`scheme://host[:port]`, no path or trailing slash); `*` isn't accepted. The app writes each one the way browsers send it in `Origin`, which is what it's compared with: lowercase, without the default port, and with an international name in punycode. So `HTTPS://Stocks.Example:443` works as `https://stocks.example`. It applies to `/api` and `/user`; `/api` requests still need the login token. `/schwab-token` never sends CORS headers.

## MCP server

Claude (Claude Code, Claude Desktop or any MCP client) can read your groups, strategies, runs, back-test results and transactions through an MCP server, and start and control live runs. It calls the same services as the REST API, with the same ownership checks. It comes two ways, with the same tools except the run controls:

- **Over HTTP, inside the web server: `http://localhost:3003/mcp`.** Live runs live in the web server, so only this one can start, pause, resume and end them. The web server must be running.
- **Over stdio, as its own process.** The client starts it on the same machine. It needs only the database, not the web server, but it can't control runs.
- **User: one per install, either way.** It acts for `MCP_USER_ID` or `MCP_USERNAME` from `.env`. With neither set, it uses the install's only user, and refuses if there are several (the stdio server doesn't start; over HTTP each request gets a 503 saying so).

### Over HTTP

Add it to Claude Code while the app is running:

    claude mcp add --transport http stock-app http://localhost:3003/mcp

- `MCP_HTTP`: `true` or `false`. On by default for a self-hosted copy and off for `DEPLOYMENT=hosted`. The Docker setup turns it off, since inside the container nothing outside could reach it.
- `MCP_PORT`: 3003 by default; it must differ from `PORT` and `SCHWAB_TOKEN_PORT`.
- Like `/schwab-token`, it has no login and is served only by its own listener on `127.0.0.1` and `::1`, never by the main port, and it turns away browsers, DNS-rebinding `Host` headers and proxy headers. Anything on this machine that can make plain HTTP requests can use it.
- `MCP_HTTP_SECRET`: when set, clients must send `Authorization: Bearer <the secret>`, e.g. `claude mcp add --transport http stock-app http://localhost:3003/mcp --header "Authorization: Bearer $MCP_HTTP_SECRET"`. Set it if other people or programs you don't trust share this machine.
- It's stateless: each POST is answered on its own, as JSON, with no session and no stream (GET and DELETE answer 405).

### Over stdio

Add it to Claude Code (from the app's folder):

    claude mcp add stock-app -- npm run --silent --prefix "$PWD" mcp

`--silent` matters: stdout carries the protocol, and npm otherwise prints a banner there. It reads the data provider when it starts, so restart it (in Claude Code, `/mcp` and reconnect) after the admin switches providers in the app. After `npm run build`, `node build/mcp/main.js` (run from the app's folder) starts it without ts-node.

Tools:
- `list_groups`, `list_strategies`, `list_runs`, `list_back_test_results`, `list_transactions`: read only.
- `list_positions` shows a run's open paper positions (symbol, long or short, quantity, entry price and time). The app's API has the same at `GET /api/run/positions?runId=…`.
- `start_back_test` returns a job id at once; `get_back_test` gives its status and, when done, each strategy's trades, win rate, return and drawdown; `list_back_test_jobs` lists them. They run on this process's own back-test workers (the `BACKTEST_*` settings apply), and the results are saved like back tests run in the app. Jobs are kept in memory: an hour after they finish, and not across restarts.
- `describe_variables`, also the resource `stock-app://variables`: every indicator variable a filter can use, its params, and the filter and screener formats.
- `create_strategy` saves a new strategy, checked the same way as one saved in the app. `update_strategy` replaces one (send the whole strategy), and `delete_strategy` deletes one that has never had a run or a saved back test.
- Over HTTP only:
  - `start_runs` starts paper runs of strategies on a group, optionally with alerts. A strategy already active or paused on that group is refused, so a retry after a slow warm-up doesn't start it twice. The app's start button gets the same refusal.
  - `pause_run`, `resume_run` and `end_run` take a run id. Ending a run drops its open paper positions; it also works on a run that isn't loaded.
  - `get_run_vars` shows a run's current indicator values.
  - `list_runs` also says whether each run is `loaded`. Over stdio it shows only the status from the database.

Over HTTP, back tests run on the web server's own workers, alongside the app's. Over stdio they run on that process's workers, so `BACKTEST_MAX_PER_USER` is counted per process.




mysql connector jar needs to be in the db folder
download link:
https://repo1.maven.org/maven2/mysql/mysql-connector-java/8.0.19/mysql-connector-java-8.0.19.jar

PM2

PM2 runs the production build: one process, in which the app serves the built UI itself on port 3001 (`NODE_ENV=production`), so there's no dev server and no proxy. Build first:

    npm install -g pm2
    npm run build
    pm2 start util/pm2.json --only stock-app

After every update, build again and restart: `npm run build && pm2 restart stock-app`. The build empties `build/` first, so the app answers errors until the restart.

Upgrading from the older PM2 setup, which ran the backend through ts-node: PM2 keeps a saved process's old script, so remove it once before starting it again: `pm2 delete stock-app`.

Then open `http://localhost:3001`. `npm run build` compiles the backend into `build/` and the UI into `build/public/react/test-prod/`, where the app serves it from. `.env` is read from the folder PM2 was started in, so start it from the app's folder. Earlier versions of this file also ran the UI's webpack dev server under PM2 (`pm2 start npm --name "frontend" -- start --prefix ./src/public/react/stock-app-frontend`); if you still have that, `pm2 delete frontend`. The dev server is for development: it rebuilds on every change, sends unminified code, and forwards login and sign-up to the API.

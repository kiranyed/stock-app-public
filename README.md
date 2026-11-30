# stock-app
Stock trading application

For a containerized self-hosted install, see [DOCKER.md](DOCKER.md).


node 20.19 or later (the tests use Vitest 4, whose Vite 8 needs `^20.19.0 || >=22.12.0`)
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
- `PORT`: the port, 3001 by default. The UI's dev server forwards to 3001, so change `target` in `webpack.config.js` too if you change it.
- `DEV_SERVER_HOST`: where the UI's dev server (port 3000, `npm start` in the frontend folder) listens. The default is `127.0.0.1`. Not `localhost`, which would bind only the address it resolves to first (`::1` on macOS); browsers find `http://localhost:3000` on `127.0.0.1` too. Set `DEV_SERVER_HOST=0.0.0.0` in the shell that starts it to try the UI from another device, and only on a network you trust: anyone who reaches it reaches the API's login and sign-up.

### Running behind a reverse proxy

A reverse proxy or tunnel on the same machine (nginx, Caddy, Apache, `cloudflared`, `tailscale serve`) connects to the app from `127.0.0.1`, so every outside request comes from loopback. Most of the app doesn't care: the API needs the login token, and sign-up is `first-user`. Sign up before you expose the app.

`/schwab-token` is different: it has no login, and tells a local tool from an outside request only by the request itself (see "The access token for other tools on this machine"). Caddy, Traefik and Apache's `mod_proxy` add `X-Forwarded-For`, and the route refuses any request that carries it; check what yours adds. **nginx's `proxy_pass` adds nothing by default**: it sends `Host` set to the upstream it was given (`localhost:3001`) and adds no `X-Forwarded-For` or `Forwarded`. So with `location / { proxy_pass http://localhost:3001; }`, anyone on the internet who asks for `/schwab-token` arrives exactly as a local tool would, and gets the token. SSH port forwards, `socat` and other TCP forwarders add nothing either.

If anything forwards outside requests to the app on this machine, do at least one of these:
- set `SCHWAB_TOKEN_SECRET`, and give the same secret to your local tools (elliott-wave-trader and the like);
- or turn the route off with `SCHWAB_TOKEN_ROUTE=false`, if no tool on this machine needs the token.

For nginx, also add `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (and `proxy_set_header Host $host;`), and `location = /schwab-token { return 404; }`, so the proxy never forwards the route at all.

#### Proposal: serve `/schwab-token` on its own port (not built yet)

The checks above depend on how the proxy is configured. A sturdier design would serve the token from a second listener, on its own port, that only ever listens on loopback, while the main port stops serving the route. A proxy is pointed at the main port, so however it is configured, it can't reach the token. What would change:
- **The app:** a new setting, `SCHWAB_TOKEN_PORT` (e.g. `3002`). `start.ts` starts a second, minimal Express app with only `GET /schwab-token`: no CORS, no body parsing, no frontend files. It always listens on `127.0.0.1` and `::1`, whatever `LISTEN_HOST` says. The main app's `/schwab-token` answers 404. The browser, `Host` (now checked against the token port), proxy-header and secret checks stay, against browsers and DNS rebinding on this machine. `SCHWAB_TOKEN_ROUTE=false` starts no second listener at all, which is the hosted default.
- **elliott-wave-trader and other local tools:** change `SCHWAB_TOKEN_URL` from `http://localhost:3001/schwab-token` to `http://localhost:3002/schwab-token`. Until they do, they get 404 from port 3001. To smooth that, the main port could keep serving the route for one release, logging a warning on each use.
- **Self-hosted, no proxy:** nothing else changes; port 3002 has to be free on loopback.
- **Behind a reverse proxy:** the nginx caveat above goes away, and `SCHWAB_TOKEN_SECRET` becomes optional again, as on a machine only you use.
- **Docker:** loopback inside the container can't be reached from other containers. That doesn't change anything: today the route already refuses them, because they don't connect from loopback. A tool in another container would need its own `SCHWAB_TOKEN_LISTEN_HOST` plus a required secret; that's a separate decision.
- **The dev server:** nothing; it already forwards only `/api/` and `/user/`.


## Market data

Set `MARKET_DATA_PROVIDER` in `.env` to choose where candles, quotes and market hours come from:
- `schwab` (the default): your own Schwab developer app. See "Schwab sign-in" below.
- `massive`: a Massive (formerly Polygon.io) key in `MASSIVE_API_KEY`. Live quotes and market status may need a paid Massive plan. This provider hasn't been tested against the live service yet.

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

Other programs on the same machine (scripts, CLI tools, servers such as elliott-wave-trader) can get the current access token from `GET http://localhost:3001/schwab-token`. It returns `{ token, accessToken, refreshTime }`, with `Cache-Control: no-store`. It has no login, so it only answers a program on this machine talking to the app directly:
- the connection comes from loopback (`127.0.0.1` or `::1`);
- the `Host` header is `localhost`, `127.0.0.1` or `[::1]`, with the app's port or none. This stops DNS rebinding: a page on `http://rebind.example:3001` whose name is made to resolve to 127.0.0.1. Its fetch of `/schwab-token` is same-origin over plain http, so the browser sends neither `Origin` nor `Sec-Fetch-*`, and only `Host` gives it away;
- there's no `Origin` or `Sec-Fetch-Site` header. This stops a page on another site that gets your browser to ask `http://localhost:3001/schwab-token` directly: a cross-origin request carries `Origin`, and browsers send `Sec-Fetch-*` to `localhost`, `127.0.0.1` and `[::1]` (they send Fetch Metadata only to https and local addresses, not on every request). Node's own `fetch` sends `Sec-Fetch-Mode` but not `Sec-Fetch-Site`, so it still works;
- there's no `Forwarded`, `X-Forwarded-*`, `Via` or `X-Real-IP` header, so it didn't come through a reverse proxy that marks what it forwards. nginx doesn't by default; see "Running behind a reverse proxy". The UI's dev server doesn't forward this route at all, and marks what it does forward.

Anything else gets `403 {"error":"Forbidden"}`; the server log says which check failed. There are no CORS headers on this route. `curl http://localhost:3001/schwab-token`, axios and Node's `fetch` work as they are. If the tool's environment sets `HTTP_PROXY`, make sure `NO_PROXY` includes `localhost`, or the request goes through that proxy and won't reach the app directly.

Settings in `.env`, both optional:
- `SCHWAB_TOKEN_ROUTE`: `true` or `false`. On by default for a self-hosted copy and off for `DEPLOYMENT=hosted`; when it's off the route answers 404.
- `SCHWAB_TOKEN_SECRET`: when set, callers must also send `Authorization: Bearer <the secret>` (`Bearer` in any case), or they get `401 {"error":"Unauthorized"}`. Not needed on a machine only you use. Set it if other people or containers share this machine's loopback, or if anything on this machine forwards outside requests to the app (see "Running behind a reverse proxy"). Then give the tool the same secret, e.g. `curl -H "Authorization: Bearer $SCHWAB_TOKEN_SECRET" http://localhost:3001/schwab-token`.

## Back tests

Back tests, analyses and variable checks run on worker threads, so a long one doesn't hold up the rest of the app. Settings in `.env`, all optional:
- `BACKTEST_WORKERS`: how many run at once. The default is one less than your CPU cores, at most 4. `0` runs them on the main thread.
- `BACKTEST_MAX_PER_USER`: how many one user may have running or waiting; past that, the request gets a 429. The default `0` means no limit.
- `BACKTEST_TIMEOUT_MS`: a back test running longer is stopped. The default is 10 minutes; `0` means no limit. At most 2147483647 (about 24.8 days), Node's longest timer.
- `BACKTEST_MAX_WAITING`: how many back tests, from all users, may wait for a free worker; past that, the request gets a 503. The default is 20; `0` means no limit.
- `BACKTEST_MAX_WAIT_MS`: a back test still waiting for a worker after this long is dropped with a 503. The default is 5 minutes; `0` means no limit.
- `DEPLOYMENT`: `self-hosted` (the default) or `hosted`. It only changes defaults: the hosted profile allows 2 back tests per user, stops them after 5 minutes, lets 50 wait for at most 1 minute, turns off `/schwab-token` (see "Schwab sign-in" above), closes sign-up and listens on every interface (see "Running the server").

## Browser access (CORS)

The frontend doesn't need CORS: in production the app serves it from its own origin, and in development the webpack dev server (port 3000) proxies the API calls to port 3001, so the browser sees one origin. So by default the API sends no CORS headers, and a page on another site can't read its answers.

To let a frontend on another origin call the API, list its origins in `CORS_ORIGINS`, comma separated, for example `CORS_ORIGINS=https://stocks.example,http://localhost:8080`. Each entry is a bare origin (`scheme://host[:port]`, no path or trailing slash); `*` isn't accepted. The app writes each one the way browsers send it in `Origin`, which is what it's compared with: lowercase, without the default port, and with an international name in punycode. So `HTTPS://Stocks.Example:443` works as `https://stocks.example`. It applies to `/api` and `/user`; `/api` requests still need the login token. `/schwab-token` never sends CORS headers.

## MCP server

Claude (Claude Code, Claude Desktop or any MCP client) can read your groups, strategies, runs, back-test results and transactions through an MCP server. It calls the same services as the REST API, with the same ownership checks.

- **Transport: stdio.** The client starts the server as a child process on the same machine. Nothing listens on a port, so there's no login to configure.
- **User: one per install.** It acts for `MCP_USER_ID` or `MCP_USERNAME` from `.env`. With neither set, it uses the install's only user, and refuses to start if there are several.
- It reads the same `.env` as the app (database, market data, back-test settings) and needs the database running. The web server doesn't need to be running.

Add it to Claude Code (from the app's folder):

    claude mcp add stock-app -- npm run --silent --prefix "$PWD" mcp

`--silent` matters: stdout carries the protocol, and npm otherwise prints a banner there. After `npm run build`, `node build/mcp/main.js` (run from the app's folder) starts it without ts-node.

Tools:
- `list_groups`, `list_strategies`, `list_runs`, `list_back_test_results`, `list_transactions`: read only.
- `start_back_test` returns a job id at once; `get_back_test` gives its status and, when done, each strategy's trades, win rate, return and drawdown; `list_back_test_jobs` lists them. They run on this process's own back-test workers (the `BACKTEST_*` settings apply), and the results are saved like back tests run in the app. Jobs are kept in memory: an hour after they finish, and not across restarts.
- `describe_variables`, also the resource `stock-app://variables`: every indicator variable a filter can use, its params, and the filter format.

Live runs are controlled by the web server, so `list_runs` shows each run's status from the database.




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

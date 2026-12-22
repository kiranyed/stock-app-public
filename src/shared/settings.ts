import { isIP } from "net";
import os from "os";
import { LOG_FORMATS, LogFormat } from "./logger";

/**
 * Settings that differ between a self-hosted copy and the hosted site. `DEPLOYMENT` only picks
 * the defaults; each setting can be overridden on its own. Code reads the setting, never the
 * deployment (REFACTOR.md §6, "Two deployment profiles").
 */
export type Deployment = "self-hosted" | "hosted";

/**
 * Who may create an account (`SIGN_UP`):
 * - `first-user`: only while the install has no users, so the operator's own account is the
 *   only one. The Schwab sign-in and the MCP server belong to the install, so a second account
 *   could re-sign the install into another Schwab account.
 * - `open`: anyone who can reach the app.
 * - `closed`: no one. Existing users still log in.
 */
export type SignUp = "first-user" | "open" | "closed";
const SIGN_UP_MODES: readonly SignUp[] = ["first-user", "open", "closed"];

/** One address the server listens on. `optional`: skipped, with a log line, if this machine doesn't have it. */
export interface IListenAddress {
  host: string;
  optional: boolean;
}

export interface ISettings {
  deployment: Deployment;
  /** Worker threads for back tests (`BACKTEST_WORKERS`). 0 runs them on the main thread. */
  backTestWorkers: number;
  /** Back tests one user may have running or waiting at once (`BACKTEST_MAX_PER_USER`). 0 means no limit. */
  backTestsPerUser: number;
  /** A back test running longer than this is stopped (`BACKTEST_TIMEOUT_MS`, at most about 24.8 days). 0 means no limit. */
  backTestTimeoutMs: number;
  /** Back tests that may wait for a free worker, across all users (`BACKTEST_MAX_WAITING`); 503 past it. 0 means no limit. */
  backTestMaxWaiting: number;
  /** A back test still waiting for a worker after this long is dropped with a 503 (`BACKTEST_MAX_WAIT_MS`). 0 means no limit. */
  backTestMaxWaitMs: number;
  /**
   * After an entry or exit alert goes to a user on a channel, later ones wait this long and are
   * sent together as one digest (`ALERT_DIGEST_MS`). 0 sends each at once. System alerts never wait.
   */
  alertDigestMs: number;
  /**
   * Whether `GET /schwab-token` hands the Schwab access token to other tools on this machine
   * (`SCHWAB_TOKEN_ROUTE`, true or false). On for a self-hosted copy, off on the hosted site,
   * which has no such tools.
   */
  schwabTokenRoute: boolean;
  /**
   * Browser origins allowed to call the REST API from another origin (`CORS_ORIGINS`, comma
   * separated, e.g. `https://stocks.example`). None by default in either profile: the frontend is
   * served from the API's own origin, by Express or through the dev server's proxy.
   */
  corsOrigins: string[];
  /** Who may create an account (`SIGN_UP`); see `SignUp`. */
  signUp: SignUp;
  /**
   * The addresses the server listens on (`LISTEN_HOST`: `localhost`, or IP addresses, comma
   * separated). Self-hosted, `localhost`, which means 127.0.0.1 and ::1: the browser and the local
   * tools are on the same machine. Hosted, `0.0.0.0` (every IPv4 interface), as in a container.
   */
  listen: IListenAddress[];
  /** The port the server listens on (`PORT`), 3001 by default. */
  port: number;
  /** Loopback-only port for local token clients (`SCHWAB_TOKEN_PORT`), 3002 by default. */
  schwabTokenPort: number;
  /**
   * Whether the web server serves MCP over Streamable HTTP (`MCP_HTTP`, true or false), on its own
   * loopback-only port, to MCP clients on this machine. That server can also start, pause, resume
   * and end live runs, which the stdio server can't: they live in the web server. On for a
   * self-hosted copy, off on the hosted site.
   */
  mcpHttp: boolean;
  /** Loopback-only port for the MCP endpoint (`MCP_PORT`), 3003 by default. */
  mcpPort: number;
  /**
   * How log lines are written (`LOG_FORMAT`): `text` for a terminal, or `json`, one object per
   * line for a host that collects them. Text self-hosted, JSON hosted. See logger.ts.
   */
  logFormat: LogFormat;
}

const MINUTE = 60_000;
/** Node's longest timer; a longer one fires after 1 ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** One core stays free for requests and live runs; more than 4 rarely helps one database. */
const defaultWorkers = () => Math.min(4, Math.max(1, os.availableParallelism() - 1));

/** What a profile picks. `listenHost` is the `LISTEN_HOST` text it stands for. */
type IProfileDefaults = Omit<ISettings, "deployment" | "corsOrigins" | "listen" | "port" | "schwabTokenPort" | "mcpPort"> & { listenHost: string };

const DEFAULTS: Record<Deployment, () => IProfileDefaults> = {
  "self-hosted": () => ({
    backTestWorkers: defaultWorkers(),
    backTestsPerUser: 0,
    backTestTimeoutMs: 10 * MINUTE,
    backTestMaxWaiting: 20,
    backTestMaxWaitMs: 5 * MINUTE,
    alertDigestMs: 5 * MINUTE,
    schwabTokenRoute: true,
    mcpHttp: true,
    logFormat: "text",
    // the operator's own account, and nobody else's
    signUp: "first-user",
    listenHost: "localhost",
  }),
  hosted: () => ({
    backTestWorkers: defaultWorkers(),
    backTestsPerUser: 2,
    backTestTimeoutMs: 5 * MINUTE,
    backTestMaxWaiting: 50,
    backTestMaxWaitMs: MINUTE,
    // a shared email provider sends for every user
    alertDigestMs: 15 * MINUTE,
    // no local tools on a shared server; the operator can still turn it on
    schwabTokenRoute: false,
    // the MCP server acts for the install's one user; a shared server has many
    mcpHttp: false,
    logFormat: "json",
    // Reachable from the internet, with no email verification yet: "open" would let anyone in,
    // and "first-user" would hand a fresh deploy to whoever finds it first. The operator sets
    // SIGN_UP=first-user to create their own account, then takes it out again.
    signUp: "closed",
    listenHost: "0.0.0.0",
  }),
};

const wholeNumber = (name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number, 0 or more; got "${raw}"`);
  }
  if (value > max) throw new Error(`${name} must be at most ${max}; got "${raw}"`);
  return value;
};

const flag = (name: string, fallback: boolean) => {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${name} must be true or false; got "${process.env[name]}"`);
};

/** `scheme://host[:port]` and nothing after it: no path (not even "/"), query, fragment or user name. */
const BARE_ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]+$/i;

/**
 * A comma-separated list of origins (scheme://host[:port], no path). `*` is not accepted.
 *
 * Each entry is put in the form a browser sends in `Origin` (lowercase scheme and host, no
 * default port, punycode), because the CORS check compares strings exactly: written as
 * `https://Stocks.example:443`, an entry would otherwise never match. Anything an origin can't
 * express (a path, a query) is refused rather than dropped, so a mistaken entry doesn't
 * quietly allow more than meant.
 */
const origins = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let origin = "null";
      try {
        if (BARE_ORIGIN.test(entry)) origin = new URL(entry).origin;
      } catch {
        // not a URL; reported below
      }
      // "null" is the origin of anything but http(s), ws(s) and the like
      if (origin === "null") {
        throw new Error(`${name} must list origins like https://stocks.example, comma separated; got "${entry}"`);
      }
      return origin;
    });

const logFormat = (name: string, fallback: LogFormat): LogFormat => {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  const value = LOG_FORMATS.find((f) => f === raw);
  if (!value) throw new Error(`${name} must be text or json; got "${process.env[name]}"`);
  return value;
};

const signUpMode = (name: string, fallback: SignUp): SignUp => {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  const mode = SIGN_UP_MODES.find((m) => m === raw);
  if (!mode) throw new Error(`${name} must be first-user, open or closed; got "${process.env[name]}"`);
  return mode;
};

/**
 * Loopback on both families. `listen(port, "localhost")` would bind only the address `localhost`
 * resolves to first (::1 on macOS), and a tool that tries the other one would find nothing there.
 * Each is skipped if the machine doesn't have it (no IPv6); the server needs at least one.
 */
const LOOPBACK: IListenAddress[] = [
  { host: "127.0.0.1", optional: true },
  { host: "::1", optional: true },
];

/**
 * `localhost`, or IP addresses, comma separated. Other host names are refused: Node would listen
 * on just one of the addresses a name resolves to.
 */
const listenAddresses = (name: string, fallback: string): IListenAddress[] => {
  const raw = process.env[name]?.trim() || fallback;
  const addresses = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .flatMap((entry): IListenAddress[] => {
      if (entry.toLowerCase() === "localhost") return LOOPBACK;
      if (isIP(entry)) return [{ host: entry, optional: false }];
      throw new Error(
        `${name} must be localhost or IP addresses such as 127.0.0.1, ::1 or 0.0.0.0, comma separated; got "${entry}"`,
      );
    });
  if (!addresses.length) throw new Error(`${name} must name at least one address; got "${raw}"`);
  // the same address twice would fail against itself with EADDRINUSE; if it's named on its own, it's required
  const byHost = new Map<string, IListenAddress>();
  for (const { host, optional } of addresses) {
    byHost.set(host, { host, optional: optional && (byHost.get(host)?.optional ?? true) });
  }
  return [...byHost.values()];
};

/**
 * Each listener that is turned on needs its own port. 0 (any free port, as in tests) never clashes.
 * Exported for `AppServer.start`, which can be given other ports than the settings'.
 */
export const checkPorts = (ports: Pick<ISettings, "port" | "schwabTokenRoute" | "schwabTokenPort" | "mcpHttp" | "mcpPort">) => {
  const listeners: [string, number][] = [["PORT", ports.port]];
  if (ports.schwabTokenRoute) listeners.push(["SCHWAB_TOKEN_PORT", ports.schwabTokenPort]);
  if (ports.mcpHttp) listeners.push(["MCP_PORT", ports.mcpPort]);
  for (const [i, [name, port]] of listeners.entries()) {
    const clash = listeners.slice(0, i).find(([, other]) => port !== 0 && other === port);
    if (!clash) continue;
    const enabled = name === "MCP_PORT" ? "MCP_HTTP" : "SCHWAB_TOKEN_ROUTE";
    throw new Error(`${name} must differ from ${clash[0]} when ${enabled} is enabled`);
  }
};

/** The current settings, read from the environment each call. Throws on an invalid value. */
export const settings = (): ISettings => {
  const deployment = (process.env.DEPLOYMENT?.trim() || "self-hosted") as Deployment;
  // own keys only: `in` would also accept "constructor", "toString" and the like
  if (!Object.prototype.hasOwnProperty.call(DEFAULTS, deployment)) {
    throw new Error(`DEPLOYMENT must be "self-hosted" or "hosted"; got "${deployment}"`);
  }
  const { listenHost, ...defaults } = DEFAULTS[deployment]();
  const resolved: ISettings = {
    deployment,
    backTestWorkers: wholeNumber("BACKTEST_WORKERS", defaults.backTestWorkers),
    backTestsPerUser: wholeNumber("BACKTEST_MAX_PER_USER", defaults.backTestsPerUser),
    backTestTimeoutMs: wholeNumber("BACKTEST_TIMEOUT_MS", defaults.backTestTimeoutMs, MAX_TIMEOUT_MS),
    backTestMaxWaiting: wholeNumber("BACKTEST_MAX_WAITING", defaults.backTestMaxWaiting),
    backTestMaxWaitMs: wholeNumber("BACKTEST_MAX_WAIT_MS", defaults.backTestMaxWaitMs, MAX_TIMEOUT_MS),
    alertDigestMs: wholeNumber("ALERT_DIGEST_MS", defaults.alertDigestMs, MAX_TIMEOUT_MS),
    schwabTokenRoute: flag("SCHWAB_TOKEN_ROUTE", defaults.schwabTokenRoute),
    corsOrigins: origins("CORS_ORIGINS"),
    signUp: signUpMode("SIGN_UP", defaults.signUp),
    listen: listenAddresses("LISTEN_HOST", listenHost),
    port: wholeNumber("PORT", 3001, 65535),
    schwabTokenPort: wholeNumber("SCHWAB_TOKEN_PORT", 3002, 65535),
    mcpHttp: flag("MCP_HTTP", defaults.mcpHttp),
    mcpPort: wholeNumber("MCP_PORT", 3003, 65535),
    logFormat: logFormat("LOG_FORMAT", defaults.logFormat),
  };
  checkPorts(resolved);
  return resolved;
};

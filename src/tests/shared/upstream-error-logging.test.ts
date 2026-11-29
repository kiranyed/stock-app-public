// Failed calls to outside services must never put a credential into the logs. A local server on
// 127.0.0.1 stands in for Massive, Schwab and Mailgun (nothing else is called), answers with
// errors, and every log line written while the error goes through the app's loggers is checked.
import http from "http";
import { AddressInfo } from "net";
import util from "util";
import axios from "axios";
import { Request, Response } from "express";
import { MassiveClient } from "../../providers/massive/massive-client";
import { SchwabClient } from "../../providers/schwab/schwab-client";
import { SchwabAuth } from "../../providers/schwab/schwab-auth";
import { MailgunNotifier } from "../../notify/mailgun-notifier";
import { errorCatcher } from "../../middleware/error-middleware";
import { toolResult } from "../../mcp/mcp-server";
import { UpstreamError, redactError } from "../../shared/upstream-error";

vi.mock("../../shared/services/db-api");

const MASSIVE_KEY = "massive-secret-7f3a";
const BEARER = "schwab-bearer-91c2";
const BEARER_AFTER_REFRESH = "schwab-bearer-after-refresh-55d0";
const MAILGUN_KEY = "mailgun-secret-0b8e";
const SCHWAB_SECRET = "schwab-app-secret-c4d1";
const REFRESH = "schwab-refresh-token-e9a7";
const SECRETS = [MASSIVE_KEY, BEARER, BEARER_AFTER_REFRESH, MAILGUN_KEY, SCHWAB_SECRET, REFRESH];

/** What the fake service answers next, and every request it got (to show the secrets were sent). */
let reply: { status: number; body: unknown } = { status: 500, body: {} };
const received: string[] = [];
let server: http.Server;
let origin = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body}`);
      res.writeHead(reply.status, { "Content-Type": "application/json" });
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const saved = { ...process.env };
let logged: string[];
beforeEach(() => {
  received.length = 0;
  logged = [];
  for (const level of ["error", "warn", "log", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(util.formatWithOptions({ depth: 8 }, ...args));
    });
  }
  process.env.MASSIVE_API_KEY = MASSIVE_KEY;
  process.env.MASSIVE_API_URL = `${origin}/massive`;
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Sends `err` through every logger that prints a whole error, and returns what was logged. */
const logEverywhere = async (err: unknown): Promise<string> => {
  const next = vi.fn();
  errorCatcher(err as Error, { method: "GET", originalUrl: "/api/run/back-test" } as Request, {} as Response, next);
  await toolResult(() => Promise.reject(err));
  console.error("[restore] could not reload runs 1; left as they are", redactError(err));
  console.error("[Startup] Failed to reload runs:", redactError(err));
  return logged.join("\n");
};

const expectNoSecrets = (text: string) => {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  // the base64 basic-auth headers too
  for (const secret of [MAILGUN_KEY, SCHWAB_SECRET]) {
    expect(text).not.toContain(Buffer.from(`api:${secret}`).toString("base64"));
    expect(text).not.toContain(Buffer.from(`app-key:${secret}`).toString("base64"));
  }
};

describe("a failed Massive request", () => {
  it.each([
    [429, { status: "ERROR", error: "You've exceeded the maximum requests per minute" }, "429 Too Many Requests", '"You\'ve exceeded the maximum requests per minute"'],
    [500, { status: "ERROR", message: `internal error for apiKey=${MASSIVE_KEY}` }, "500 Internal Server Error", '"internal error for apiKey=[redacted]"'],
    [401, "unknown API Key", "401 Unauthorized", '"unknown API Key"'],
  ])("answering %i is logged without the key, keeping the status", async (status, body, outcome, detail) => {
    reply = { status, body };
    const err = await MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 }).catch((e) => e);

    expect(received.join()).toContain(MASSIVE_KEY); // the key did go to the service
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.status).toBe(status);
    expect(err.response).toEqual({ status });
    expect(err.message).toBe(`Massive GET /massive/v2/aggs/ticker/AAPL/range/1/day/1/2 failed: ${outcome} (${detail})`);
    const text = await logEverywhere(err);
    expect(text).toContain(`failed: ${outcome}`);
    expectNoSecrets(text);
  });

  it("with no response is logged without the key, with the network error code", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    process.env.MASSIVE_API_URL = `http://127.0.0.1:${port}`;

    const err = await MassiveClient.getMarketStatus().catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.status).toBeUndefined();
    expect(err.code).toBe("ECONNREFUSED");
    expect(err.message).toBe("Massive GET /v1/marketstatus/now failed: no response (ECONNREFUSED)");
    expectNoSecrets(await logEverywhere(err));
  });
});

describe("a failed Schwab request", () => {
  beforeEach(() => {
    vi.spyOn(SchwabAuth, "getAccessToken").mockResolvedValue(BEARER);
    vi.spyOn(SchwabAuth, "forceRefresh").mockResolvedValue(BEARER_AFTER_REFRESH);
  });

  it("answering 500 is logged without the bearer token", async () => {
    reply = { status: 500, body: { errors: [{ title: "Internal", detail: "try later" }] } };
    const err = await SchwabClient.request(`${origin}/marketdata/v1/quotes`, "get", undefined, { symbols: "AAPL" }).catch(
      (e) => e,
    );
    expect(received.join()).toContain(BEARER);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.status).toBe(500);
    expect(err.message).toMatch(/^Schwab GET \/marketdata\/v1\/quotes failed: 500 Internal Server Error \(/);
    expectNoSecrets(await logEverywhere(err));
  });

  it("still retries a 401 once with a fresh token, and logs neither token when that fails too", async () => {
    reply = { status: 401, body: { error: "invalid token" } };
    const err = await SchwabClient.request(`${origin}/marketdata/v1/markets`, "get").catch((e) => e);
    expect(received).toHaveLength(2);
    expect(received[1]).toContain(BEARER_AFTER_REFRESH);
    expect(err.status).toBe(401);
    expectNoSecrets(await logEverywhere(err));
  });

  it("at sign-in is logged without the app secret or the code, and still reads as a rejected code", async () => {
    process.env.SCHWAB_APP_KEY = "app-key";
    process.env.SCHWAB_SECRET = SCHWAB_SECRET;
    process.env.SCHWAB_REDIRECT_URI = "https://127.0.0.1";
    const post = axios.post.bind(axios);
    // the token URL is fixed, so point the real request at the local server instead
    vi.spyOn(axios, "post").mockImplementation((_url, data, config) => post(`${origin}/v1/oauth/token`, data, config));
    reply = { status: 400, body: { error: "invalid_grant", error_description: `bad code ${REFRESH}` } };

    const err = await SchwabAuth.completeSignIn(REFRESH).catch((e) => e);
    expect(received.join()).toContain(Buffer.from(`app-key:${SCHWAB_SECRET}`).toString("base64"));
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toBe('Schwab sign-in POST /v1/oauth/token failed: 400 Bad Request ("invalid_grant: bad code [redacted]")');
    // the sign-in route turns a 400/401 from Schwab into "Schwab rejected the code"
    expect(err.response?.status).toBe(400);
    expectNoSecrets(await logEverywhere(err));
  });
});

describe("a failed Mailgun send", () => {
  it("is logged without the API key", async () => {
    reply = { status: 500, body: { message: "Internal" } };
    const notifier = MailgunNotifier.fromEnv({
      MAILGUN_API_KEY: MAILGUN_KEY,
      MAILGUN_DOMAIN: "mg.example.com",
      NOTIFY_EMAIL_FROM: "a@example.com",
      NOTIFY_EMAIL_TO: "b@example.com",
      MAILGUN_API_URL: origin,
    })!;
    const err = await notifier.send({ subject: "s", body: "b" }).catch((e) => e);
    expect(received.join()).toContain(Buffer.from(`api:${MAILGUN_KEY}`).toString("base64"));
    expect(err.message).toBe('Mailgun POST /v3/mg.example.com/messages failed: 500 Internal Server Error ("Internal")');
    expectNoSecrets(await logEverywhere(err));
  });
});

describe("redactError", () => {
  it("turns a raw AxiosError from any client into one without config, request or headers", async () => {
    reply = { status: 503, body: "down" };
    const raw = await axios
      .get(`${origin}/anything?apiKey=${MASSIVE_KEY}`, { headers: { Authorization: `Bearer ${BEARER}` } })
      .catch((e) => e);
    expect(util.inspect(raw, { depth: 8 })).toContain(MASSIVE_KEY); // what the loggers used to print

    const safe = redactError(raw) as UpstreamError;
    expect(safe).toBeInstanceOf(UpstreamError);
    expect(safe.message).toBe('HTTP request GET /anything failed: 503 Service Unavailable ("down")');
    expectNoSecrets(util.inspect(safe, { depth: 8 }));
    expectNoSecrets(await logEverywhere(raw));
  });

  it("strips config, request, response and cause from other errors, keeping message, name and status", () => {
    const other = Object.assign(new Error("boom"), {
      name: "TwilioError",
      status: 502,
      config: { headers: { Authorization: `Basic ${MAILGUN_KEY}` } },
      cause: { apiKey: MASSIVE_KEY },
    });
    const safe = redactError(other) as Error & { status?: number };
    expect(safe).toMatchObject({ message: "boom", name: "TwilioError", status: 502 });
    expectNoSecrets(util.inspect(safe, { depth: 8 }));
  });

  it("leaves other values alone", () => {
    const plain = new Error("plain");
    expect(redactError(plain)).toBe(plain);
    expect(redactError("text")).toBe("text");
  });
});

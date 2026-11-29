// What redactError and the clients remove from errors before they're logged or stored: SQL with
// values in it, Twilio's account SID, secrets in encoded forms, and errors nested in others.
// The only network use is a connection to a closed port on 127.0.0.1.
import http from "http";
import { AddressInfo } from "net";
import util from "util";
import axios from "axios";
import { Request, Response } from "express";
import { DatabaseAPI } from "../../shared/services/db-api";
import { SchwabAuth } from "../../providers/schwab/schwab-auth";
import { MailgunNotifier } from "../../notify/mailgun-notifier";
import { TwilioNotifier } from "../../notify/twilio-notifier";
import { AlertOutbox } from "../../notify/alert-outbox";
import { configuredNotifiers } from "../../notify/notifiers";
import AlertRepository from "../../shared/services/repos/alert-repository";
import { errorCatcher } from "../../middleware/error-middleware";
import { UpstreamError, forgetSecrets, redactError, rememberSecrets } from "../../shared/upstream-error";
import type { Mock, Mocked } from "vitest";

vi.mock("../../shared/services/db-api");
vi.mock("../../notify/notifiers");
vi.mock("../../shared/services/repos/alert-repository");

const REFRESH = "schwab-refresh-token-7c1e";
const ACCESS = "schwab-access-token-3b9d";
const SCHWAB_SECRET = "schwab-app-secret-a8f2";
const MAILGUN_KEY = "mailgun-key-5e60";
// Build a clearly synthetic SID at runtime so repository secret scanners do not mistake it for a credential.
const SID = `AC${"0123456789abcdef".repeat(2)}`;
const TWILIO_TOKEN = "twilio-auth-token-91fe";
const b64 = (text: string) => Buffer.from(text).toString("base64");

const inspect = (value: unknown) => util.inspect(value, { depth: 8 });
/** `new Error(message, { cause })` and AggregateError, which the ES2020 target's types lack. */
const withCause = (message: string, cause: unknown) => Object.assign(new Error(message), { cause });
const Aggregate = (globalThis as unknown as { AggregateError: new (errors: unknown[], message: string) => Error & { errors: unknown[] } })
  .AggregateError;

/** Makes the notifier's Twilio client fail its next message with `err`. */
const stubCreate = (sms: TwilioNotifier, err: unknown) => {
  const { messages } = (sms as unknown as { client: { messages: { create: (...args: unknown[]) => Promise<unknown> } } })
    .client;
  vi.spyOn(messages, "create").mockRejectedValue(err);
};
const expectNone = (text: string, secrets: string[]) => {
  for (const secret of secrets) expect(text).not.toContain(secret);
};

/** An AxiosError from a connection refused on 127.0.0.1 (nothing listens on the port). */
const refusedAxiosError = async (path: string, config: object = {}) => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  return axios.post(`http://127.0.0.1:${port}${path}`, "Body=hi", config).catch((e) => e);
};

const saved = { ...process.env };
let logged: string[];
beforeEach(() => {
  vi.clearAllMocks();
  forgetSecrets();
  SchwabAuth.reset();
  logged = [];
  for (const level of ["error", "warn", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(util.formatWithOptions({ depth: 8 }, ...args));
    });
  }
  Object.assign(process.env, {
    SCHWAB_APP_KEY: "app-key",
    SCHWAB_SECRET,
    SCHWAB_REDIRECT_URI: "https://127.0.0.1",
  });
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("a failed save of the Schwab refresh token", () => {
  it("uses placeholders, and logs the MySQL error without the SQL or the token", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({
      data: { access_token: ACCESS, refresh_token: REFRESH, expires_in: 1800 },
    });
    const dbError = Object.assign(new Error(`Duplicate entry '${REFRESH}' for key 'properties.value'`), {
      code: "ER_DUP_ENTRY",
      errno: 1062,
      sqlState: "23000",
      sqlMessage: `Duplicate entry '${REFRESH}' for key 'properties.value'`,
      // mysql2 puts the values into `sql`, placeholders or not
      sql: `INSERT INTO properties (name, value) VALUES ('schwab_refresh_token', '${REFRESH}'), ('schwab_refresh_issued_at', '1')`,
    });
    (DatabaseAPI.modify as Mock).mockRejectedValue(dbError);

    const err = await SchwabAuth.completeSignIn("code-0123456789").catch((e) => e);
    expect(err).toBe(dbError);
    const [sql, params] = (DatabaseAPI.modify as Mock).mock.calls[0];
    expect(sql).not.toContain(REFRESH);
    expect(params).toContain(REFRESH);

    errorCatcher(err, { method: "POST", originalUrl: "/api/schwab/sign-in" } as Request, {} as Response, vi.fn());
    const text = logged.join("\n");
    expectNone(text, [REFRESH, "INSERT INTO properties"]);
    for (const kept of ["ER_DUP_ENTRY", "1062", "23000", "Duplicate entry '[redacted]'"]) expect(text).toContain(kept);
  });
});

describe("TwilioNotifier", () => {
  const notifier = () =>
    TwilioNotifier.fromEnv({
      TWILIO_ACCOUNT_SID: SID,
      TWILIO_AUTH_TOKEN: TWILIO_TOKEN,
      TWILIO_FROM_NUMBER: "+15550000000",
      NOTIFY_SMS_TO: "+15551111111",
    })!;

  it("turns a network failure into an error without the account SID or the token", async () => {
    const raw = await refusedAxiosError(`/2010-04-01/Accounts/${SID}/Messages.json`, {
      auth: { username: SID, password: TWILIO_TOKEN },
    });
    expect(inspect(raw)).toContain(SID);
    const sms = notifier();
    stubCreate(sms, raw);

    const err = await sms.send({ subject: "", body: "hi" }).catch((e) => e);
    expect(err).not.toBe(raw);
    expect(axios.isAxiosError(err)).toBe(false);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toBe(
      "Twilio POST /2010-04-01/Accounts/[redacted]/Messages.json failed: no response (ECONNREFUSED)",
    );
    expectNone(inspect(err), [SID, TWILIO_TOKEN, b64(`${SID}:${TWILIO_TOKEN}`)]);
  });

  it("and the outbox stores and logs only that scrubbed message", async () => {
    const raw = await refusedAxiosError(`/2010-04-01/Accounts/${SID}/Messages.json`);
    const sms = notifier();
    stubCreate(sms, raw);
    const repo = AlertRepository as Mocked<typeof AlertRepository>;
    (configuredNotifiers as Mock).mockReturnValue([sms]);
    repo.due.mockResolvedValueOnce([
      { id: 1, user_id: 1, run_id: 2, kind: "system", channel: "sms", subject: "s", body: "b", attempts: 0 } as never,
    ]);
    repo.due.mockResolvedValue([]);
    repo.claim.mockResolvedValue(true);
    repo.markError.mockResolvedValue(1);

    await AlertOutbox.drain();

    const stored = repo.markError.mock.calls[0][1];
    expect(stored).toBe("Twilio POST /2010-04-01/Accounts/[redacted]/Messages.json failed: no response (ECONNREFUSED)");
    expectNone(logged.join("\n"), [SID, TWILIO_TOKEN]);
  });

  it("scrubs Twilio's own errors too, which can quote the account's path", async () => {
    const sms = notifier();
    const rest = Object.assign(new Error(`The requested resource /2010-04-01/Accounts/${SID}/Messages.json was not found`), {
      status: 404,
      code: 20404,
    });
    stubCreate(sms, rest);
    const err = await sms.send({ subject: "", body: "hi" }).catch((e) => e);
    expect(err).toMatchObject({ status: 404, code: 20404 });
    expect(err.message).toBe("The requested resource /2010-04-01/Accounts/[redacted]/Messages.json was not found");
  });
});

describe("scrubbing", () => {
  it("removes a secret as is, URL-encoded with %20 or +, and in base64", () => {
    const odd = "odd secret+/=value";
    const encoded = encodeURIComponent(odd);
    const forms = [odd, encoded, encoded.replace(/%20/g, "+"), b64(odd)];
    const safe = redactError(new Error(`seen: ${forms.join(" | ")}`), [odd]) as Error;
    expect(safe.message).toBe("seen: [redacted] | [redacted] | [redacted] | [redacted]");
    expectNone(inspect(safe), forms);
  });

  it("removes Mailgun's basic-auth header once the notifier exists", () => {
    MailgunNotifier.fromEnv({
      MAILGUN_API_KEY: MAILGUN_KEY,
      MAILGUN_DOMAIN: "mg.example.com",
      NOTIFY_EMAIL_FROM: "a@example.com",
      NOTIFY_EMAIL_TO: "b@example.com",
    });
    const safe = redactError(new Error(`Authorization: Basic ${b64(`api:${MAILGUN_KEY}`)}`)) as Error;
    expect(safe.message).toBe("Authorization: Basic [redacted]");
  });

  it("removes Schwab's basic-auth header and tokens once a token request was made", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ data: { access_token: ACCESS, refresh_token: REFRESH, expires_in: 1800 } });
    (DatabaseAPI.modify as Mock).mockResolvedValue(2);
    await SchwabAuth.completeSignIn("code-0123456789");
    const safe = redactError(
      new Error(`Basic ${b64(`app-key:${SCHWAB_SECRET}`)} Bearer ${ACCESS} refresh=${REFRESH} code=code-0123456789`),
    ) as Error;
    expect(safe.message).toBe("Basic [redacted] Bearer [redacted] refresh=[redacted] code=[redacted]");
  });

  it("puts Schwab's error code and description in the message", async () => {
    const err = new axios.AxiosError("Request failed with status code 401", "ERR_BAD_REQUEST", { method: "post", url: "https://api.schwabapi.com/v1/oauth/token" } as never, null, {
      status: 401,
      statusText: "Unauthorized",
      data: { error: "invalid_client", error_description: `Client authentication failed for ${SCHWAB_SECRET}` },
    } as never);
    const safe = redactError(err, [SCHWAB_SECRET], "Schwab sign-in") as Error;
    expect(safe.message).toBe(
      'Schwab sign-in POST /v1/oauth/token failed: 401 Unauthorized ("invalid_client: Client authentication failed for [redacted]")',
    );
  });
});

describe("nested errors", () => {
  it("redacts a cause that is an AxiosError, and drops one that is a plain object", async () => {
    rememberSecrets(MAILGUN_KEY);
    const raw = await refusedAxiosError(`/v3/x/messages?key=${MAILGUN_KEY}`, { auth: { username: "api", password: MAILGUN_KEY } });
    const withAxiosCause = redactError(withCause("send failed", raw)) as Error & { cause?: unknown };
    expect(withAxiosCause.cause).toBeInstanceOf(UpstreamError);
    expectNone(inspect(withAxiosCause), [MAILGUN_KEY]);

    const withObjectCause = redactError(withCause("send failed", { apiKey: MAILGUN_KEY })) as Error;
    expect("cause" in withObjectCause).toBe(false);
    expectNone(inspect(withObjectCause), [MAILGUN_KEY]);
  });

  it("redacts every error in an AggregateError", async () => {
    rememberSecrets(REFRESH);
    const raw = await refusedAxiosError("/x", { headers: { Authorization: `Bearer ${REFRESH}` } });
    const db = Object.assign(new Error("failed"), { code: "ER_X", sql: `UPDATE t SET v = '${REFRESH}'` });
    const safe = redactError(new Aggregate([raw, db], "all failed")) as InstanceType<typeof Aggregate>;
    expect(safe.errors).toHaveLength(2);
    expect(safe.errors[0]).toBeInstanceOf(UpstreamError);
    expect(safe.errors[1]).toMatchObject({ message: "failed", code: "ER_X" });
    expect("sql" in (safe.errors[1] as Error)).toBe(false);
    expectNone(inspect(safe), [REFRESH]);
  });

  it("drops other object-valued properties, keeps plain ones, and follows causes three levels down", () => {
    rememberSecrets(REFRESH);
    const level = (n: number, cause?: unknown) => Object.assign(withCause(`level ${n}`, cause), { sql: REFRESH });
    const chain = level(0, level(1, level(2, level(3, level(4)))));
    const err = Object.assign(chain, { retryable: true, attempt: 3, context: { token: REFRESH }, fn: () => REFRESH });
    const safe = redactError(err) as Error & Record<string, unknown>;
    expect(safe).toMatchObject({ message: "level 0", retryable: true, attempt: 3 });
    expect("context" in safe || "fn" in safe).toBe(false);
    const causes: string[] = [];
    for (let e = safe.cause as (Error & { cause?: unknown }) | undefined; e; e = e.cause as typeof e) causes.push(e.message);
    expect(causes).toEqual(["level 1", "level 2", "level 3"]);
    expectNone(inspect(safe), [REFRESH]);
  });

  it("copes with an error that is its own cause", () => {
    const loop = Object.assign(new Error("loop"), { sql: "x" });
    Object.defineProperty(loop, "cause", { value: loop });
    expect(() => inspect(redactError(loop))).not.toThrow();
  });
});

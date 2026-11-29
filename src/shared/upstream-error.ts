import axios, { AxiosError } from "axios";

/**
 * A failed call to an outside service (Massive, Schwab, Mailgun, Twilio …), with nothing that
 * can carry a credential: no request config, headers, full URL or response object, and no
 * `cause`. An AxiosError holds all of those, so logging one prints API keys and bearer tokens.
 *
 * `status` is the HTTP status, when there was a response, so callers can tell 401, 429 and 5xx
 * apart. `response.status` repeats it for code written against AxiosError's shape.
 */
export class UpstreamError extends Error {
  override readonly name = "UpstreamError";

  constructor(
    message: string,
    readonly status?: number,
    /** The network error code when there was no response (ECONNREFUSED, ECONNABORTED …). */
    readonly code?: string,
  ) {
    super(message);
  }

  get response(): { status: number } | undefined {
    return this.status === undefined ? undefined : { status: this.status };
  }
}

// ─── secrets ───────────────────────────────────────────────────────────────────

/** Credentials this process holds, newest last. Old access tokens drop off the front. */
const remembered = new Set<string>();
const MAX_REMEMBERED = 50;
/** Shorter values aren't credentials, and scrubbing them would mangle ordinary text. */
const MIN_SECRET_LENGTH = 6;

/**
 * Remembers credentials (API keys, tokens, basic-auth strings) so that every message
 * `fromAxios` and `redactError` build has them removed, in any form a URL, header or body
 * might show them. Kept in memory only, like the credentials themselves.
 */
export const rememberSecrets = (...values: (string | undefined | null)[]): void => {
  for (const value of values) {
    if (!value || value.length < MIN_SECRET_LENGTH) continue;
    remembered.delete(value);
    remembered.add(value);
    if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.values().next().value as string);
  }
};

/** For tests. */
export const forgetSecrets = (): void => remembered.clear();

/** A secret as it can appear in a log: as is, URL-encoded (with %20 or +) and base64. */
const formsOf = (secret: string): string[] => {
  const encoded = encodeURIComponent(secret);
  return [secret, encoded, encoded.replace(/%20/g, "+"), Buffer.from(secret).toString("base64")];
};

const allSecrets = (extra: readonly (string | undefined | null)[]): string[] => {
  const forms = new Set<string>();
  for (const secret of [...extra, ...remembered]) {
    if (!secret || secret.length < MIN_SECRET_LENGTH) continue;
    for (const form of formsOf(secret)) forms.add(form);
  }
  // longest first, so a secret that contains another is removed whole
  return [...forms].sort((a, b) => b.length - a.length);
};

/** `text` with every secret, in every form, replaced. */
const scrubText = (text: string, secrets: readonly string[]): string => {
  let out = text;
  for (const secret of secrets) if (out.includes(secret)) out = out.split(secret).join("[redacted]");
  return out;
};

const MAX_DETAIL = 200;

// ─── axios errors ──────────────────────────────────────────────────────────────

/**
 * The service's own explanation from an error response body: its `error` code,
 * `error_description` and `message` (whichever it gave, joined), or its `errors` list.
 */
const detailOf = (data: unknown): string | undefined => {
  if (typeof data === "string") return data.trim() || undefined;
  if (!data || typeof data !== "object") return undefined;
  const body = data as Record<string, unknown>;
  const parts = ["error", "error_description", "message"]
    .map((field) => body[field])
    .filter((value): value is string => typeof value === "string" && value.trim() !== "")
    .map((value) => value.trim());
  if (parts.length) return [...new Set(parts)].join(": ");
  if (Array.isArray(body.errors) && body.errors.length) return JSON.stringify(body.errors);
  return undefined;
};

/** The request's path, without its query (which can hold an API key) or host. */
const pathOf = (err: AxiosError): string => {
  const url = err.config?.url ?? "";
  try {
    return new URL(url, err.config?.baseURL || "http://unknown").pathname;
  } catch {
    return "(unreadable URL)";
  }
};

const upstreamFrom = (service: string, err: AxiosError, secrets: readonly string[]): UpstreamError => {
  const method = (err.config?.method ?? "get").toUpperCase();
  const status = err.response?.status;
  const outcome =
    status !== undefined
      ? `${status}${err.response?.statusText ? ` ${err.response.statusText}` : ""}`
      : `no response (${err.code ?? "network error"})`;
  const raw = detailOf(err.response?.data);
  const detail = raw === undefined ? undefined : scrubText(raw, secrets);
  const shown = detail && detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL)}…` : detail;
  // the path can hold one too (Twilio's holds the account SID)
  const message = scrubText(`${service} ${method} ${pathOf(err)} failed: ${outcome}`, secrets);
  return new UpstreamError(
    `${message}${shown ? ` (${JSON.stringify(shown)})` : ""}`,
    status,
    status === undefined ? err.code : undefined,
  );
};

/**
 * An UpstreamError for a failed axios call to `service`, like
 * `Massive GET /v2/aggs/ticker/AAPL/range/1/day/1/2 failed: 429 Too Many Requests ("slow down")`.
 * `secrets`, and every remembered one, are removed from the path and the service's message.
 * Anything that isn't an AxiosError is returned unchanged.
 */
export const fromAxios = (service: string, err: unknown, secrets: readonly (string | undefined)[] = []): unknown =>
  axios.isAxiosError(err) ? upstreamFrom(service, err, allSecrets(secrets)) : err;

// ─── any error ─────────────────────────────────────────────────────────────────

/** Properties that hold a request, its headers or its SQL (mysql2 puts the values in `sql`). */
const DROPPED = new Set(["sql", "config", "request", "response", "headers"]);
/** How deep `cause`, AggregateError's `errors` and other nested errors are followed. */
const MAX_DEPTH = 3;

const redact = (err: unknown, secrets: readonly string[], service: string, depth: number): unknown => {
  if (axios.isAxiosError(err)) return upstreamFrom(service, err, secrets);
  if (!(err instanceof Error)) return err;
  if (err instanceof UpstreamError) {
    const message = scrubText(err.message, secrets);
    return message === err.message ? err : new UpstreamError(message, err.status, err.code);
  }

  let changed = false;
  const scrub = (text: string) => {
    const out = scrubText(text, secrets);
    if (out !== text) changed = true;
    return out;
  };
  const nested = (value: unknown) => {
    const out = redact(value, secrets, service, depth + 1);
    if (out !== value) changed = true;
    return out;
  };

  const copy: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(err)) {
    if (key === "message" || key === "stack") continue;
    const value = (err as unknown as Record<string, unknown>)[key];
    const isErrorList = Array.isArray(value) && value.length > 0 && value.every((v) => v instanceof Error);
    if (DROPPED.has(key)) changed = true;
    else if (typeof value === "string") copy[key] = scrub(value);
    else if (value === null || (typeof value !== "object" && typeof value !== "function")) copy[key] = value;
    else if ((value instanceof Error || isErrorList) && depth < MAX_DEPTH) {
      copy[key] = Array.isArray(value) ? value.map(nested) : nested(value);
    } else changed = true; // an object we don't know, a function, or nested too deep
  }
  const message = scrub(err.message);
  const stack = err.stack === undefined ? undefined : scrub(err.stack);
  if (!changed) return err;
  return Object.assign(new Error(message), copy, { name: err.name, stack });
};

/**
 * `err`, safe to log or store. An AxiosError becomes an UpstreamError (`service` names it). Any
 * other error is copied with only its message, stack and plain-valued own properties (code,
 * errno, sqlState, sqlMessage, status …), with `secrets` and every remembered secret removed
 * from all of them. Dropped: `sql`, `config`, `request`, `response`, `headers`, and any other
 * object. Nested errors (`cause`, AggregateError's `errors`) are redacted the same way, three
 * levels deep. An error with nothing to remove is returned as it is, and so is anything that
 * isn't an error.
 */
export const redactError = (
  err: unknown,
  secrets: readonly (string | undefined)[] = [],
  service = "HTTP request",
): unknown => redact(err, allSecrets(secrets), service, 0);

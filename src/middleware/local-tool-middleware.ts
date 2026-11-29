import { createHash, timingSafeEqual } from "crypto";
import { NextFunction, Request, RequestHandler, Response } from "express";
import { StatusCodes } from "http-status-codes";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/;
/** Headers a reverse proxy adds. Any one of them means the caller may not be on this machine. */
const PROXY_HEADERS = ["forwarded", "via", "x-real-ip", "x-client-ip", "true-client-ip"];

/**
 * Why a request isn't from a program on this machine talking to it directly, or undefined if it is.
 * The checks, and what each one stops:
 * - the connection comes from loopback: anything on another machine;
 * - no `Origin` and no `Sec-Fetch-Site`: a page on another site that gets the user's browser to
 *   ask. A cross-origin `fetch` carries `Origin` (in every browser, old ones too), and browsers
 *   send `Sec-Fetch-*` to potentially trustworthy URLs, which `http://localhost:<port>`,
 *   127.0.0.1 and [::1] are. Node's own `fetch` sends `Sec-Fetch-Mode: cors` but never
 *   `Sec-Fetch-Site`, so `Sec-Fetch-Mode` alone is fine. This check doesn't see every browser
 *   request: a same-origin GET carries no `Origin`, and over plain http to any other name no
 *   `Sec-Fetch-*` either;
 * - `Host` is `localhost`, `127.0.0.1` or `[::1]`, with no port or the port the request came in
 *   on: DNS rebinding, where a hostile name (`http://rebind.example:<port>`) is made to resolve
 *   to 127.0.0.1, so the page's fetch is same-origin and sends neither header above. Only its
 *   `Host` gives it away;
 * - no `Forwarded`, `X-Forwarded-*`, `Via` or `X-Real-IP`: a reverse proxy on this machine,
 *   which makes every outside request come from loopback.
 * Reads the socket's address, not `req.ip`, so the `trust proxy` setting can't change the answer.
 */
export const notLocalReason = (req: Request): string | undefined => {
  if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "")) return "not from loopback";
  const headers = req.headers;
  if (headers.origin !== undefined || headers["sec-fetch-site"] !== undefined) return "from a browser";
  const host = LOCAL_HOST.exec((headers.host ?? "").toLowerCase());
  if (!host || (host[2] !== undefined && Number(host[2]) !== req.socket.localPort)) return "Host is not this machine";
  const proxied = Object.keys(headers).some((name) => name.startsWith("x-forwarded-") || PROXY_HEADERS.includes(name));
  if (proxied) return "through a proxy";
  return undefined;
};

const digest = (value: string) => createHash("sha256").update(value).digest();

/** `Bearer <credentials>`, trimmed: the scheme in any case, and any number of spaces after it (RFC 7235 §2.1). */
const BEARER = /^bearer\s+(.+)$/i;

/**
 * True when `Authorization: Bearer <secret>` carries exactly `secret`. The two are hashed first,
 * so `timingSafeEqual` compares equal lengths and the time taken doesn't depend on the secret.
 */
const hasSecret = (req: Request, secret: string) => {
  const match = BEARER.exec((req.headers.authorization ?? "").trim());
  return !!match && timingSafeEqual(digest(match[1]), digest(secret));
};

export interface ILocalToolOptions {
  /** A name for log lines, e.g. "/schwab-token". */
  name: string;
  /** Read on every request; when it gives a value, callers must send it as `Authorization: Bearer <value>`. */
  secret?: () => string | undefined;
}

/**
 * Lets a request through only from another program on this machine (see `notLocalReason`), and,
 * when a secret is set, only with that secret. A refusal says no more than 403 Forbidden (or 401
 * for a missing or wrong secret); the reason goes to the server log. Mount the route before any
 * CORS middleware, or outside its paths, so its answers carry no `Access-Control-Allow-Origin`.
 */
export const localToolOnly = ({ name, secret }: ILocalToolOptions): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    const reason = notLocalReason(req);
    if (reason) {
      console.warn(`[local-tool] refused ${req.method} ${name}: ${reason}`);
      res.status(StatusCodes.FORBIDDEN).json({ error: "Forbidden" });
      return;
    }
    const expected = secret?.();
    if (expected && !hasSecret(req, expected)) {
      console.warn(`[local-tool] refused ${req.method} ${name}: missing or wrong secret`);
      res.status(StatusCodes.UNAUTHORIZED).set("WWW-Authenticate", "Bearer").json({ error: "Unauthorized" });
      return;
    }
    next();
  };

import axios from "axios";
import { READ_TIMEOUT_MS } from "../market-data-provider";
import { isSymbol } from "../../shared/symbols";
import { fromAxios, rememberSecrets } from "../../shared/upstream-error";
import { IPolygonCandle, IPolygonCandleResponse } from "../../types/back-test-types";

/** Massive (formerly Polygon.io). The key is sent as the `apiKey` query parameter. */
const apiKey = () => process.env.MASSIVE_API_KEY || process.env.POLYGON_KEY;
const KEY_PARAM = "apiKey";

/** MASSIVE_API_URL (default `https://api.massive.com`), parsed, without a trailing slash. */
const baseUrl = (): URL => {
  const configured = (process.env.MASSIVE_API_URL || "https://api.massive.com").replace(/\/+$/, "");
  if (!URL.canParse(configured)) throw new Error(`MASSIVE_API_URL is not a URL: ${configured}`);
  return new URL(configured);
};

/** A path segment holding a symbol, which `pathUrl` checks instead of encoding. */
interface ISymbolSegment {
  symbol: string;
}

/**
 * The base URL plus a path of `segments`. A symbol must pass `isSymbol`, whose characters all
 * stand for themselves in a path (and a symbol is never `.` or `..`), so it goes in as it is:
 * percent-encoding a prefix like `I:SPX` would rely on Massive decoding `%3A`. A symbol that
 * fails throws before any request. Every other segment is percent-encoded.
 */
const pathUrl = (segments: (ISymbolSegment | string | number)[]): string => {
  const parts = segments.map((segment) => {
    if (typeof segment !== "object") return encodeURIComponent(String(segment));
    if (!isSymbol(segment.symbol)) {
      throw new Error(`Not a symbol, so not asking Massive for it: ${JSON.stringify(segment.symbol)}`);
    }
    return segment.symbol;
  });
  return `${baseUrl().href.replace(/\/+$/, "")}/${parts.join("/")}`;
};

/**
 * `search` without any `apiKey` parameter, in any casing (`get` adds the key once). The other
 * parameters keep their exact encoding, so a cursor reaches Massive as it was sent.
 */
const withoutKey = (search: string): string => {
  const keep = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => {
      if (!part) return false;
      const name = part.split("=")[0].replace(/\+/g, " ");
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        // a malformed escape can't spell apiKey; keep the raw name
      }
      return decoded.toLowerCase() !== KEY_PARAM.toLowerCase();
    });
  return keep.length ? `?${keep.join("&")}` : "";
};

/**
 * The next page: the configured base URL, plus `next_url`'s path below Massive's API root and
 * its query. So whatever host `next_url` names (Massive's own, api.polygon.io, a proxy), the
 * request, and with it the key, only goes to MASSIVE_API_URL.
 *
 * `next_url` is resolved against the page that returned it (`current`). Its path is taken as
 * relative to Massive's API root, except that a URL on the base's own origin that already
 * starts with the base's path (`/massive/v2/…` for a base of `…/massive`) has it removed first.
 * With a base of `http://proxy/massive`:
 * - `https://api.massive.com/v2/aggs/…?cursor=a` → `http://proxy/massive/v2/aggs/…?cursor=a`
 * - `/v2/aggs/…?cursor=a` → `http://proxy/massive/v2/aggs/…?cursor=a`
 * - `http://proxy/massive/v2/aggs/…?cursor=a` → the same URL
 * - `?cursor=b` → the current page's path with `?cursor=b`
 *
 * Anything that isn't http(s) (`javascript:`, `blob:`, `data:`) throws, like a failed request,
 * so a back test fails rather than running on part of the data.
 */
const nextPage = (next: string, current: string): string => {
  const base = baseUrl();
  const resolved = URL.canParse(next, current) ? new URL(next, current) : null;
  if (!resolved || (resolved.protocol !== "http:" && resolved.protocol !== "https:")) {
    const scheme = resolved ? resolved.protocol : "not a URL";
    throw new Error(`Massive's next_url isn't an http(s) URL (${scheme}); not following it.`);
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  let path = resolved.pathname;
  if (prefix && resolved.origin === base.origin && (path === prefix || path.startsWith(`${prefix}/`))) {
    path = path.slice(prefix.length) || "/";
  }
  const url = new URL(base.href);
  url.pathname = `${prefix}${path}`;
  url.search = withoutKey(resolved.search);
  // the parsed path has no dot segments left, so it can't climb out of the prefix; checked anyway
  if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/`)) {
    throw new Error("Massive's next_url doesn't stay under MASSIVE_API_URL; not following it.");
  }
  return url.href;
};

/** One ticker from the snapshot endpoint (only the fields the app reads). */
export interface IMassiveSnapshot {
  ticker: string;
  day?: { c?: number; v?: number };
  min?: { c?: number; av?: number };
  lastTrade?: { p?: number };
}

const get = async <T>(url: string, params: object = {}): Promise<T> => {
  const key = apiKey();
  if (!key) {
    throw new Error("MASSIVE_API_KEY is not set in .env (the Massive data provider needs it).");
  }
  rememberSecrets(key);
  try {
    // axios encodes the params and adds them to the query already in `url`
    const res = await axios.get(url, { params: { ...params, [KEY_PARAM]: key }, timeout: READ_TIMEOUT_MS });
    return res.data;
  } catch (err) {
    // an AxiosError holds the key in its config, URL and headers; it must not reach a log
    throw fromAxios("Massive", err, [key]);
  }
};

/** Bars per page: the most Massive returns for one aggregates request. */
const PAGE_SIZE = 50000;
/**
 * The most pages one aggregates request may take. The longest a back test can ask for is
 * 1-minute bars over all of Massive's history: about 960 bars a day with pre-market and
 * after-hours trading, times 252 trading days, is about 242,000 a year, and about 4.8 million
 * over 20 years, which is 97 full pages. Five times that allows for pages shorter than the
 * limit. Anything more is a server that keeps handing out pages.
 */
export const MAX_PAGES = 500;

export class MassiveClient {
  /**
   * Aggregate bars, following `next_url` until every page is read. Throws for a symbol that
   * fails `isSymbol`, a `next_url` that isn't http(s), a page sent twice, more than MAX_PAGES
   * pages, and a failed request (as an UpstreamError, without the key).
   */
  static async getAggregates(
    symbol: string,
    timespan: string,
    multiplier: string,
    timeRange: { start: number | string; end: number | string },
  ): Promise<IPolygonCandleResponse> {
    let url: string | null = pathUrl([
      "v2",
      "aggs",
      "ticker",
      { symbol },
      "range",
      multiplier,
      timespan,
      timeRange.start,
      timeRange.end,
    ]);
    let params: object = { limit: PAGE_SIZE, adjusted: true, sort: "asc" };
    let results: IPolygonCandle[] = [];
    let response: IPolygonCandleResponse = {
      results: [],
      ticker: symbol,
      queryCount: 0,
      resultsCount: 0,
      adjusted: true,
    };
    const seen = new Set<string>();
    while (url) {
      seen.add(url);
      const data: IPolygonCandleResponse & { next_url?: string } = await get(url, params);
      if (data.results) {
        results = results.concat(data.results);
        response = { ...data, ticker: symbol, results };
      }
      // next_url already carries the query, except the key
      url = data.next_url ? nextPage(data.next_url, url) : null;
      params = {};
      if (url && seen.has(url)) {
        const pages = `${seen.size} ${seen.size === 1 ? "page" : "pages"}`;
        throw new Error(`Massive sent a page it had already sent for ${symbol}; stopping after ${pages}.`);
      }
      if (url && seen.size >= MAX_PAGES) {
        throw new Error(`Massive sent more than ${MAX_PAGES} pages for ${symbol}; stopping.`);
      }
    }
    return response;
  }

  /** Snapshots for up to a few hundred tickers per call (sent as one encoded query value). */
  static async getSnapshots(tickers: string[]): Promise<IMassiveSnapshot[]> {
    const data = await get<{ tickers?: IMassiveSnapshot[] }>(
      pathUrl(["v2", "snapshot", "locale", "us", "markets", "stocks", "tickers"]),
      { tickers: tickers.join(",") },
    );
    return data.tickers ?? [];
  }

  /** "open", "closed" or "extended-hours". */
  static async getMarketStatus(): Promise<string> {
    const data = await get<{ market?: string }>(pathUrl(["v1", "marketstatus", "now"]));
    return data.market ?? "closed";
  }
}

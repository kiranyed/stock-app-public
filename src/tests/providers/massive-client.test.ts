import axios from "axios";
import { PeriodType } from "../../shared/constants";
import { MAX_PAGES, MassiveClient } from "../../providers/massive/massive-client";
import { MassiveMarketData } from "../../providers/massive/massive-market-data";
import type { Mock } from "vitest";

// Every request goes to this mock; nothing reaches the network.
vi.mock("axios");

const get = axios.get as Mock;
const KEY = "massive-key";
const saved = { ...process.env };

/** The URL each request would go to, with its params as axios adds them. */
const sentUrls = () =>
  get.mock.calls.map(([url, config]) => {
    const full = new URL(url);
    for (const [name, value] of Object.entries(config?.params ?? {})) full.searchParams.append(name, String(value));
    return full;
  });

const page = (results: { t: number }[], next_url?: string) => ({ data: { ticker: "AAPL", results, next_url } });

beforeEach(() => {
  get.mockReset();
  process.env.MASSIVE_API_KEY = KEY;
  delete process.env.MASSIVE_API_URL;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("MassiveClient.getAggregates: the symbol can't change the path", () => {
  it.each(["../../v3/x", "AAPL/../../v3/reference/tickers", "..", "AAPL?x=", "AAPL#", "AAPL%2F..%2F", "BRK/B", "a\\b"])(
    "refuses %j without sending a request",
    async (symbol) => {
      get.mockResolvedValue(page([{ t: 1 }]));
      await expect(MassiveClient.getAggregates(symbol, "day", "1", { start: 1, end: 2 })).rejects.toThrow(/Not a symbol/);
      expect(get).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["BRK.B", "/v2/aggs/ticker/BRK.B/range/1/day/1/2"],
    ["I:SPX", "/v2/aggs/ticker/I:SPX/range/1/day/1/2"],
    ["$SPX", "/v2/aggs/ticker/$SPX/range/1/day/1/2"],
  ])("puts %s in the path as it is", async (symbol, path) => {
    get.mockResolvedValue(page([{ t: 1 }]));
    await MassiveClient.getAggregates(symbol, "day", "1", { start: 1, end: 2 });
    const [url] = sentUrls();
    expect(url.origin).toBe("https://api.massive.com");
    expect(url.pathname).toBe(path);
  });

  it("keeps a path prefix in MASSIVE_API_URL, with or without a trailing slash", async () => {
    get.mockResolvedValue(page([]));
    for (const base of ["http://localhost:8080/massive", "http://localhost:8080/massive/"]) {
      process.env.MASSIVE_API_URL = base;
      await MassiveClient.getAggregates("AAPL", "minute", "5", { start: 1, end: 2 });
    }
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      "http://localhost:8080/massive/v2/aggs/ticker/AAPL/range/5/minute/1/2",
      "http://localhost:8080/massive/v2/aggs/ticker/AAPL/range/5/minute/1/2",
    ]);
  });
});

describe("MassiveClient.getAggregates: next_url", () => {
  const AGGS = "/v2/aggs/ticker/AAPL/range/1/day/1/2";

  /** The URL of the second request (the first next page), as given to axios, and its params. */
  const followed = async (next: string) => {
    get.mockResolvedValueOnce(page([{ t: 1 }], next)).mockResolvedValueOnce(page([{ t: 2 }]));
    const response = await MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 });
    expect(response.results).toEqual([{ t: 1 }, { t: 2 }]);
    expect(get).toHaveBeenCalledTimes(2);
    return { url: get.mock.calls[1][0] as string, params: get.mock.calls[1][1].params };
  };

  it("pages through every next_url, with the key exactly once on each request", async () => {
    get
      .mockResolvedValueOnce(page([{ t: 1 }], `https://api.massive.com${AGGS}?cursor=abc`))
      .mockResolvedValueOnce(page([{ t: 2 }], `https://api.massive.com${AGGS}?cursor=def&apiKey=${KEY}`))
      .mockResolvedValueOnce(page([{ t: 3 }], `${AGGS}?cursor=ghi`))
      .mockResolvedValueOnce(page([{ t: 4 }]));

    const response = await MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 });

    expect(response.results).toEqual([{ t: 1 }, { t: 2 }, { t: 3 }, { t: 4 }]);
    const urls = sentUrls();
    expect(urls.map((u) => u.searchParams.get("cursor"))).toEqual([null, "abc", "def", "ghi"]);
    for (const url of urls) {
      expect(`${url.origin}${url.pathname}`).toBe(`https://api.massive.com${AGGS}`);
      expect(url.searchParams.getAll("apiKey")).toEqual([KEY]);
    }
  });

  it.each([
    ["another host", "https://evil.example"],
    ["a look-alike host", "https://api.massive.com.evil.example"],
    ["a protocol-relative URL", "//evil.example"],
    ["plain http", "http://api.massive.com"],
    ["another port", "https://api.massive.com:8443"],
    ["the real host as user info", "https://api.massive.com@evil.example"],
    ["Massive's old host", "https://api.polygon.io"],
  ])("sends a next_url on %s to the configured base instead, key and all", async (_, origin) => {
    const { url, params } = await followed(`${origin}${AGGS}?cursor=x`);
    expect(url).toBe(`https://api.massive.com${AGGS}?cursor=x`);
    expect(params).toEqual({ apiKey: KEY });
    for (const [sent] of get.mock.calls) expect(new URL(sent).origin).toBe("https://api.massive.com");
  });

  describe("keeps MASSIVE_API_URL's path prefix", () => {
    const PROXY = "http://127.0.0.1:9999";
    const expected = `${PROXY}/massive${AGGS}?cursor=a`;

    it.each([
      ["an absolute next_url on Massive's host", `https://api.massive.com${AGGS}?cursor=a`, expected],
      ["a root-relative next_url", `${AGGS}?cursor=a`, expected],
      ["an absolute next_url on the proxy, with the prefix", `${PROXY}/massive${AGGS}?cursor=a`, expected],
      ["an absolute next_url on the proxy, without it", `${PROXY}${AGGS}?cursor=a`, expected],
      ["a query-only next_url", "?cursor=a", expected],
      ["a path-relative next_url", "2?cursor=a", expected],
      ["dot segments", "/massive/../v2/x/../../v2/aggs?cursor=a", `${PROXY}/massive/v2/aggs?cursor=a`],
      ["encoded dot segments", "/%2e%2e/%2E%2E/etc/passwd?cursor=a", `${PROXY}/massive/etc/passwd?cursor=a`],
      // the prefix is only stripped on the base's own origin: elsewhere it's part of Massive's path
      [
        "a next_url on another host whose path starts with the prefix",
        `https://api.massive.com/massive${AGGS}?cursor=a`,
        `${PROXY}/massive/massive${AGGS}?cursor=a`,
      ],
    ])("for %s", async (_, next, want) => {
      for (const base of [`${PROXY}/massive`, `${PROXY}/massive/`]) {
        get.mockReset();
        process.env.MASSIVE_API_URL = base;
        const { url, params } = await followed(next);
        expect(get.mock.calls[0][0]).toBe(`${PROXY}/massive${AGGS}`);
        expect(url).toBe(want);
        expect(params).toEqual({ apiKey: KEY });
      }
    });
  });

  it("drops apiKey in any casing or encoding, keeps the rest of the query exactly, and adds the key once", async () => {
    const { url, params } = await followed(
      `https://api.massive.com${AGGS}?cursor=YWJj%3D%3D&APIKEY=a&apikey=b&ApiKey=c&api%4Bey=d&x=a+b&apiKeyX=keep`,
    );
    expect(url).toBe(`https://api.massive.com${AGGS}?cursor=YWJj%3D%3D&x=a+b&apiKeyX=keep`);
    expect(params).toEqual({ apiKey: KEY });
    const names = [...sentUrls()[1].searchParams.keys()].filter((name) => name.toLowerCase() === "apikey");
    expect(names).toEqual(["apiKey"]);
  });

  it("keeps ~, commas and %2C in the other parameters exactly as Massive sent them", async () => {
    // re-serializing through URLSearchParams would send %7E and %2C for the first two
    const query = "cursor=a~b.c_d-e&tickers=AAPL,MSFT&x=%2C&y=%7E";
    const { url } = await followed(`https://api.massive.com${AGGS}?${query}&apiKey=old`);
    expect(url).toBe(`https://api.massive.com${AGGS}?${query}`);
  });

  describe("page limits", () => {
    /**
     * A server that keeps sending `next(n)` as next_url. It gives up after 2,000 pages, so code
     * without the limits finishes (and fails these tests) instead of looping forever.
     */
    const endless = (next: (n: number) => string) => {
      let n = 0;
      get.mockImplementation(async () => page([{ t: n }], ++n < 2000 ? next(n) : undefined));
    };

    it("stops with an error when Massive sends a page it already sent", async () => {
      endless(() => `https://api.massive.com${AGGS}?cursor=same`);
      await expect(MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 })).rejects.toThrow(
        "Massive sent a page it had already sent for AAPL; stopping after 2 pages.",
      );
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("stops when a next_url leads back to the first page", async () => {
      endless(() => AGGS);
      await expect(MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 })).rejects.toThrow(
        "Massive sent a page it had already sent for AAPL; stopping after 1 page.",
      );
      expect(get).toHaveBeenCalledTimes(1);
    });

    it(`reads up to ${MAX_PAGES} pages, and stops with an error past that`, async () => {
      endless((n) => `${AGGS}?cursor=${n}`);
      await expect(MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 })).rejects.toThrow(
        `Massive sent more than ${MAX_PAGES} pages for AAPL; stopping.`,
      );
      expect(get).toHaveBeenCalledTimes(MAX_PAGES);

      get.mockReset();
      let n = 0;
      get.mockImplementation(async () => page([{ t: n }], ++n < MAX_PAGES ? `${AGGS}?cursor=${n}` : undefined));
      const response = await MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 });
      expect(get).toHaveBeenCalledTimes(MAX_PAGES);
      expect(response.results).toHaveLength(MAX_PAGES);
    });
  });

  it.each([
    ["javascript:alert(1)", "javascript:"],
    ["blob:https://api.massive.com/x", "blob:"],
    ["data:text/plain,x", "data:"],
    ["file:///etc/passwd", "file:"],
    ["ftp://api.massive.com/x", "ftp:"],
    ["mailto:someone@example.com", "mailto:"],
  ])("refuses %s without another request", async (next, scheme) => {
    get.mockResolvedValueOnce(page([{ t: 1 }], next)).mockResolvedValue(page([{ t: 2 }]));
    await expect(MassiveClient.getAggregates("AAPL", "day", "1", { start: 1, end: 2 })).rejects.toThrow(
      `Massive's next_url isn't an http(s) URL (${scheme}); not following it.`,
    );
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("MassiveMarketData with a stored symbol that fails the check", () => {
  it("skips it with a warning and still fetches the rest of the group", async () => {
    get.mockResolvedValue(page([]));
    const results = await new MassiveMarketData().getCandles(PeriodType.DAY, ["AAPL", "../../v3/x"], 1, 2);

    expect(results).toEqual([
      { symbol: "AAPL", empty: true, candles: [] },
      { symbol: "../../v3/x", empty: true, candles: [] },
    ]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(sentUrls()[0].pathname).toBe("/v2/aggs/ticker/AAPL/range/1/day/1/2");
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('skipping "../../v3/x"'));
  });
});

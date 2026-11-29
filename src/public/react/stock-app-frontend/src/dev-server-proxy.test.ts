import { createRequire } from "node:module";

// webpack.config.js is CommonJS, and so is the proxy's path matcher: load both with Node's require
const require = createRequire(import.meta.url);
const config = require("../webpack.config.js");
// the matcher webpack-dev-server's proxy (http-proxy-middleware 2) uses for `context`
const { match } = require("http-proxy-middleware/dist/context-matcher") as {
  match: (context: unknown, uri: string) => boolean;
};

interface IProxyEntry {
  context: unknown;
  target: string;
  xfwd?: boolean;
}

const proxies: IProxyEntry[] = config.devServer.proxy;
const proxied = (path: string) => proxies.some((entry) => match(entry.context, path));

describe("webpack dev server", () => {
  it("never proxies /schwab-token, or anything else outside the API", () => {
    for (const path of ["/schwab-token", "/schwab-token?x=1", "/SCHWAB-TOKEN", "/", "/index.html", "/apix", "/username"]) {
      expect(proxied(path), path).toBe(false);
    }
  });

  it("proxies what the frontend calls: api/... and user/... (relative to the page at /)", () => {
    for (const path of ["/api/strategy/all", "/api/schwab/status", "/user/login", "/user/register"]) {
      expect(proxied(path), path).toBe(true);
    }
  });

  it("marks what it proxies with X-Forwarded-* (xfwd)", () => {
    expect(proxies.length).toBeGreaterThan(0);
    for (const entry of proxies) expect(entry.xfwd).toBe(true);
  });

  it("keeps the dev server's Host check (allowedHosts not 'all')", () => {
    expect([config.devServer.allowedHosts].flat()).not.toContain("all");
  });

  describe("listen address", () => {
    const CONFIG = require.resolve("../webpack.config.js");
    const saved = process.env.DEV_SERVER_HOST;
    /** The config as it reads with DEV_SERVER_HOST set to `value` (unset for undefined). */
    const hostWith = (value: string | undefined) => {
      if (value === undefined) delete process.env.DEV_SERVER_HOST;
      else process.env.DEV_SERVER_HOST = value;
      delete require.cache[CONFIG];
      return require(CONFIG).devServer.host;
    };
    afterEach(() => {
      if (saved === undefined) delete process.env.DEV_SERVER_HOST;
      else process.env.DEV_SERVER_HOST = saved;
      delete require.cache[CONFIG];
    });

    it("binds loopback by default: 127.0.0.1, not every interface, and not 'localhost' (one family only)", () => {
      expect(hostWith(undefined)).toBe("127.0.0.1");
      expect(hostWith("")).toBe("127.0.0.1");
    });

    it("DEV_SERVER_HOST opens it to other machines on purpose", () => {
      expect(hostWith("0.0.0.0")).toBe("0.0.0.0");
    });
  });
});

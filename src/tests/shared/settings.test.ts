import { settings } from "../../shared/settings";

const NAMES = [
  "DEPLOYMENT",
  "BACKTEST_WORKERS",
  "BACKTEST_MAX_PER_USER",
  "BACKTEST_TIMEOUT_MS",
  "BACKTEST_MAX_WAITING",
  "BACKTEST_MAX_WAIT_MS",
  "ALERT_DIGEST_MS",
  "SCHWAB_TOKEN_ROUTE",
  "CORS_ORIGINS",
  "SIGN_UP",
  "LISTEN_HOST",
  "PORT",
  "SCHWAB_TOKEN_PORT",
  "MCP_HTTP",
  "MCP_PORT",
  "LOG_FORMAT",
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const name of NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("settings", () => {
  it("defaults to self-hosted: no per-user limit, 1 to 4 workers, a 10-minute timeout, 20 waiting for 5 minutes", () => {
    const s = settings();
    expect(s).toMatchObject({
      deployment: "self-hosted",
      backTestsPerUser: 0,
      backTestTimeoutMs: 600000,
      backTestMaxWaiting: 20,
      backTestMaxWaitMs: 300000,
      alertDigestMs: 300000,
    });
    expect(s.backTestWorkers).toBeGreaterThanOrEqual(1);
    expect(s.backTestWorkers).toBeLessThanOrEqual(4);
  });

  it("the hosted profile limits back tests per user", () => {
    process.env.DEPLOYMENT = "hosted";
    expect(settings()).toMatchObject({
      deployment: "hosted",
      backTestsPerUser: 2,
      backTestTimeoutMs: 300000,
      backTestMaxWaiting: 50,
      backTestMaxWaitMs: 60000,
      alertDigestMs: 900000,
    });
  });

  it("each setting can be overridden on its own", () => {
    process.env.DEPLOYMENT = "hosted";
    process.env.BACKTEST_MAX_PER_USER = "0";
    process.env.BACKTEST_WORKERS = "0";
    process.env.BACKTEST_MAX_WAITING = "0";
    process.env.BACKTEST_MAX_WAIT_MS = "1000";
    process.env.ALERT_DIGEST_MS = "0";
    expect(settings()).toMatchObject({
      deployment: "hosted",
      backTestsPerUser: 0,
      backTestWorkers: 0,
      backTestMaxWaiting: 0,
      backTestMaxWaitMs: 1000,
      alertDigestMs: 0,
    });
  });

  it.each([
    ["BACKTEST_WORKERS", "-1"],
    ["BACKTEST_WORKERS", "two"],
    ["BACKTEST_MAX_PER_USER", "1.5"],
    ["BACKTEST_MAX_WAITING", "-3"],
    ["BACKTEST_MAX_WAIT_MS", "soon"],
  ])("rejects %s=%s", (name, value) => {
    process.env[name] = value;
    expect(() => settings()).toThrow(`${name} must be a whole number, 0 or more; got "${value}"`);
  });

  it.each(["cloud", "constructor", "toString", "__proto__"])("rejects the deployment %s", (value) => {
    process.env.DEPLOYMENT = value;
    expect(() => settings()).toThrow(`DEPLOYMENT must be "self-hosted" or "hosted"; got "${value}"`);
  });

  it("turns the local token route on for self-hosted and off for hosted, overridable either way", () => {
    expect(settings().schwabTokenRoute).toBe(true);
    process.env.SCHWAB_TOKEN_ROUTE = "false";
    expect(settings().schwabTokenRoute).toBe(false);
    process.env.DEPLOYMENT = "hosted";
    delete process.env.SCHWAB_TOKEN_ROUTE;
    expect(settings().schwabTokenRoute).toBe(false);
    process.env.SCHWAB_TOKEN_ROUTE = " TRUE ";
    expect(settings().schwabTokenRoute).toBe(true);
    process.env.SCHWAB_TOKEN_ROUTE = "yes";
    expect(() => settings()).toThrow('SCHWAB_TOKEN_ROUTE must be true or false; got "yes"');
  });

  it("uses a separate token port and rejects configuring it to the main app port", () => {
    expect(settings().schwabTokenPort).toBe(3002);
    process.env.SCHWAB_TOKEN_PORT = "4002";
    expect(settings().schwabTokenPort).toBe(4002);
    process.env.PORT = "4002";
    expect(() => settings()).toThrow("SCHWAB_TOKEN_PORT must differ from PORT when SCHWAB_TOKEN_ROUTE is enabled");
  });

  it("turns the MCP endpoint on for self-hosted and off for hosted, overridable either way", () => {
    expect(settings()).toMatchObject({ mcpHttp: true, mcpPort: 3003 });
    process.env.MCP_HTTP = "false";
    expect(settings().mcpHttp).toBe(false);
    process.env.DEPLOYMENT = "hosted";
    delete process.env.MCP_HTTP;
    expect(settings().mcpHttp).toBe(false);
    process.env.MCP_HTTP = "true";
    expect(settings().mcpHttp).toBe(true);
    process.env.MCP_HTTP = "on";
    expect(() => settings()).toThrow('MCP_HTTP must be true or false; got "on"');
  });

  it("gives the MCP endpoint its own port, checked only while it's on", () => {
    process.env.MCP_PORT = "4003";
    expect(settings().mcpPort).toBe(4003);
    process.env.PORT = "4003";
    expect(() => settings()).toThrow("MCP_PORT must differ from PORT when MCP_HTTP is enabled");
    process.env.PORT = "3001";
    process.env.SCHWAB_TOKEN_PORT = "4003";
    expect(() => settings()).toThrow("MCP_PORT must differ from SCHWAB_TOKEN_PORT when MCP_HTTP is enabled");
    process.env.SCHWAB_TOKEN_ROUTE = "false";
    expect(settings().mcpPort).toBe(4003);
    process.env.SCHWAB_TOKEN_ROUTE = "true";
    process.env.MCP_HTTP = "false";
    expect(settings().mcpPort).toBe(4003);
    process.env.MCP_PORT = "0";
    process.env.MCP_HTTP = "true";
    process.env.PORT = "0";
    process.env.SCHWAB_TOKEN_PORT = "0";
    expect(settings().mcpPort).toBe(0);
    process.env.MCP_PORT = "65536";
    expect(() => settings()).toThrow("MCP_PORT must be at most 65535");
  });

  it("logs text self-hosted and JSON hosted, overridable either way", () => {
    expect(settings().logFormat).toBe("text");
    process.env.LOG_FORMAT = " JSON ";
    expect(settings().logFormat).toBe("json");
    process.env.DEPLOYMENT = "hosted";
    delete process.env.LOG_FORMAT;
    expect(settings().logFormat).toBe("json");
    process.env.LOG_FORMAT = "text";
    expect(settings().logFormat).toBe("text");
    process.env.LOG_FORMAT = "pretty";
    expect(() => settings()).toThrow('LOG_FORMAT must be text or json; got "pretty"');
  });

  it("allows no CORS origins by default, in either profile", () => {
    expect(settings().corsOrigins).toEqual([]);
    process.env.DEPLOYMENT = "hosted";
    expect(settings().corsOrigins).toEqual([]);
  });

  it("reads CORS_ORIGINS as a comma-separated list of origins", () => {
    process.env.CORS_ORIGINS = " http://localhost:3000, https://stocks.example ,";
    expect(settings().corsOrigins).toEqual(["http://localhost:3000", "https://stocks.example"]);
  });

  it("writes each CORS origin the way a browser sends it in Origin, which is what it's compared with", () => {
    process.env.CORS_ORIGINS = "HTTPS://Stocks.Example:443,http://LOCALHOST:80,http://localhost:3000,https://bücher.example";
    expect(settings().corsOrigins).toEqual([
      "https://stocks.example",
      "http://localhost",
      "http://localhost:3000",
      "https://xn--bcher-kva.example",
    ]);
  });

  it.each([
    "*",
    "stocks.example",
    "https://stocks.example/",
    "https://stocks.example/app",
    "https://stocks.example?x=1",
    "https://stocks.example#top",
    "https://user@stocks.example",
    "file:///tmp",
    "http://localhost:3000,null",
  ])(
    "rejects CORS_ORIGINS=%s",
    (value) => {
      process.env.CORS_ORIGINS = value;
      expect(() => settings()).toThrow(/CORS_ORIGINS must list origins like https:\/\/stocks\.example/);
    },
  );

  describe("SIGN_UP", () => {
    it("is first-user for self-hosted and closed for hosted (no email verification yet)", () => {
      expect(settings().signUp).toBe("first-user");
      process.env.DEPLOYMENT = "hosted";
      expect(settings().signUp).toBe("closed");
    });

    it.each(["first-user", "open", "closed", " OPEN "])("can be set to %s in either profile", (value) => {
      process.env.SIGN_UP = value;
      expect(settings().signUp).toBe(value.trim().toLowerCase());
      process.env.DEPLOYMENT = "hosted";
      expect(settings().signUp).toBe(value.trim().toLowerCase());
    });

    it.each(["yes", "first", "true"])("rejects SIGN_UP=%s", (value) => {
      process.env.SIGN_UP = value;
      expect(() => settings()).toThrow(`SIGN_UP must be first-user, open or closed; got "${value}"`);
    });
  });

  describe("LISTEN_HOST and PORT", () => {
    const loopback = [
      { host: "127.0.0.1", optional: true },
      { host: "::1", optional: true },
    ];

    it("self-hosted listens on loopback, both IPv4 and IPv6, port 3001", () => {
      expect(settings()).toMatchObject({ listen: loopback, port: 3001 });
    });

    it("hosted listens on every IPv4 interface", () => {
      process.env.DEPLOYMENT = "hosted";
      expect(settings()).toMatchObject({ listen: [{ host: "0.0.0.0", optional: false }], port: 3001 });
    });

    it("can be overridden: an address, several, or localhost", () => {
      process.env.LISTEN_HOST = "0.0.0.0";
      expect(settings().listen).toEqual([{ host: "0.0.0.0", optional: false }]);
      process.env.LISTEN_HOST = " 192.168.1.20, ::1 ";
      expect(settings().listen).toEqual([
        { host: "192.168.1.20", optional: false },
        { host: "::1", optional: false },
      ]);
      process.env.DEPLOYMENT = "hosted";
      process.env.LISTEN_HOST = "LOCALHOST";
      expect(settings().listen).toEqual(loopback);
      // named on its own as well, ::1 is required, and listed once
      process.env.LISTEN_HOST = "localhost,::1";
      expect(settings().listen).toEqual([loopback[0], { host: "::1", optional: false }]);
    });

    it.each(["stocks.example", "127.0.0.1:3001", "[::1]", " , "])("rejects LISTEN_HOST=%s", (value) => {
      process.env.LISTEN_HOST = value;
      expect(() => settings()).toThrow(/LISTEN_HOST must/);
    });

    it("reads PORT, from 0 (any free port) to 65535", () => {
      process.env.PORT = "8080";
      expect(settings().port).toBe(8080);
      process.env.PORT = "0";
      expect(settings().port).toBe(0);
      process.env.PORT = "65536";
      expect(() => settings()).toThrow('PORT must be at most 65535; got "65536"');
      process.env.PORT = "http";
      expect(() => settings()).toThrow(/PORT must be a whole number/);
    });
  });

  it("rejects a timeout longer than Node's longest timer, which would fire at once", () => {
    process.env.BACKTEST_TIMEOUT_MS = "2147483647";
    expect(settings().backTestTimeoutMs).toBe(2147483647);
    process.env.BACKTEST_TIMEOUT_MS = String(30 * 24 * 3600 * 1000);
    expect(() => settings()).toThrow('BACKTEST_TIMEOUT_MS must be at most 2147483647; got "2592000000"');
    delete process.env.BACKTEST_TIMEOUT_MS;
    process.env.BACKTEST_MAX_WAIT_MS = String(30 * 24 * 3600 * 1000);
    expect(() => settings()).toThrow('BACKTEST_MAX_WAIT_MS must be at most 2147483647; got "2592000000"');
  });
});

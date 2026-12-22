import { AddressInfo } from "net";
import { Server } from "http";
import jwt from "jsonwebtoken";
import request from "supertest";
import type { Mock } from "vitest";
import AppServer from "../../startup/app-server";
import { SchwabAuth } from "../../providers/schwab/schwab-auth";
import { SettingsService } from "../../services/settings-service";
import { settings } from "../../shared/settings";

vi.mock("../../shared/services/db-api");
vi.mock("../../notify/alert-outbox");
vi.mock("../../services/settings-service");
vi.mock("../../providers/schwab/schwab-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../providers/schwab/schwab-auth")>();
  return { ...actual, SchwabAuth: { getAccessToken: vi.fn(), status: vi.fn() } };
});

/**
 * The real AppServer on an ephemeral loopback port, so every request arrives from 127.0.0.1 the
 * way a browser or a reverse proxy on this machine would. What tells them apart is the headers.
 */
const ENV = ["CORS_ORIGINS", "SCHWAB_TOKEN_ROUTE", "SCHWAB_TOKEN_SECRET", "SCHWAB_TOKEN_PORT", "DEPLOYMENT", "JWT_SECRET", "LISTEN_HOST", "MCP_HTTP", "MCP_HTTP_SECRET", "MCP_PORT"];
const saved: Record<string, string | undefined> = {};
let server: Server;
let port: number;
let appServer: AppServer;

const start = async () => {
  appServer = new AppServer();
  server = appServer.getLocalTokenExpressInstance().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
};

const startMain = async () => {
  appServer = new AppServer();
  server = appServer.getExpressInstance().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
};

beforeEach(() => {
  for (const name of ENV) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.JWT_SECRET = "test-jwt-secret";
  vi.clearAllMocks();
  (SchwabAuth.getAccessToken as Mock).mockResolvedValue("live-access-token");
  (SchwabAuth.status as Mock).mockResolvedValue({ accessExpiresAt: 1234 });
  (SettingsService.get as Mock).mockReturnValue({ deployment: "self-hosted" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  server?.close();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  vi.restoreAllMocks();
});

/** GET /schwab-token the way a local tool sends it (axios, curl): no Origin, Host localhost:<port>. */
const getToken = (headers: Record<string, string> = {}) => {
  let req = request(server).get("/schwab-token").set("Host", `localhost:${port}`);
  for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
  return req;
};

const expectNoToken = (res: request.Response) => {
  expect(res.text).not.toContain("live-access-token");
  expect(res.headers["access-control-allow-origin"]).toBeUndefined();
};

describe("GET /schwab-token", () => {
  it("hands the token to a local tool: no Origin, Host localhost:<port>", async () => {
    await start();
    const res = await getToken();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token: "live-access-token", accessToken: "live-access-token", refreshTime: 1234 });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it.each([`127.0.0.1:PORT`, "127.0.0.1", "localhost", "[::1]:PORT", "LOCALHOST:PORT"])(
    "accepts Host %s",
    async (host) => {
      await start();
      const res = await getToken({ Host: host.replace("PORT", String(port)) });
      expect(res.status).toBe(200);
    },
  );

  it("accepts Node's own fetch, which sends Sec-Fetch-Mode but no Sec-Fetch-Site", async () => {
    await start();
    const res = await getToken({ "Sec-Fetch-Mode": "cors", "User-Agent": "node" });
    expect(res.status).toBe(200);
  });

  it("gives a cross-origin page in a browser no token and no CORS header", async () => {
    await start();
    const res = await getToken({
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "cors",
    });
    expect(res.status).toBe(403);
    expectNoToken(res);
    expect(SchwabAuth.getAccessToken).not.toHaveBeenCalled();
  });

  it("refuses an Origin header on its own (older browsers send no Sec-Fetch headers)", async () => {
    await start();
    const res = await getToken({ Origin: "http://localhost:3000" });
    expect(res.status).toBe(403);
    expectNoToken(res);
  });

  it("refuses a DNS-rebinding page: its same-origin GET over plain http has no Origin or Sec-Fetch headers, only its Host", async () => {
    // http://rebind.example:<port> isn't a potentially trustworthy URL, so the browser sends no
    // Sec-Fetch-*; the fetch is same-origin, so no Origin. The Host check is what stops it.
    await start();
    const res = await getToken({ Host: `rebind.example:${port}` });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Forbidden" });
    expectNoToken(res);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Host is not this machine"));
  });

  it("refuses a browser page on localhost itself, which does send Sec-Fetch-Site (a trustworthy URL)", async () => {
    await start();
    const res = await getToken({ "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors" });
    expect(res.status).toBe(403);
    expectNoToken(res);
  });

  it("answers a tool on either loopback family when started the default way (LISTEN_HOST=localhost)", async () => {
    process.env.MCP_HTTP = "false"; // its own listener is tested in mcp-http.test.ts
    const servers = await new AppServer().start(0, settings().listen, 0);
    try {
      for (const server of servers) {
        const { address, family, port: p } = server.address() as AddressInfo;
        const host = family === "IPv6" ? `[${address}]` : address;
        const res = await fetch(`http://${host}:${p}/schwab-token`);
        if (p === (servers[0].address() as AddressInfo).port) {
          expect(res.status, host).toBe(404);
        } else {
          expect(res.status, host).toBe(200);
          expect((await res.json()).accessToken).toBe("live-access-token");
        }
      }
    } finally {
      await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
    }
  });

  it("keeps the token endpoint off the main app listener even when it is enabled", async () => {
    await startMain();
    const res = await request(server).get("/schwab-token").set("Host", `localhost:${port}`);
    expect(res.status).toBe(404);
    expectNoToken(res);
    expect(SchwabAuth.getAccessToken).not.toHaveBeenCalled();
  });

  it("does not answer a CORS preflight with CORS headers", async () => {
    await start();
    const res = await request(server)
      .options("/schwab-token")
      .set("Host", `localhost:${port}`)
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "GET");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it.each(["evil.example", `evil.example:PORT`, `127.0.0.1.evil.example:PORT`, "localhost:1", "127.0.0.2:PORT", "0.0.0.0:PORT"])(
    "refuses Host %s (DNS rebinding, or a name that only resolves here)",
    async (host) => {
      await start();
      const res = await getToken({ Host: host.replace("PORT", String(port)) });
      expect(res.status).toBe(403);
      expectNoToken(res);
    },
  );

  it.each([
    ["X-Forwarded-For", "203.0.113.7"],
    ["X-Forwarded-Host", "stocks.example"],
    ["X-Forwarded-Proto", "https"],
    ["Forwarded", "for=203.0.113.7"],
    ["X-Real-IP", "203.0.113.7"],
    ["Via", "1.1 proxy"],
  ])("refuses a request that came through a proxy (%s)", async (name, value) => {
    await start();
    const res = await getToken({ [name]: value });
    expect(res.status).toBe(403);
    expectNoToken(res);
  });

  it("gives every refusal the same short answer, without saying which check failed", async () => {
    await start();
    const answers = await Promise.all([
      getToken({ Origin: "https://evil.example" }),
      getToken({ Host: "evil.example" }),
      getToken({ "X-Forwarded-For": "203.0.113.7" }),
    ]);
    for (const res of answers) expect(res.body).toEqual({ error: "Forbidden" });
  });

  it("is off when SCHWAB_TOKEN_ROUTE=false, and by default in the hosted profile", async () => {
    process.env.SCHWAB_TOKEN_ROUTE = "false";
    await start();
    expect((await getToken()).status).toBe(404);

    delete process.env.SCHWAB_TOKEN_ROUTE;
    process.env.DEPLOYMENT = "hosted";
    expect((await getToken()).status).toBe(404);

    process.env.SCHWAB_TOKEN_ROUTE = "true";
    expect((await getToken()).status).toBe(200);
    expect(SchwabAuth.getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("with SCHWAB_TOKEN_SECRET set, needs it as a bearer token", async () => {
    process.env.SCHWAB_TOKEN_SECRET = "s3cret-for-local-tools";
    await start();
    const none = await getToken();
    expect(none.status).toBe(401);
    expectNoToken(none);
    const wrong = await getToken({ Authorization: "Bearer s3cret-for-local-tool" });
    expect(wrong.status).toBe(401);
    expectNoToken(wrong);
    const right = await getToken({ Authorization: "Bearer s3cret-for-local-tools" });
    expect(right.status).toBe(200);
    expect(right.body.accessToken).toBe("live-access-token");
    // the scheme is case-insensitive, and spaces around the credentials don't matter (RFC 7235)
    for (const header of ["bearer s3cret-for-local-tools", "BEARER   s3cret-for-local-tools", "  Bearer s3cret-for-local-tools  "]) {
      expect((await getToken({ Authorization: header })).status, header).toBe(200);
    }
    for (const header of ["Basic s3cret-for-local-tools", "Bearers3cret-for-local-tools", "Bearer", "s3cret-for-local-tools"]) {
      expect((await getToken({ Authorization: header })).status, header).toBe(401);
    }
    // the secret doesn't make a browser or a proxied request acceptable
    const proxied = await getToken({ Authorization: "Bearer s3cret-for-local-tools", "X-Forwarded-For": "203.0.113.7" });
    expect(proxied.status).toBe(403);
  });
});

describe("CORS on the REST API", () => {
  const auth = () => jwt.sign({ sub: 1 }, "test-jwt-secret");

  it("sends no CORS headers by default: the frontend is same-origin, through Express or the dev server's proxy", async () => {
    await startMain();
    const res = await request(server)
      .get("/api/settings")
      .set("x-access-token", auth())
      .set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await request(server)
      .options("/api/settings")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "x-access-token");
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows only the origins in CORS_ORIGINS", async () => {
    process.env.CORS_ORIGINS = "http://localhost:3000, https://stocks.example";
    await startMain();
    const allowed = await request(server)
      .get("/api/settings")
      .set("x-access-token", auth())
      .set("Origin", "https://stocks.example");
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://stocks.example");
    expect(allowed.headers["vary"]).toMatch(/Origin/);

    const preflight = await request(server)
      .options("/api/settings")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "x-access-token, content-type");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(preflight.headers["access-control-allow-headers"]).toMatch(/x-access-token/);

    const disallowed = await request(server)
      .get("/api/settings")
      .set("x-access-token", auth())
      .set("Origin", "https://evil.example");
    expect(disallowed.headers["access-control-allow-origin"]).toBeUndefined();

    const login = await request(server)
      .options("/user/login")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "POST");
    expect(login.headers["access-control-allow-origin"]).toBeUndefined();
    const loginAllowed = await request(server)
      .options("/user/login")
      .set("Origin", "https://stocks.example")
      .set("Access-Control-Request-Method", "POST");
    expect(loginAllowed.headers["access-control-allow-origin"]).toBe("https://stocks.example");
  });

  it("still needs the login token, whatever the origin", async () => {
    process.env.CORS_ORIGINS = "https://stocks.example";
    await startMain();
    const res = await request(server).get("/api/settings").set("Origin", "https://stocks.example");
    expect(res.status).toBe(401);
  });
});

describe("unknown API paths", () => {
  const token = () => jwt.sign({ sub: 1 }, "test-jwt-secret");
  let nodeEnv: string | undefined;
  beforeEach(() => {
    nodeEnv = process.env.NODE_ENV;
    // production is where the frontend's catch-all would otherwise answer them with index.html
    process.env.NODE_ENV = "production";
  });
  afterEach(() => {
    process.env.NODE_ENV = nodeEnv;
  });

  it.each(["get", "post", "patch"] as const)("answers %s with a JSON 404 when logged in", async (method) => {
    await startMain();
    const res = await request(server)[method]("/api/nope").set("x-access-token", token());
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body).toEqual({ statusCode: 404, message: `No route for ${method.toUpperCase()} /api/nope` });
  });

  it("still asks for the login first", async () => {
    await startMain();
    expect((await request(server).get("/api/nope")).status).toBe(401);
  });

  it("answers an unknown /user path with a JSON 404", async () => {
    await startMain();
    const res = await request(server).get("/user/nope");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toContain("application/json");
  });
});

import { AddressInfo } from "net";
import { Server } from "http";
import request from "supertest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import Error400 from "../../errors/error-400";
import AppServer from "../../startup/app-server";
import { RunService } from "../../services/run-service";
import { UserService } from "../../services/user-service";
import type { Mocked } from "vitest";

vi.mock("../../shared/services/db-api");
vi.mock("../../notify/alert-outbox");
vi.mock("../../services/settings-service");
vi.mock("../../services/user-service", () => ({ UserService: { resolveLocalUser: vi.fn() } }));
vi.mock("../../services/run-service", () => ({
  RunService: {
    listCurrent: vi.fn(),
    backTestResults: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    end: vi.fn(),
    getVars: vi.fn(),
  },
}));

const users = UserService as Mocked<typeof UserService>;
const runs = RunService as Mocked<typeof RunService>;

const USER = 7;
const ENV = ["MCP_HTTP_SECRET", "MCP_USER_ID", "MCP_USERNAME", "MCP_HTTP", "MCP_PORT", "SCHWAB_TOKEN_ROUTE", "DEPLOYMENT"];
const saved: Record<string, string | undefined> = {};
let appServer: AppServer;
let server: Server;
let port: number;

/** The MCP listener of a real AppServer, on an ephemeral loopback port, as AppServer.start binds it. */
const start = async () => {
  appServer = new AppServer();
  server = appServer.getMcpExpressInstance().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
};

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
};

/** A POST the way an MCP client sends it: JSON in, JSON or an event stream accepted. */
const post = (body: unknown = INITIALIZE, headers: Record<string, string> = {}) => {
  let req = request(server)
    .post("/mcp")
    .set("Host", `localhost:${port}`)
    .set("Accept", "application/json, text/event-stream")
    .set("Content-Type", "application/json");
  for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
  return req.send(typeof body === "string" ? body : JSON.stringify(body));
};

const connectClient = async (headers: Record<string, string> = {}) => {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers } }),
  );
  return client;
};

beforeEach(async () => {
  for (const name of ENV) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  vi.clearAllMocks();
  users.resolveLocalUser.mockResolvedValue({ id: USER, username: "me" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await start();
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  vi.restoreAllMocks();
});

describe("POST /mcp on the MCP listener", () => {
  it("serves a real MCP client the run controls, acting for the install's user", async () => {
    process.env.MCP_USERNAME = "me";
    const client = await connectClient();
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["list_runs", "start_runs", "pause_run", "resume_run", "end_run"]));

      runs.pause.mockResolvedValue(undefined);
      const result = (await client.callTool({ name: "pause_run", arguments: { runId: 12 } })) as {
        content: { text: string }[];
      };
      expect(JSON.parse(result.content[0].text)).toEqual({ runId: 12, status: "paused" });
      expect(runs.pause).toHaveBeenCalledWith(USER, 12);
      expect(users.resolveLocalUser).toHaveBeenCalledWith({ id: undefined, username: "me" });
    } finally {
      await client.close();
    }
  });

  it("answers JSON, with no session", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["mcp-session-id"]).toBeUndefined();
    expect(res.body.result.serverInfo.name).toBe("stock-app");
  });

  it.each(["get", "delete"] as const)("refuses %s: there is no session or stream", async (method) => {
    const res = await request(server)[method]("/mcp").set("Host", `localhost:${port}`);
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe("POST");
    expect(users.resolveLocalUser).not.toHaveBeenCalled();
  });

  it("refuses a browser page, before anything is read", async () => {
    const res = await post(INITIALIZE, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    expect(res.status).toBe(403);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(users.resolveLocalUser).not.toHaveBeenCalled();
  });

  it("refuses a DNS-rebinding Host and a proxied request", async () => {
    expect((await post(INITIALIZE, { Host: `rebind.example:${port}` })).status).toBe(403);
    expect((await post(INITIALIZE, { "X-Forwarded-For": "203.0.113.9" })).status).toBe(403);
    expect(users.resolveLocalUser).not.toHaveBeenCalled();
  });

  it("asks for MCP_HTTP_SECRET when it's set", async () => {
    process.env.MCP_HTTP_SECRET = "s3cret";
    const missing = await post();
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe("Bearer");
    expect((await post(INITIALIZE, { Authorization: "Bearer wrong" })).status).toBe(401);
    expect(users.resolveLocalUser).not.toHaveBeenCalled();

    expect((await post(INITIALIZE, { Authorization: "Bearer s3cret" })).status).toBe(200);
    const client = await connectClient({ Authorization: "Bearer s3cret" });
    await client.close();
  });

  it("says what to fix when the user can't be picked", async () => {
    users.resolveLocalUser.mockRejectedValue(
      new Error400("This install has more than one user: set MCP_USER_ID or MCP_USERNAME to choose one"),
    );
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "This install has more than one user: set MCP_USER_ID or MCP_USERNAME to choose one" },
      id: null,
    });
  });

  it("hides an unexpected error picking the user", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    users.resolveLocalUser.mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:3306"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("ECONNREFUSED");
    expect(error).toHaveBeenCalled();
  });

  it("answers malformed JSON with a 400", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
  });
});

describe("the MCP listener", () => {
  it("isn't on the main app", async () => {
    const main = appServer.getExpressInstance().listen(0, "127.0.0.1");
    await new Promise((resolve) => main.once("listening", resolve));
    try {
      const mainPort = (main.address() as AddressInfo).port;
      const res = await request(main)
        .post("/mcp")
        .set("Host", `localhost:${mainPort}`)
        .set("Content-Type", "application/json")
        .send(JSON.stringify(INITIALIZE));
      expect(res.status).toBe(404);
      expect(users.resolveLocalUser).not.toHaveBeenCalled();
    } finally {
      await new Promise((resolve) => main.close(resolve));
    }
  });

  it("is started on loopback by default, and not when MCP_HTTP is false", async () => {
    process.env.SCHWAB_TOKEN_ROUTE = "false";
    const loopback = [{ host: "127.0.0.1", optional: false }];
    const on = await new AppServer().start(0, loopback, 0, 0);
    // main, then the MCP listener on 127.0.0.1 and, where the machine has it, ::1
    expect(on.length).toBeGreaterThanOrEqual(2);
    expect(on.slice(1).map((s) => (s.address() as AddressInfo).address)).toContain("127.0.0.1");
    await Promise.all(on.map((s) => new Promise((resolve) => s.close(resolve))));

    process.env.MCP_HTTP = "false";
    const off = await new AppServer().start(0, loopback, 0, 0);
    expect(off).toHaveLength(1);
    await Promise.all(off.map((s) => new Promise((resolve) => s.close(resolve))));
  });

  it("refuses to share a port with the main app", async () => {
    process.env.SCHWAB_TOKEN_ROUTE = "false";
    await expect(new AppServer().start(4555, [{ host: "127.0.0.1", optional: false }], 0, 4555)).rejects.toThrow(
      "MCP_PORT must differ from PORT when MCP_HTTP is enabled",
    );
  });
});

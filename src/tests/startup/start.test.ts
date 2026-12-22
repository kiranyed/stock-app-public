import type { Mock } from "vitest";

vi.mock("../../startup/app-server");
vi.mock("../../providers/schwab/schwab-auth");
vi.mock("../../notify/alert-outbox");
vi.mock("../../run/back-test-pool");
vi.mock("../../shared/services/db-api");
vi.mock("dotenv");
vi.mock("../../services/provider-service");

// Automocking app-server loads the real app (every router and service) to read its shape,
// which took over 5 s under Jest too when the whole suite runs at once.
describe("start.ts", { timeout: 20_000 }, () => {
  const ENV = ["PORT", "LISTEN_HOST", "DEPLOYMENT", "SCHWAB_TOKEN_PORT"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    for (const name of ENV) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });
  afterEach(() => {
    for (const name of ENV) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  const LOOPBACK = [
    { host: "127.0.0.1", optional: true },
    { host: "::1", optional: true },
  ];

  // when using import, the module is loaded asynchronously, versus require()
  it("should boot in order and start the server", async () => {
    // vi.mock is in effect, so these imports return the mocks start.ts will get.
    const MockAppServer = (await import("../../startup/app-server"))
      .default as unknown as Mock;
    const { DatabaseAPI: MockDatabaseAPI } = (await import(
      "../../shared/services/db-api"
    )) as unknown as { DatabaseAPI: { createConnection: Mock } };
    const { SchwabAuth: MockSchwabAuth } = (await import(
      "../../providers/schwab/schwab-auth"
    )) as unknown as { SchwabAuth: { initialize: Mock } };
    const mockDotenv = (await import("dotenv")).default as unknown as { config: Mock };

    const mockStart = vi.fn();
    MockAppServer.mockImplementation(function () {
      return { start: mockStart };
    });
    MockDatabaseAPI.createConnection.mockResolvedValue(undefined);
    MockSchwabAuth.initialize.mockResolvedValue(undefined);
    await import("../../startup/start");
    await Promise.resolve();

    expect(mockDotenv.config).toHaveBeenCalled();
    expect(MockDatabaseAPI.createConnection).toHaveBeenCalled();
    expect(MockSchwabAuth.initialize).toHaveBeenCalled();
    // the admin's provider choice is loaded right after the database, before workers start
    const { ProviderService } = await import("../../services/provider-service");
    const { BackTestPool } = await import("../../run/back-test-pool");
    const loadOrder = (ProviderService.load as unknown as Mock).mock.invocationCallOrder[0];
    expect(loadOrder).toBeGreaterThan(MockDatabaseAPI.createConnection.mock.invocationCallOrder[0]);
    expect(loadOrder).toBeLessThan((BackTestPool.start as unknown as Mock).mock.invocationCallOrder[0]);
    expect((await import("../../notify/alert-outbox")).AlertOutbox.start).toHaveBeenCalled();
    expect(MockAppServer).toHaveBeenCalled();
    // self-hosted: port 3001 on loopback only, both families
    expect(mockStart).toHaveBeenCalledWith(3001, LOOPBACK, 3002);
  });

  it("listens where PORT and LISTEN_HOST say, and on every interface by default when hosted", async () => {
    const MockAppServer = (await import("../../startup/app-server")).default as unknown as Mock;
    const { DatabaseAPI: MockDatabaseAPI } = (await import(
      "../../shared/services/db-api"
    )) as unknown as { DatabaseAPI: { createConnection: Mock } };
    const mockStart = vi.fn();
    MockAppServer.mockImplementation(function () {
      return { start: mockStart };
    });
    MockDatabaseAPI.createConnection.mockResolvedValue(undefined);

    process.env.DEPLOYMENT = "hosted";
    process.env.PORT = "8080";
    await import("../../startup/start");
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalled());
    expect(mockStart).toHaveBeenCalledWith(8080, [{ host: "0.0.0.0", optional: false }], 3002);

    vi.resetModules();
    mockStart.mockClear();
    process.env.LISTEN_HOST = "127.0.0.1";
    await import("../../startup/start");
    await vi.waitFor(() => expect(mockStart).toHaveBeenCalled());
    expect(mockStart).toHaveBeenCalledWith(8080, [{ host: "127.0.0.1", optional: false }], 3002);
  });

  it("stops before connecting to the database when LISTEN_HOST is invalid", async () => {
    const { DatabaseAPI: MockDatabaseAPI } = (await import(
      "../../shared/services/db-api"
    )) as unknown as { DatabaseAPI: { createConnection: Mock } };
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.LISTEN_HOST = "stocks.example";
    await import("../../startup/start");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
    expect(errorSpy).toHaveBeenCalledWith("Startup failed", expect.objectContaining({ message: expect.stringMatching(/LISTEN_HOST must/) }));
    expect(MockDatabaseAPI.createConnection).not.toHaveBeenCalled();
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("should not start the server if DB initialization fails", async () => {
    const MockAppServer = (await import("../../startup/app-server"))
      .default as unknown as Mock;
    const { DatabaseAPI: MockDatabaseAPI } = (await import(
      "../../shared/services/db-api"
    )) as unknown as { DatabaseAPI: { createConnection: Mock } };

    const mockStart = vi.fn();
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    MockAppServer.mockImplementation(function () {
      return { start: mockStart };
    });
    MockDatabaseAPI.createConnection.mockRejectedValue(new Error("db down"));

    await import("../../startup/start");
    await Promise.resolve();

    expect(mockStart).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith("Startup failed", expect.any(Error));
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

});

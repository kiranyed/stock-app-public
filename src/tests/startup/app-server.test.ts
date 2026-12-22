import AppServer from "../../startup/app-server";
import express from "express";
import type { Mock } from "vitest";
import { Server } from "http";
import { addressUrl, listenAll } from "../../startup/listen";

vi.mock("express", () => {
  const useMock = vi.fn();
  const listenMock = vi.fn();
  const setMock = vi.fn();
  const getMock = vi.fn();
  const staticMock = vi.fn(); // Mock express.static

  // Mock the Router function to return an object with relevant methods
  const RouterMock = vi.fn().mockReturnValue({
    get: vi.fn(),
    post: vi.fn(),
    use: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
  });

  // Mock the express function to return an object with relevant methods
  const expressMock = vi.fn(() => ({
    use: useMock,
    listen: listenMock,
    set: setMock,
    get: getMock,
    all: vi.fn(),
  }));

  // Attach static properties to the express function
  (expressMock as Mock & { static: Mock }).static = staticMock;
  Object.assign(expressMock, {
    json: vi.fn(() => (req: unknown, res: unknown, next: () => void) => next()),
    urlencoded: vi.fn(() => (req: unknown, res: unknown, next: () => void) => next()),
  });

  (expressMock as Mock & { Router: Mock }).Router = RouterMock;

  return {
    __esModule: true, // Ensure the mock works with ES module imports
    default: expressMock,
    Router: RouterMock,
  };
});

vi.mock("../../routers/run-router");
vi.mock("../../routers/analysis-router");
vi.mock("../../routers/strategy-router");
vi.mock("../../routers/group-router");
vi.mock("../../routers/app-router");
vi.mock("../../routers/user-router");
vi.mock("../../startup/listen");

describe("AppServer", () => {
  let appServer: AppServer;

  beforeEach(() => {
    appServer = new AppServer();
  });

  it("should initialize the server with the correct settings", () => {
    expect(appServer).toBeInstanceOf(AppServer);
    expect(express.json).toHaveBeenCalled();
    expect(express.urlencoded).toHaveBeenCalledWith({ extended: true });
  });

  it("listens on each address it's given, on that port, and says where", async () => {
    const server = {} as Server;
    vi.mocked(listenAll)
      .mockResolvedValueOnce([server, server])
      .mockResolvedValueOnce([server, server])
      .mockResolvedValueOnce([server, server]);
    vi.mocked(addressUrl)
      .mockReturnValueOnce("http://127.0.0.1:3000")
      .mockReturnValueOnce("http://[::1]:3000")
      .mockReturnValueOnce("http://127.0.0.1:3002")
      .mockReturnValueOnce("http://[::1]:3002")
      .mockReturnValueOnce("http://127.0.0.1:3003")
      .mockReturnValueOnce("http://[::1]:3003");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const addresses = [
      { host: "127.0.0.1", optional: true },
      { host: "::1", optional: true },
    ];
    await expect(appServer.start(3000, addresses)).resolves.toEqual([server, server, server, server, server, server]);
    expect(listenAll).toHaveBeenCalledWith(appServer.getExpressInstance(), 3000, addresses);
    expect(listenAll).toHaveBeenCalledWith(
      appServer.getLocalTokenExpressInstance(),
      3002,
      [{ host: "127.0.0.1", optional: true }, { host: "::1", optional: true }],
    );
    expect(listenAll).toHaveBeenCalledWith(
      appServer.getMcpExpressInstance(),
      3003,
      [{ host: "127.0.0.1", optional: true }, { host: "::1", optional: true }],
    );
    expect(log).toHaveBeenCalledWith(
      "Server started on http://127.0.0.1:3000, http://[::1]:3000, http://127.0.0.1:3002, http://[::1]:3002, http://127.0.0.1:3003, http://[::1]:3003",
    );
    log.mockRestore();
  });

  it("should correctly serve front-end in production", () => {
    process.env.NODE_ENV = "production";
    //(express.static as unknown as Mock).mockReturnValue((req: unknown, res: unknown, next: () => void) => next());
    appServer["serveFrontEndProd"](); // Manually trigger the front-end serving method
    expect(express().set).toHaveBeenCalledWith("views", expect.any(String));
    expect(express().use).toHaveBeenCalledWith(expect.any(Function));
    expect(express.static).toHaveBeenCalledWith(expect.any(String));
  });
});

import fs from "fs";
import os from "os";
import path from "path";
import type { Mocked } from "vitest";
import Error400 from "../../errors/error-400";
import Error403 from "../../errors/error-403";
import Error409 from "../../errors/error-409";
import { providerName, resetMarketData } from "../../providers/market-data";
import { ProviderService } from "../../services/provider-service";
import AppSettingRepository from "../../shared/services/repos/app-setting-repository";
import RunRepository from "../../shared/services/repos/run-repository";
import StrategyRepository from "../../shared/services/repos/strategy-repository";
import UserRepository from "../../shared/services/repos/user-repository";

vi.mock("../../shared/services/repos/app-setting-repository");
vi.mock("../../shared/services/repos/run-repository");
vi.mock("../../shared/services/repos/strategy-repository");
vi.mock("../../shared/services/repos/user-repository");

const settingsRepo = AppSettingRepository as Mocked<typeof AppSettingRepository>;
const runs = RunRepository as Mocked<typeof RunRepository>;
const strategies = StrategyRepository as Mocked<typeof StrategyRepository>;
const users = UserRepository as Mocked<typeof UserRepository>;

const ADMIN = 1;
const ENV = ["MARKET_DATA_PROVIDER", "CANDLE_SOURCE", "MASSIVE_API_KEY", "POLYGON_KEY", "RECORDED_CANDLES_DIR"];
const saved: Record<string, string | undefined> = {};
let dir: string;

/** A saved strategy on `period` (minutes), owned by `userId`. */
const entity = (id: number, period: number, userId = ADMIN) =>
  ({ id, name: `S${id}`, description: "", period, screeners: "[]", user_id: userId }) as never;

beforeEach(() => {
  for (const name of ENV) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  vi.clearAllMocks();
  resetMarketData();
  users.isAdmin.mockImplementation(async (id) => id === ADMIN);
  runs.getUnfinishedRuns.mockResolvedValue([]);
  strategies.getEveryStrategy.mockResolvedValue([]);
  strategies.getAllStrategies.mockResolvedValue([]);
  settingsRepo.get.mockResolvedValue(undefined);
  // a recorded provider with daily candles only
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "recorded-"));
  fs.mkdirSync(path.join(dir, "1440"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  resetMarketData();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("ProviderService.switchTo", () => {
  it("lets only the admin switch", async () => {
    process.env.MASSIVE_API_KEY = "m";
    await expect(ProviderService.switchTo(2, "massive")).rejects.toBeInstanceOf(Error403);
    expect(settingsRepo.set).not.toHaveBeenCalled();
    expect(providerName()).toBe("schwab");
  });

  it("refuses an unknown provider, and one whose credentials aren't in .env", async () => {
    await expect(ProviderService.switchTo(ADMIN, "alpaca")).rejects.toThrow("provider must be one of schwab, massive, recorded");
    await expect(ProviderService.switchTo(ADMIN, undefined)).rejects.toBeInstanceOf(Error400);
    await expect(ProviderService.switchTo(ADMIN, "massive")).rejects.toThrow("massive isn't set up");
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });

  it("refuses while any run is active or paused, naming them", async () => {
    process.env.MASSIVE_API_KEY = "m";
    runs.getUnfinishedRuns.mockResolvedValue([{ id: 12 }, { id: 15 }] as never);
    const switching = ProviderService.switchTo(ADMIN, "massive");
    await expect(switching).rejects.toBeInstanceOf(Error409);
    await expect(ProviderService.switchTo(ADMIN, "massive")).rejects.toThrow("End the live runs first (ids 12, 15)");
    expect(settingsRepo.set).not.toHaveBeenCalled();
    expect(providerName()).toBe("schwab");
  });

  it("switches, stores the choice, and lists the strategies the new provider can't run", async () => {
    process.env.RECORDED_CANDLES_DIR = dir;
    strategies.getEveryStrategy.mockResolvedValue([entity(4, 1440), entity(5, 1), entity(6, 5, 2), entity(7, 30, 3)]);
    const result = await ProviderService.switchTo(ADMIN, "Recorded");
    expect(result).toEqual({
      provider: "recorded",
      unsupported: [{ id: 5, name: "S5", missing: ["1-minute"] }],
      othersUnsupported: 2,
    });
    expect(settingsRepo.set).toHaveBeenCalledWith("market_data_provider", "recorded", ADMIN);
    expect(providerName()).toBe("recorded");
  });

  it("takes polygon as Massive's old name", async () => {
    process.env.POLYGON_KEY = "m";
    expect((await ProviderService.switchTo(ADMIN, "polygon")).provider).toBe("massive");
    expect(settingsRepo.set).toHaveBeenCalledWith("market_data_provider", "massive", ADMIN);
  });

  it("does nothing but re-check when the provider is already in use, even with runs", async () => {
    process.env.MARKET_DATA_PROVIDER = "massive";
    process.env.MASSIVE_API_KEY = "m";
    runs.getUnfinishedRuns.mockResolvedValue([{ id: 12 }] as never);
    await expect(ProviderService.switchTo(ADMIN, "massive")).resolves.toMatchObject({ provider: "massive", unsupported: [] });
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });
});

describe("ProviderService.load", () => {
  it("uses the stored choice over .env", async () => {
    process.env.MARKET_DATA_PROVIDER = "schwab";
    settingsRepo.get.mockResolvedValue("massive");
    await ProviderService.load();
    expect(providerName()).toBe("massive");
  });

  it("ignores a stored value it doesn't know, with a warning", async () => {
    settingsRepo.get.mockResolvedValue("alpaca");
    await ProviderService.load();
    expect(providerName()).toBe("schwab");
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('ignoring the stored provider "alpaca"'));
  });

  it("warns about saved strategies the provider can't run, as after a switch in .env", async () => {
    process.env.MARKET_DATA_PROVIDER = "recorded";
    process.env.RECORDED_CANDLES_DIR = dir;
    strategies.getEveryStrategy.mockResolvedValue([entity(4, 1440), entity(5, 1), entity(6, 5, 2)]);
    await ProviderService.load();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringMatching(/2 saved strategies use bar periods recorded doesn't serve.*: 5, 6$/),
    );
  });
});

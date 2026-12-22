import fs from "fs";
import os from "os";
import path from "path";
import Error400 from "../../errors/error-400";
import Error404 from "../../errors/error-404";
import { resetMarketData, selectProvider } from "../../providers/market-data";
import { ScreenerJobService } from "../../shared/services/screener-job-service";
import StrategyRepository from "../../shared/services/repos/strategy-repository";
import StockGroupRepository from "../../shared/services/repos/stock-group-repository";
import type { Mocked } from "vitest";

vi.mock("../../shared/services/repos/strategy-repository");
vi.mock("../../shared/services/repos/stock-group-repository");

const strategies = StrategyRepository as Mocked<typeof StrategyRepository>;
const groups = StockGroupRepository as Mocked<typeof StockGroupRepository>;
const strategy = (id: number) =>
  ({ id, name: `S${id}`, description: "", period: 1440, screeners: "[]", user_id: 7 }) as never;
const group = { id: 3, name: "G", symbols: '["A"]', user_id: 7 } as never;

beforeEach(() => vi.clearAllMocks());

describe("ScreenerJobService.setUpStrategies", () => {
  it("loads the user's strategies in the order asked, and the user's group", async () => {
    strategies.getOwnedStrategies.mockResolvedValue([strategy(6), strategy(4)]);
    groups.getOwnedGroup.mockResolvedValue([group]);
    const { strategies: loaded, group: g } = await ScreenerJobService.setUpStrategies(7, [4, 6, 4], 3);
    expect(loaded.map((s) => s.id)).toEqual([4, 6]);
    expect(g).toMatchObject({ id: 3, symbols: ["A"] });
    expect(strategies.getOwnedStrategies).toHaveBeenCalledWith([4, 6], 7);
    expect(groups.getOwnedGroup).toHaveBeenCalledWith(3, 7);
  });

  it("says 404 when any strategy is missing or someone else's", async () => {
    strategies.getOwnedStrategies.mockResolvedValue([strategy(4)]);
    groups.getOwnedGroup.mockResolvedValue([group]);
    await expect(ScreenerJobService.setUpStrategies(7, [4, 99], 3)).rejects.toThrow(new Error404("strategy not found"));
    await expect(ScreenerJobService.setUpStrategies(7, [], 3)).rejects.toBeInstanceOf(Error404);
  });

  it("says 404 when the group is missing or someone else's", async () => {
    strategies.getOwnedStrategies.mockResolvedValue([strategy(4)]);
    groups.getOwnedGroup.mockResolvedValue([]);
    await expect(ScreenerJobService.setUpStrategies(7, [4], 3)).rejects.toThrow("stock group not found");
  });
});

describe("ScreenerJobService.setUpStrategies and the data provider", () => {
  let dir: string;
  beforeEach(() => {
    // a recorded provider with daily candles only
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "recorded-"));
    fs.mkdirSync(path.join(dir, "1440"));
    process.env.RECORDED_CANDLES_DIR = dir;
    selectProvider("recorded");
  });
  afterEach(() => {
    resetMarketData();
    delete process.env.RECORDED_CANDLES_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a strategy whose bar period the provider doesn't serve, naming it (back tests, live starts and restores)", async () => {
    const minute = { ...(strategy(5) as object), name: "Scalper", period: 1 } as never;
    strategies.getOwnedStrategies.mockResolvedValue([strategy(4), minute]);
    groups.getOwnedGroup.mockResolvedValue([group]);
    const setUp = ScreenerJobService.setUpStrategies(7, [4, 5], 3);
    await expect(setUp).rejects.toBeInstanceOf(Error400);
    await expect(ScreenerJobService.setUpStrategies(7, [4, 5], 3)).rejects.toThrow(
      /^Strategy "Scalper": The recorded market data provider doesn't serve 1-minute bars/,
    );
  });

  it("lets through strategies it serves", async () => {
    strategies.getOwnedStrategies.mockResolvedValue([strategy(4)]);
    groups.getOwnedGroup.mockResolvedValue([group]);
    await expect(ScreenerJobService.setUpStrategies(7, [4], 3)).resolves.toMatchObject({ strategies: [{ id: 4 }] });
  });
});

describe("ScreenerJobService.getOwnedGroup", () => {
  it("returns the user's own group", async () => {
    groups.getOwnedGroup.mockResolvedValue([group]);
    await expect(ScreenerJobService.getOwnedGroup(7, 3)).resolves.toMatchObject({ id: 3, symbols: ["A"] });
    expect(groups.getOwnedGroup).toHaveBeenCalledWith(3, 7);
  });

  it("says 404 when the group is missing or someone else's", async () => {
    groups.getOwnedGroup.mockResolvedValue([]);
    await expect(ScreenerJobService.getOwnedGroup(8, 3)).rejects.toThrow(
      new Error404("stock group not found"),
    );
  });
});

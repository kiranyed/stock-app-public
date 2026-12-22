// A stored group whose symbols all fail the check (or that has none) isn't run as an empty
// group: back tests, analyses, variable checks and live starts get a 400 before anything is
// stored or started, and a run on such a group is ended at restart.
import { Response } from "express";
import Error400 from "../../errors/error-400";
import { RunService } from "../../services/run-service";
import { LiveJobRunner } from "../../run/live-job-runner";
import { BackTestPool } from "../../run/back-test-pool";
import { getData } from "../../routers/analysis-router";
import { VariableCheckService } from "../../shared/services/variable-check-service";
import { ScreenerJobService } from "../../shared/services/screener-job-service";
import StockGroupRepository from "../../shared/services/repos/stock-group-repository";
import StrategyRepository from "../../shared/services/repos/strategy-repository";
import StrategyMapper from "../../mappers/strategy-mapper";
import RunRepository from "../../shared/services/repos/run-repository";
import BacktestResultRepository from "../../shared/services/repos/backtest-result-repository";
import { NoValidSymbolsError } from "../../shared/symbols";
import { AuthenticatedRequest } from "../../types/middleware-types";
import type { Mock, Mocked } from "vitest";

vi.mock("../../run/live-job-runner");
vi.mock("../../run/back-test-pool");
vi.mock("../../shared/services/repos/stock-group-repository");
vi.mock("../../shared/services/repos/strategy-repository");
vi.mock("../../shared/services/repos/run-repository");
vi.mock("../../shared/services/repos/backtest-result-repository");
vi.mock("../../shared/services/repos/paper-position-repository");
vi.mock("../../mappers/strategy-mapper");

const groups = StockGroupRepository as Mocked<typeof StockGroupRepository>;
const runs = RunRepository as Mocked<typeof RunRepository>;
const runner = { runJobs: vi.fn(), restoreJobs: vi.fn() };

const BAD = '["../../v3/x", "BRK/B", " a b "]';
const NO_VALID = 'group 4 has no valid symbols: "../../v3/x", "BRK/B", "a b"';

/** The group the repository returns: id 4, owned by user 7, with `symbols` as stored. */
const storeGroup = (symbols: unknown) =>
  groups.getOwnedGroup.mockResolvedValue([{ id: 4, name: "Old", symbols, user_id: 7 }] as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  (LiveJobRunner.getInstance as Mock).mockReturnValue(runner);
  (StrategyRepository.getOwnedStrategies as Mock).mockResolvedValue([{ id: 2, user_id: 7 }]);
  // a daily strategy with no filters: every provider serves it
  (StrategyMapper.convertEntityToStrategy as Mock).mockImplementation((e: { id: number }) => ({
    id: e.id,
    name: "S",
    description: "",
    period: 1440,
    screeners: [],
  }));
  storeGroup(BAD);
});
afterEach(() => vi.restoreAllMocks());

const expectNoValidSymbols = async (promise: Promise<unknown>, message = NO_VALID) => {
  const err = (await promise.catch((e) => e)) as NoValidSymbolsError;
  expect(err).toBeInstanceOf(NoValidSymbolsError);
  expect(err).toBeInstanceOf(Error400);
  expect(err.statusCode).toBe(400);
  expect(err.message).toBe(message);
};

describe("a group with no valid symbols", () => {
  it("can't be back tested, and no result is stored", async () => {
    await expectNoValidSymbols(RunService.backTest(7, { strategyIds: [2], groupId: 4, startTime: 1, endTime: 2 }));
    expect(BackTestPool.run).not.toHaveBeenCalled();
    expect(BacktestResultRepository.insert).not.toHaveBeenCalled();
  });

  it("is refused at once for a background back test (MCP start_back_test)", async () => {
    await expectNoValidSymbols(RunService.prepareBackTest(7, { strategyIds: [2], groupId: 4, startTime: 1, endTime: 2 }));
  });

  it("can't be analysed", async () => {
    const next = vi.fn();
    const req = {
      headers: { "user-id": "7" },
      body: { scenarioFilters: [{}], period: 1440, startTime: 1, endTime: 2, groupId: 4, dataFilters: [] },
    } as unknown as AuthenticatedRequest;
    await getData(req, {} as Response, next);
    await expectNoValidSymbols(Promise.reject(next.mock.calls[0][0]));
    expect(BackTestPool.run).not.toHaveBeenCalled();
  });

  it("can't have its variables checked", async () => {
    storeGroup(JSON.parse(BAD)); // the driver hands JSON columns over parsed
    await expectNoValidSymbols(
      VariableCheckService.getVariableValuesForGroup(7, 4, [{ varName: "price" } as never], 1, 2),
    );
    expect(BackTestPool.run).not.toHaveBeenCalled();
  });

  it("can't be started live, and no run rows are made", async () => {
    await expectNoValidSymbols(RunService.start(7, { strategyIds: [2], groupId: 4 }));
    expect(runs.createRuns).not.toHaveBeenCalled();
    expect(runner.runJobs).not.toHaveBeenCalled();
  });

  it("says so for a group with no symbols at all", async () => {
    storeGroup("[]");
    await expectNoValidSymbols(
      RunService.backTest(7, { strategyIds: [2], groupId: 4, startTime: 1, endTime: 2 }),
      "group 4 has no symbols",
    );
  });

  it("is set up as usual when one symbol is valid (the run drops the others)", async () => {
    storeGroup('["../../v3/x", "AAPL"]');
    await expect(ScreenerJobService.setUpStrategies(7, [2], 4)).resolves.toMatchObject({
      group: { id: 4, symbols: ["../../v3/x", "AAPL"] },
    });
    await expect(ScreenerJobService.getOwnedGroup(7, 4)).resolves.toMatchObject({ id: 4 });
  });

  it("ends its runs at restart with a clear log line, and startup carries on", async () => {
    runs.getUnfinishedRuns.mockResolvedValue([
      { id: 5, strategy_id: 2, group_id: 4, status: "active", job_type: "simulation", owner_id: 7, notify_on_entry: 0 },
      { id: 6, strategy_id: 2, group_id: 4, status: "paused", job_type: "simulation", owner_id: 7, notify_on_entry: 0 },
    ] as never);
    runs.endRuns.mockResolvedValue(2);

    await expect(RunService.restoreRuns(Date.now())).resolves.toBeUndefined();

    expect(runs.endRuns).toHaveBeenCalledWith([5, 6]);
    expect(console.warn).toHaveBeenCalledWith(`[restore] ended runs 5, 6: ${NO_VALID}`);
    expect(runner.restoreJobs).not.toHaveBeenCalled();
  });

  it("leaves runs alone at restart when loading the group fails for a passing reason", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    runs.getUnfinishedRuns.mockResolvedValue([
      { id: 5, strategy_id: 2, group_id: 4, status: "active", job_type: "simulation", owner_id: 7, notify_on_entry: 0 },
    ] as never);
    groups.getOwnedGroup.mockRejectedValue(Object.assign(new Error("Connection lost"), { code: "PROTOCOL_CONNECTION_LOST" }));

    await expect(RunService.restoreRuns(Date.now())).resolves.toBeUndefined();

    expect(runs.endRuns).not.toHaveBeenCalled();
    expect(runner.restoreJobs).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "[restore] could not reload runs 5; left as they are",
      expect.objectContaining({ message: "Connection lost" }),
    );
  });
});

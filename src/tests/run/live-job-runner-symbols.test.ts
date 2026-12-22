// A live run (started or reloaded after a restart) on a stored group with symbols that fail the
// check: the warm-up and the live master job (and so live quotes) get only the valid ones.
import { LiveJobRunner } from "../../run/live-job-runner";
import { StrategyScheduler } from "../../run/strategy-scheduler";
import { LiveMasterJob } from "../../shared/classes/live-master-job";
import RunRepository from "../../shared/services/repos/run-repository";
import { ILiveStockScreenerJob } from "../../types/data-processing-types";
import { IndicatorEngine } from "../../engine/engine";
import { HistoricalWarmupService } from "../../run/historical-warmup-service";
import { NoValidSymbolsError } from "../../shared/symbols";
import type { Mock } from "vitest";

vi.mock("../../shared/services/db-api");
vi.mock("../../shared/classes/live-master-job");
vi.mock("../../shared/classes/master-job");
vi.mock("../../run/strategy-scheduler");
vi.mock("../../run/data-retriever");
vi.mock("../../shared/services/repos/run-repository");
vi.mock("../../run/historical-warmup-service");

const stored = { id: 4, name: "Old", symbols: ["AAPL", "../../v3/x", " MSFT", "BRK/B"] };
const clean = { id: 4, name: "Old", symbols: ["AAPL", "MSFT"] };

const job = (id: number, strategyId: number) =>
  ({ getId: () => id, setId: vi.fn(), getConfigId: () => strategyId }) as unknown as ILiveStockScreenerJob;

let addJobs: Mock;
const warmed = new IndicatorEngine();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  addJobs = vi.fn();
  (LiveMasterJob as unknown as Mock).mockImplementation(function () {
    return { isInitialized: () => false, addJobs };
  });
  (StrategyScheduler as Mock).mockImplementation(function () {
    return { scheduleStrategies: vi.fn() };
  });
  (HistoricalWarmupService.warm as Mock).mockResolvedValue(warmed);
  (RunRepository.createRuns as Mock).mockResolvedValue([{ id: 11, strategy_id: 2 }]);
});
afterEach(() => vi.restoreAllMocks());

describe("LiveJobRunner with stored symbols that fail the check", () => {
  it.each([
    ["starting a run", (runner: LiveJobRunner, j: ILiveStockScreenerJob) => runner.runJobs([j], stored)],
    ["reloading a run", (runner: LiveJobRunner, j: ILiveStockScreenerJob) => runner.restoreJobs([j], stored, new Set())],
  ])("%s warms up and runs on the valid symbols only, with one warning", async (_, start) => {
    const j = job(11, 2);
    await start(new LiveJobRunner(), j);

    expect(HistoricalWarmupService.warm).toHaveBeenCalledWith([j], clean);
    expect(LiveMasterJob).toHaveBeenLastCalledWith([], clean);
    expect(addJobs).toHaveBeenCalledWith([j], clean, warmed, [], new Map());
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[symbols] runs 11 on group 4: skipping 2 symbols that aren\'t valid ("../../v3/x", "BRK/B"). Edit the group to fix them.',
    );
  });

  it("refuses (400) a group with no valid symbols, and ends the rows it made", async () => {
    (RunRepository.endRuns as Mock).mockResolvedValue(1);
    const none = { id: 4, name: "Old", symbols: ["../../v3/x", "BRK/B"] };
    const err = await new LiveJobRunner().runJobs([job(11, 2)], none).catch((e) => e);
    expect(err).toBeInstanceOf(NoValidSymbolsError);
    expect(err.message).toBe('group 4 has no valid symbols: "../../v3/x", "BRK/B"');
    expect(HistoricalWarmupService.warm).not.toHaveBeenCalled();
    expect(addJobs).not.toHaveBeenCalled();
    expect(RunRepository.endRuns).toHaveBeenCalledWith([11]);
  });

  it("doesn't warn for a group whose symbols are all valid", async () => {
    await new LiveJobRunner().restoreJobs([job(11, 2)], clean, new Set());
    expect(HistoricalWarmupService.warm).toHaveBeenCalledWith(expect.anything(), clean);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

import Error400 from "../errors/error-400";
import Error404 from "../errors/error-404";
import Error409 from "../errors/error-409";
import { redactError } from "../shared/upstream-error";
import { NoValidSymbolsError } from "../shared/symbols";
import { LiveJobRunner } from "../run/live-job-runner";
import { BackTestPool } from "../run/back-test-pool";
import { ScreenerJobService } from "../shared/services/screener-job-service";
import RunRepository, {
  ICurrentRun,
  IUnfinishedRun,
  JobStatus,
} from "../shared/services/repos/run-repository";
import BacktestResultRepository, { BacktestResultRow } from "../shared/services/repos/backtest-result-repository";
import { IGainTotal } from "../types/back-test-types";
import { ILiveJobRunEntity } from "../types/entity-types";
import PaperPositionRepository from "../shared/services/repos/paper-position-repository";
import { StrategySimulation } from "../real-time-trading/strategy-simulation";

export interface IBackTestRequest {
  strategyIds: number[];
  groupId: number;
  startTime: number;
  endTime: number;
}

export interface IStartRunRequest {
  strategyIds: number[];
  groupId: number;
  /** Simulations only: send an alert when a position is entered or exited. */
  notifyOnEntry?: boolean;
}

/** A run's open paper positions. `entryTime` is Unix ms. */
export interface IRunPositions {
  runId: number;
  status: string;
  positions: {
    symbol: string;
    side: "long" | "short";
    quantity: number;
    entryPrice: number;
    entryTime: number;
    screenerId: string;
  }[];
}

/** Trade count, win rate and return (all percentages) for one back test. */
export const computeMetrics = (result: IGainTotal) => {
  const gains = result.gains || [];
  const trades = result.tradeNum ?? gains.length;
  const wins = gains.filter((g) => g.gainPercent > 0).length;
  const winRate = trades ? (wins / trades) * 100 : 0;
  const returnPct = (result.total ?? 0) * 100;

  let equity = 1;
  let peak = 1;
  let maxDrawdown = 0;
  gains.forEach((g) => {
    equity *= 1 + g.gainPercent / 100;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100);
  });

  return { trades, wins, winRate, returnPct, maxDrawdown };
};

const TRANSITIONS: Record<"pause" | "resume" | "end", { from: JobStatus[]; to: JobStatus }> = {
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  end: { from: ["active", "paused"], to: "ended" },
};

/**
 * Back tests and paper simulations, always on behalf of one user. Runs and results belong to
 * whoever owns their strategy; you can only run your own strategies on your own groups.
 */
export class RunService {
  /** Runs the back tests, saves each result, and returns the gains. */
  static async backTest(userId: number, request: IBackTestRequest) {
    return (await this.prepareBackTest(userId, request)).run();
  }

  /**
   * Checks the request and that the strategies and group are the caller's, then returns the
   * strategies (in result order) and a `run` that runs the back test, saves each result and
   * returns the gains. A caller that runs it in the background (the MCP server) can report a
   * bad request at once.
   */
  static async prepareBackTest(userId: number, request: IBackTestRequest) {
    const { strategyIds, groupId, startTime, endTime } = request;
    if (startTime >= endTime) throw new Error400("startTime must be before endTime");
    const setup = await ScreenerJobService.setUpStrategyBackTest(userId, strategyIds, groupId);
    return {
      strategies: setup.runs.map((run) => ({ id: run.getConfigId(), name: run.getName() })),
      run: () => this.runBackTest(userId, request, setup),
    };
  }

  private static async runBackTest(
    userId: number,
    { strategyIds, groupId, startTime, endTime }: IBackTestRequest,
    { runs, strategies, group }: Awaited<ReturnType<typeof ScreenerJobService.setUpStrategyBackTest>>,
  ) {
    console.log(
      `Running backtest for strategy ids: ${strategyIds} with group id: ${groupId} from ` +
        `${new Date(startTime).toLocaleString()} to ${new Date(endTime).toLocaleString()}`,
    );
    // runtimeMs is the back test itself, not the wait for a free worker
    const { results: gains, runtimeMs } = await BackTestPool.run(userId, {
      kind: "strategies",
      strategies,
      group,
      config: { startTime, endTime },
    });

    const saved = await Promise.allSettled(
      gains.map((result, idx) => {
        if (Array.isArray(result)) return Promise.resolve();
        const run = runs[idx];
        const { trades, winRate, returnPct, maxDrawdown } = computeMetrics(result as IGainTotal);
        return BacktestResultRepository.insert({
          strategyId: run.getConfigId(),
          groupId: group.id,
          strategyName: run.getName(),
          groupName: group.name,
          startTime,
          endTime,
          period: run.getPeriod(),
          returnPct,
          winRate,
          trades,
          maxDrawdown,
          status: "SUCCESS",
          runtimeMs,
          createdAt: Date.now(),
        });
      }),
    );
    const failed = saved.find((r) => r.status === "rejected");
    if (failed) console.error("Failed to persist backtest_result", (failed as PromiseRejectedResult).reason);
    console.log(`Backtest completed in ${(runtimeMs / 1000).toFixed(2)} seconds`);
    return gains;
  }

  static backTestResults(userId: number, groupId: number, strategyIds?: number[]): Promise<BacktestResultRow[]> {
    return BacktestResultRepository.getCompletedByGroup(userId, groupId, strategyIds);
  }

  /** "strategyId:groupId" of the starts in progress in this process, so two can't race past the check. */
  private static starting = new Set<string>();

  /**
   * Starts live runs of the user's strategies on the user's group. A strategy that already has
   * an active or paused run on the group is a 409, so a retried or doubled start (a client that
   * timed out during the warm-up, a double click) doesn't run it twice and send every alert twice.
   */
  static async start(userId: number, request: IStartRunRequest): Promise<ILiveJobRunEntity[]> {
    const strategyIds = [...new Set(request.strategyIds)];
    const keys = strategyIds.map((id) => `${id}:${request.groupId}`);
    const busy = strategyIds.filter((_, i) => this.starting.has(keys[i]));
    if (busy.length) {
      throw new Error409(`Strategy ${busy.join(", ")} is already being started on this group`);
    }
    keys.forEach((key) => this.starting.add(key));
    try {
      const options = request.notifyOnEntry ? { notifyOnEntry: true } : undefined;
      const { runs, group } = await ScreenerJobService.setUpStrategyRunsLive(
        userId,
        strategyIds,
        request.groupId,
        options,
      );
      // after the ownership checks, so a 409 never says anything about someone else's runs
      const current = await RunRepository.getCurrentRunsOn(strategyIds, request.groupId, "simulation");
      if (current.length) {
        const which = current.map((r) => `strategy ${r.strategy_id} (run ${r.id})`).join(", ");
        throw new Error409(
          `Already running on this group: ${which}. Pause, resume or end that run instead of starting another`,
        );
      }
      return await LiveJobRunner.getInstance().runJobs(runs, group, Boolean(options?.notifyOnEntry));
    } finally {
      keys.forEach((key) => this.starting.delete(key));
    }
  }

  /** The user's active and paused runs. `loaded` is false for a run this server isn't running (yet). */
  static async listCurrent(userId: number): Promise<(ICurrentRun & { loaded: boolean })[]> {
    const runner = LiveJobRunner.getInstance();
    const runs = await RunRepository.getCurrentRuns(userId, "simulation");
    return runs.map((run) => ({ ...run, loaded: Boolean(runner.getJobByRunId(run.id)) }));
  }

  /**
   * Reloads active and paused simulations after a restart, one owner and group at a time, with
   * the open positions they held (paper_position).
   * - Real-money runs are ended: their open positions and orders were only in memory, so a
   *   reloaded one would treat its own positions as pre-existing and sell anything bought since.
   * - Runs nobody can control (strategy missing or without an owner, or strategy and group no
   *   longer the same user's) are ended, and so are runs on a group with no valid symbols.
   * - If a group fails to load (e.g. Schwab not signed in), its runs are left as they are and
   *   show `loaded: false`; they can be ended and started again.
   * Only runs started before `bootTime` are touched: runs started since are this process's own.
   */
  static async restoreRuns(bootTime: number): Promise<void> {
    const rows = await RunRepository.getUnfinishedRuns(bootTime);
    const real = rows.filter((row) => row.job_type === "real").map((row) => row.id);
    const orphans = rows.filter((row) => row.job_type !== "real" && row.owner_id === null).map((row) => row.id);
    if (real.length) {
      await RunRepository.endRuns(real);
      console.warn(`[restore] ended real-money runs (they can't resume safely after a restart): ${real.join(", ")}`);
    }
    if (orphans.length) {
      await RunRepository.endRuns(orphans);
      console.warn(`[restore] ended runs whose strategy is missing or has no owner: ${orphans.join(", ")}`);
    }

    const byGroup = new Map<string, IUnfinishedRun[]>();
    for (const row of rows) {
      if (row.job_type === "real" || row.owner_id === null) continue;
      const key = `${row.owner_id}:${row.group_id}`;
      byGroup.set(key, [...(byGroup.get(key) ?? []), row]);
    }
    for (const group of byGroup.values()) {
      try {
        await this.restoreGroup(group);
      } catch (err) {
        console.error(
          `[restore] could not reload runs ${group.map((r) => r.id).join(", ")}; left as they are`,
          redactError(err),
        );
      }
    }
  }

  /** The group reloads in progress, so a second edit's reload waits for the first. */
  private static groupReloads = new Map<number, Promise<void>>();

  /**
   * After a group's symbols change, reloads its loaded runs the way a restart does, so they use
   * the new symbols now instead of at the next restart: each is taken out of memory (its row
   * stays active or paused), its queued position writes land, and it's loaded again from the
   * database with its open positions. Added symbols are warmed up, and a position in a removed
   * symbol is closed at its next bar (`closeOutsideGroup`).
   * - A run still warming up (just started, or restored) finishes loading first, then reloads.
   * - While a run reloads it misses the minutes its warm-up takes, as after a restart.
   * - If the reload fails (e.g. Schwab not signed in), its runs are left unloaded (`loaded: false`),
   *   as a restart would leave them.
   * Reloads of one group run one after another. Never rejects; failures are logged.
   */
  static reloadGroup(groupId: number): Promise<void> {
    const previous = this.groupReloads.get(groupId) ?? Promise.resolve();
    const next = previous.then(() =>
      this.reloadGroupNow(groupId).catch((err) =>
        console.error(`[group edit] could not reload the runs on group ${groupId}`, redactError(err)),
      ),
    );
    this.groupReloads.set(groupId, next);
    void next.then(() => {
      if (this.groupReloads.get(groupId) === next) this.groupReloads.delete(groupId);
    });
    return next;
  }

  private static async reloadGroupNow(groupId: number) {
    const runner = LiveJobRunner.getInstance();
    await runner.whenLoaded((await RunRepository.getCurrentRunsOnGroup(groupId)).map((row) => row.id));
    // read again: runs may have started, ended or loaded meanwhile
    const ids = (await RunRepository.getCurrentRunsOnGroup(groupId))
      .filter((row) => row.owner_id !== null && runner.getJobByRunId(row.id))
      .map((row) => row.id);
    if (!ids.length) return;
    // an end from here on is caught by the runner, so the reload doesn't bring the run back
    runner.markReloading(ids);
    try {
      // all out first, with no await between, so none can be paused or resumed half-way
      const unloaded = ids.map((id) => runner.unload(id));
      for (const job of unloaded) {
        // its last entries and exits are in paper_position before it's read back
        if (job instanceof StrategySimulation) await job.flushWrites();
      }
      // fresh status: a run ended meanwhile isn't loaded again, and a paused one loads paused
      const wanted = new Set(ids);
      const byOwner = new Map<number, IUnfinishedRun[]>();
      for (const row of await RunRepository.getCurrentRunsOnGroup(groupId)) {
        if (!wanted.has(row.id) || row.owner_id === null) continue;
        byOwner.set(row.owner_id, [...(byOwner.get(row.owner_id) ?? []), row]);
      }
      // one owner at a time, as after a restart, so one owner's runs can't end another's
      for (const rows of byOwner.values()) {
        try {
          await this.restoreGroup(rows, "[group edit]");
        } catch (err) {
          console.error(
            `[group edit] could not reload runs ${rows.map((r) => r.id).join(", ")} on group ${groupId}; left unloaded`,
            redactError(err),
          );
        }
      }
    } finally {
      runner.doneReloading(ids);
    }
  }

  private static async restoreGroup(rows: IUnfinishedRun[], label = "[restore]") {
    const userId = rows[0].owner_id as number;
    const ids = rows.map((row) => row.id);
    let setup;
    try {
      setup = await ScreenerJobService.setUpStrategies(userId, rows.map((row) => row.strategy_id), rows[0].group_id);
    } catch (err) {
      // a missing strategy or group, or a group with nothing to run on, won't fix itself
      if (!(err instanceof Error404 || err instanceof NoValidSymbolsError)) throw err;
      await RunRepository.endRuns(ids);
      console.warn(`${label} ended runs ${ids.join(", ")}: ${err.message}`);
      return;
    }

    const strategies = new Map(setup.strategies.map((strategy) => [strategy.id, strategy]));
    const jobs = rows.map((row) => {
      const [job] = ScreenerJobService.createStrategyRuns(
        [strategies.get(row.strategy_id)!],
        row.notify_on_entry ? { notifyOnEntry: true } : undefined,
      );
      job.setId(row.id);
      return job;
    });
    // what each run held when the server stopped
    const positions = await PaperPositionRepository.forRuns(ids);
    for (const job of jobs) {
      if (job instanceof StrategySimulation) job.restorePositions(positions.get(job.getId()) ?? []);
    }
    const pausedIds = new Set(rows.filter((row) => row.status === "paused").map((row) => row.id));
    await LiveJobRunner.getInstance().restoreJobs(jobs, setup.group, pausedIds);
    console.log(`${label} reloaded runs ${ids.join(", ")} on group ${setup.group.id}`);
  }

  /** The user's runs among `ids`; others' are left out. */
  static getRuns(userId: number, ids: number[]): Promise<ILiveJobRunEntity[]> {
    return RunRepository.getOwnedRuns(ids, userId);
  }

  static pause(userId: number, id: number) {
    return this.transition(userId, id, "pause");
  }

  static resume(userId: number, id: number) {
    return this.transition(userId, id, "resume");
  }

  static end(userId: number, id: number) {
    return this.transition(userId, id, "end");
  }

  /** The indicator values of a run that is active or paused in this process. */
  static async getVars(userId: number, runId: number) {
    const run = (await RunRepository.getOwnedRun(runId, userId))
      ? LiveJobRunner.getInstance().getJobByRunId(runId)
      : undefined;
    if (!run) throw new Error404(`No active or paused run found for id ${runId}`);
    return { runId, vars: run.getVars() };
  }

  /**
   * The open paper positions of the caller's run, as last stored (`paper_position`). An ended
   * run has none: ending it drops them.
   */
  static async positions(userId: number, runId: number): Promise<IRunPositions> {
    const run = await RunRepository.getOwnedRun(runId, userId);
    if (!run || run.job_type !== "simulation") throw new Error404("simulation run not found");
    const rows = (await PaperPositionRepository.forRuns([runId])).get(runId) ?? [];
    return {
      runId,
      status: run.status,
      positions: rows.map((p) => ({
        symbol: p.symbol,
        side: p.is_long ? "long" : "short",
        quantity: p.quantity,
        entryPrice: p.entry_price,
        entryTime: Number(p.entry_time),
        screenerId: p.screener_key,
      })),
    };
  }

  private static async transition(userId: number, id: number, action: keyof typeof TRANSITIONS) {
    const run = await RunRepository.getOwnedRun(id, userId);
    if (!run || run.job_type !== "simulation") throw new Error404("simulation run not found");

    const { from, to } = TRANSITIONS[action];
    const refuse = () =>
      new Error400(`Run ${id} is ${run.status}; it can't be ${action === "end" ? "ended" : action + "d"}`);
    if (!from.includes(run.status as JobStatus)) throw refuse();
    const runner = LiveJobRunner.getInstance();
    // ending always works, so a run that never loaded can be cleaned up
    if (action !== "end" && !runner.getJobByRunId(id)) {
      if (this.groupReloads.has(run.group_id)) {
        throw new Error409(`Run ${id} is reloading after its group changed; try again in a moment`);
      }
      throw new Error409(`Run ${id} isn't loaded on this server; end it and start it again`);
    }
    if (!(await RunRepository.setStatus(id, from, to))) throw refuse();
    if (action === "pause") runner.pauseStrategy(id);
    else if (action === "resume") runner.resumeStrategy(id);
    else {
      // stop it first, and let its queued position writes land, so none comes after the delete
      const job = runner.getJobByRunId(id);
      runner.endStrategy(id);
      if (job instanceof StrategySimulation) await job.flushWrites();
      await RunRepository.forgetPositions([id]);
    }
  }
}

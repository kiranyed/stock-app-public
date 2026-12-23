import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import BaseError from "../errors/base-error";
import { redactError } from "../shared/upstream-error";
import { variableCatalog } from "../engine/variable-catalog";
import { BackTestJobService } from "../services/back-test-job-service";
import { GroupService } from "../services/group-service";
import { RunService } from "../services/run-service";
import { StrategyService } from "../services/strategy-service";
import { TransactionService } from "../services/transaction-service";

export const VARIABLES_URI = "stock-app://variables";

const INTERNAL_ERROR = "Internal server error";

const INSTRUCTIONS = `Stock strategy app: stock groups (lists of symbols), strategies (entry and exit filters on indicators), back tests of a strategy on a group, and live runs that alert on signals.
To make a strategy, read describe_variables, then call create_strategy; update_strategy and delete_strategy change or remove one.
list_positions shows what a run holds.
Ids come from the list tools: list_groups for group ids, list_strategies for strategy ids, list_runs for run ids. Times are Unix milliseconds.
Back tests can take minutes: start_back_test returns a jobId at once; poll get_back_test until it is done or failed.
The resource ${VARIABLES_URI} describes every indicator variable a filter can use and its params.`;

const LIVE_INSTRUCTIONS = `Live runs are paper trading: they never place real orders. start_runs starts your strategies on a group; pause_run, resume_run and end_run control a run by id. Ending a run is final and drops its open paper positions.`;

const STDIO_INSTRUCTIONS = `This server runs outside the web app, so it can list live runs but not start or control them; the web app's MCP endpoint (MCP_HTTP) can.`;

export interface IMcpServerOptions {
  /**
   * Whether this server runs inside the web server, which holds the live runs. Then it adds the
   * tools that start and control them, and list_runs says whether each run is loaded.
   */
  liveRuns?: boolean;
}

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

/**
 * Runs a tool body. Our own errors (400, 404, 429, the Schwab sign-in 503 …) go back to the
 * client as written, like the REST error middleware; anything else is logged here and the
 * client gets a generic message.
 */
export const toolResult = async (fn: () => Promise<unknown>): Promise<CallToolResult> => {
  try {
    return ok(await fn());
  } catch (err) {
    if (err instanceof BaseError) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
    console.error("[mcp] tool failed:", redactError(err));
    return { isError: true, content: [{ type: "text", text: INTERNAL_ERROR }] };
  }
};

const id = (what: string) => z.number().int().positive().describe(what);

/** A strategy's fields, for create_strategy and update_strategy. */
const strategyFields = {
  name: z.string().describe("Up to 50 characters"),
  description: z.string().default("").describe("Up to 200 characters"),
  period: z.number().int().describe("Minutes per bar: 1, 5, 10, 30, 60 or 1440 (a day)"),
  screeners: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .describe("1 to 20 screeners, in the format describe_variables gives"),
};
const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const control = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

/**
 * The MCP tools and resources, acting for one user. They call the same services as the REST
 * routes, with the same ownership checks. Transport-agnostic: main.ts connects it to stdio, and
 * http.ts to Streamable HTTP inside the web server (with `liveRuns`).
 */
export const createMcpServer = (userId: number, version = "1.0.0", options: IMcpServerOptions = {}): McpServer => {
  const { liveRuns = false } = options;
  const instructions = `${INSTRUCTIONS}\n${liveRuns ? LIVE_INSTRUCTIONS : STDIO_INSTRUCTIONS}`;
  const server = new McpServer({ name: "stock-app", version }, { instructions });

  server.registerTool(
    "list_groups",
    {
      title: "List stock groups",
      description: "Your stock groups: id, name and symbols.",
      annotations: readOnly,
    },
    () => toolResult(() => GroupService.list(userId)),
  );

  server.registerTool(
    "list_strategies",
    {
      title: "List strategies",
      description:
        "Your strategies with their period (minutes per bar; 1440 is a day) and screeners: entry and exit filter groups for buying/selling and shorting/covering.",
      annotations: readOnly,
    },
    () => toolResult(() => StrategyService.list(userId)),
  );

  server.registerTool(
    "create_strategy",
    {
      title: "Create a strategy",
      description: `Saves a new strategy and returns its id. The variables, the filter format and the screener format are in describe_variables (or ${VARIABLES_URI}): read it first. The strategy is checked the same way as one saved in the app, and a problem is reported with where it is (e.g. screeners[0].buySellFilters.enter.filters[1].operator).`,
      inputSchema: strategyFields,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (input) => toolResult(() => StrategyService.create(userId, input)),
  );

  server.registerTool(
    "update_strategy",
    {
      title: "Edit a strategy",
      description:
        "Replaces one of your strategies with the name, description, period and screeners given (send the whole strategy, as list_strategies shows it, with your changes). It's checked like create_strategy. A screener that is unchanged keeps its id, so open positions it entered stay with it. A run already going keeps the version it started with until it's started again or the server restarts.",
      inputSchema: { strategyId: id("Strategy id, from list_strategies"), ...strategyFields },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ strategyId, ...input }) =>
      toolResult(async () => {
        const { id: saved, name } = await StrategyService.update(userId, strategyId, input);
        return { id: saved, name, updated: true };
      }),
  );

  server.registerTool(
    "delete_strategy",
    {
      title: "Delete a strategy",
      description:
        "Deletes one of your strategies for good. Refused if it has ever had a live run or a saved back-test result: that history is kept, so such a strategy stays.",
      inputSchema: { strategyId: id("Strategy id, from list_strategies") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ strategyId }) =>
      toolResult(async () => {
        await StrategyService.remove(userId, [strategyId]);
        return { id: strategyId, deleted: true };
      }),
  );

  server.registerTool(
    "list_runs",
    {
      title: "List live runs",
      description: liveRuns
        ? "Your active and paused strategy runs (paper trading), with their strategy, group, status and start time. `loaded` is false for a run the server couldn't load after a restart (e.g. Schwab not signed in): it can only be ended."
        : "Your active and paused strategy runs (paper trading), with their strategy, group, status and start time. The status is the database's; this server doesn't run them.",
      annotations: readOnly,
    },
    () =>
      toolResult(async () => {
        const current = await RunService.listCurrent(userId);
        if (liveRuns) return current;
        // `loaded` describes the web server's memory, not this process's, so it is left out
        return current.map((run) => {
          const copy: Partial<typeof run> = { ...run };
          delete copy.loaded;
          return copy;
        });
      }),
  );

  if (liveRuns) registerRunControls(server, userId);

  server.registerTool(
    "list_positions",
    {
      title: "List a run's open positions",
      description:
        "The open paper positions of one of your runs: symbol, long or short, quantity, entry price, entry time (Unix ms) and the id of the screener that entered it. An ended run has none.",
      inputSchema: { runId: id("Run id, from list_runs") },
      annotations: readOnly,
    },
    ({ runId }) => toolResult(() => RunService.positions(userId, runId)),
  );

  server.registerTool(
    "list_back_test_results",
    {
      title: "List saved back-test results",
      description:
        "Summaries of your completed back tests on a group (return, win rate, trades and max drawdown, all in percent except trades), newest first. Optionally only for some strategies.",
      inputSchema: {
        groupId: id("Group id"),
        strategyIds: z.array(id("Strategy id")).optional().describe("Only these strategies"),
      },
      annotations: readOnly,
    },
    ({ groupId, strategyIds }) =>
      toolResult(() => RunService.backTestResults(userId, groupId, strategyIds?.length ? strategyIds : undefined)),
  );

  server.registerTool(
    "list_transactions",
    {
      title: "List transactions of live runs",
      description: "Closed trades from your paper strategy runs: symbol, time, profit and percent gain. Runs that aren't yours are left out.",
      inputSchema: {
        runIds: z.array(id("Run id")).min(1).describe("Run ids, from list_runs"),
        since: z.number().int().min(0).default(0).describe("Only trades after this time (Unix ms)"),
      },
      annotations: readOnly,
    },
    ({ runIds, since }) => toolResult(() => TransactionService.list(userId, "simulation", [...new Set(runIds)], since)),
  );

  server.registerTool(
    "start_back_test",
    {
      title: "Start a back test",
      description:
        "Starts a back test of your strategies on your group over [startTime, endTime) and returns a jobId at once; poll get_back_test for the result. Results are also saved, like back tests run in the app (see list_back_test_results). A back test can take minutes.",
      inputSchema: {
        strategyIds: z.array(id("Strategy id")).min(1).describe("Strategy ids, from list_strategies"),
        groupId: id("Group id, from list_groups"),
        startTime: z.number().int().min(0).describe("Start (Unix ms)"),
        endTime: z.number().int().min(0).describe("End (Unix ms); after startTime"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ strategyIds, groupId, startTime, endTime }) =>
      toolResult(() =>
        BackTestJobService.start(userId, { strategyIds: [...new Set(strategyIds)], groupId, startTime, endTime }),
      ),
  );

  server.registerTool(
    "get_back_test",
    {
      title: "Get a back test's status and result",
      description:
        'Status of a back test from start_back_test: "running", "done" or "failed" (with the error). Once done, each strategy\'s trades, wins, win rate, return and max drawdown (percent). Jobs are kept for an hour after they finish, and not across restarts of this server.',
      inputSchema: {
        jobId: z.string().min(1).describe("From start_back_test"),
        includeTrades: z.boolean().default(false).describe("Also return every trade (can be long)"),
      },
      annotations: readOnly,
    },
    ({ jobId, includeTrades }) => toolResult(async () => BackTestJobService.get(userId, jobId, includeTrades)),
  );

  server.registerTool(
    "list_back_test_jobs",
    {
      title: "List back test jobs",
      description: "Back tests started with start_back_test in this server's lifetime, newest first, without results.",
      annotations: readOnly,
    },
    () => toolResult(async () => BackTestJobService.list(userId)),
  );

  // The same content as the resource: many clients don't let the model read resources itself.
  server.registerTool(
    "describe_variables",
    {
      title: "Describe indicator variables",
      description: `Every variable a strategy filter can use, its params, and the filter format (also the resource ${VARIABLES_URI}).`,
      annotations: readOnly,
    },
    () => toolResult(async () => variableCatalog()),
  );

  server.registerResource(
    "variables",
    VARIABLES_URI,
    {
      title: "Indicator variables",
      description: "Every variable a strategy filter can use, its params, and the filter format.",
      mimeType: "application/json",
    },
    (uri) => ({
      contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(variableCatalog(), null, 2) }],
    }),
  );

  return server;
};

/** The tools that need the live runs, so only a server inside the web server has them. */
const registerRunControls = (server: McpServer, userId: number) => {
  const runId = { runId: id("Run id, from list_runs") };

  server.registerTool(
    "start_runs",
    {
      title: "Start live runs",
      description:
        "Starts a paper-trading run of each strategy on the group, from the next market minute. No real orders are placed. With alerts, each entry and exit is also sent to the install's alert channels (email or text). Returns the new runs; warming up the indicators can take a while first.",
      inputSchema: {
        strategyIds: z.array(id("Strategy id")).min(1).describe("Strategy ids, from list_strategies"),
        groupId: id("Group id, from list_groups"),
        alerts: z.boolean().default(false).describe("Send an alert on each entry and exit"),
      },
      annotations: { ...control, openWorldHint: true },
    },
    ({ strategyIds, groupId, alerts }) =>
      toolResult(async () => ({
        runs: await RunService.start(userId, { strategyIds: [...new Set(strategyIds)], groupId, notifyOnEntry: alerts }),
      })),
  );

  server.registerTool(
    "pause_run",
    {
      title: "Pause a live run",
      description: "Pauses an active run: it stops reading bars and alerting, and keeps its open paper positions.",
      inputSchema: runId,
      annotations: control,
    },
    ({ runId }) =>
      toolResult(async () => {
        await RunService.pause(userId, runId);
        return { runId, status: "paused" };
      }),
  );

  server.registerTool(
    "resume_run",
    {
      title: "Resume a paused run",
      description: "Resumes a paused run from the next market minute.",
      inputSchema: runId,
      annotations: control,
    },
    ({ runId }) =>
      toolResult(async () => {
        await RunService.resume(userId, runId);
        return { runId, status: "active" };
      }),
  );

  server.registerTool(
    "end_run",
    {
      title: "End a live run",
      description:
        "Ends an active or paused run for good and drops its open paper positions; its closed trades stay (list_transactions). Also works on a run that isn't loaded.",
      inputSchema: runId,
      annotations: { ...control, destructiveHint: true, idempotentHint: true },
    },
    ({ runId }) =>
      toolResult(async () => {
        await RunService.end(userId, runId);
        return { runId, status: "ended" };
      }),
  );

  server.registerTool(
    "get_run_vars",
    {
      title: "Get a live run's indicator values",
      description: "The current indicator values of an active or paused run, per symbol.",
      inputSchema: runId,
      annotations: readOnly,
    },
    ({ runId }) => toolResult(() => RunService.getVars(userId, runId)),
  );
};

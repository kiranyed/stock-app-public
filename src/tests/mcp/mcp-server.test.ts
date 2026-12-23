import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import Error400 from "../../errors/error-400";
import Error404 from "../../errors/error-404";
import Error409 from "../../errors/error-409";
import { createMcpServer, IMcpServerOptions, VARIABLES_URI } from "../../mcp/mcp-server";
import { BackTestJobService } from "../../services/back-test-job-service";
import { GroupService } from "../../services/group-service";
import { RunService } from "../../services/run-service";
import { StrategyService } from "../../services/strategy-service";
import { TransactionService } from "../../services/transaction-service";
import { VARIABLES } from "../../engine/variable-catalog";
import type { Mocked } from "vitest";

// Factories, not automocks: an automock loads the real module and everything it imports
// (database, providers, workers).
vi.mock("../../services/group-service", () => ({ GroupService: { list: vi.fn() } }));
vi.mock("../../services/strategy-service", () => ({ StrategyService: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() } }));
vi.mock("../../services/run-service", () => ({
  RunService: {
    listCurrent: vi.fn(),
    backTestResults: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    end: vi.fn(),
    getVars: vi.fn(),
    positions: vi.fn(),
  },
}));
vi.mock("../../services/transaction-service", () => ({ TransactionService: { list: vi.fn() } }));
vi.mock("../../services/back-test-job-service", () => ({
  BackTestJobService: { start: vi.fn(), get: vi.fn(), list: vi.fn() },
}));

const groups = GroupService as Mocked<typeof GroupService>;
const strategies = StrategyService as Mocked<typeof StrategyService>;
const runs = RunService as Mocked<typeof RunService>;
const transactions = TransactionService as Mocked<typeof TransactionService>;
const backTestJobs = BackTestJobService as Mocked<typeof BackTestJobService>;

const USER = 7;
let client: Client;

const connect = async (options?: IMcpServerOptions) => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(USER, "1.0.0", options).connect(serverSide);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
};

beforeEach(async () => {
  vi.clearAllMocks();
  await connect();
});

afterEach(() => client.close());

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as ToolResult;
const json = (result: ToolResult) => JSON.parse(result.content[0].text);

describe("MCP server", () => {
  it("lists the read-only tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_groups",
        "list_strategies",
        "list_runs",
        "list_back_test_results",
        "list_transactions",
        "describe_variables",
        "start_back_test",
        "get_back_test",
        "list_back_test_jobs",
        "list_positions",
      ]),
    );
    const writes = ["start_back_test", "create_strategy", "update_strategy", "delete_strategy"];
    for (const name of names.filter((n) => !writes.includes(n))) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
    for (const name of writes) expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(false);
  });

  it("list_groups returns the user's groups", async () => {
    groups.list.mockResolvedValue([{ id: 1, name: "Tech", symbols: ["AAPL"] }]);
    const result = await call("list_groups");
    expect(groups.list).toHaveBeenCalledWith(USER);
    expect(json(result)).toEqual([{ id: 1, name: "Tech", symbols: ["AAPL"] }]);
  });

  it("list_strategies returns the user's strategies", async () => {
    strategies.list.mockResolvedValue([{ id: 3, name: "Dip", description: "", period: 30, screeners: [] }]);
    expect(json(await call("list_strategies"))).toEqual([
      { id: 3, name: "Dip", description: "", period: 30, screeners: [] },
    ]);
    expect(strategies.list).toHaveBeenCalledWith(USER);
  });

  it("list_runs defaults to simulations and leaves out `loaded`", async () => {
    runs.listCurrent.mockResolvedValue([
      { id: 5, status: "active", loaded: false } as unknown as Awaited<ReturnType<typeof RunService.listCurrent>>[number],
    ]);
    const result = await call("list_runs");
    expect(runs.listCurrent).toHaveBeenCalledWith(USER);
    expect(json(result)).toEqual([{ id: 5, status: "active" }]);
  });

  it("list_back_test_results passes the group and strategies", async () => {
    runs.backTestResults.mockResolvedValue([]);
    await call("list_back_test_results", { groupId: 2, strategyIds: [3, 4] });
    expect(runs.backTestResults).toHaveBeenCalledWith(USER, 2, [3, 4]);
    await call("list_back_test_results", { groupId: 2 });
    expect(runs.backTestResults).toHaveBeenLastCalledWith(USER, 2, undefined);
  });

  it("list_transactions passes simulation run ids and since", async () => {
    transactions.list.mockResolvedValue([]);
    await call("list_transactions", { runIds: [9, 9, 10] });
    expect(transactions.list).toHaveBeenCalledWith(USER, "simulation", [9, 10], 0);
    await call("list_transactions", { runIds: [9], since: 1000 });
    expect(transactions.list).toHaveBeenLastCalledWith(USER, "simulation", [9], 1000);
  });

  it("rejects bad arguments before calling a service", async () => {
    const result = await call("list_back_test_results", { groupId: -1 });
    expect(result.isError).toBe(true);
    expect(runs.backTestResults).not.toHaveBeenCalled();
    expect((await call("list_transactions", { runIds: [] })).isError).toBe(true);
  });

  it("passes our own errors through", async () => {
    runs.backTestResults.mockRejectedValue(new Error404("group not found"));
    const result = await call("list_back_test_results", { groupId: 2 });
    expect(result).toMatchObject({ isError: true, content: [{ type: "text", text: "group not found" }] });
  });

  it("hides unexpected errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    groups.list.mockRejectedValue(new Error("ER_PARSE_ERROR near 'select * from user'"));
    const result = await call("list_groups");
    expect(result).toMatchObject({ isError: true, content: [{ text: "Internal server error" }] });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("serves the variable catalog as a resource and a tool", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain(VARIABLES_URI);
    const { contents } = await client.readResource({ uri: VARIABLES_URI });
    const catalog = JSON.parse((contents[0] as { text: string }).text);
    expect(catalog.variables.map((v: { varName: string }) => v.varName)).toEqual(VARIABLES.map((v) => v.varName));
    expect(json(await call("describe_variables"))).toEqual(catalog);
  });

  it("start_back_test starts a job for the user and returns its id", async () => {
    backTestJobs.start.mockResolvedValue({ jobId: "abc", status: "running" });
    const result = await call("start_back_test", { strategyIds: [4, 4, 6], groupId: 3, startTime: 100, endTime: 200 });
    expect(backTestJobs.start).toHaveBeenCalledWith(USER, { strategyIds: [4, 6], groupId: 3, startTime: 100, endTime: 200 });
    expect(json(result)).toEqual({ jobId: "abc", status: "running" });
  });

  it("start_back_test passes ownership errors through", async () => {
    backTestJobs.start.mockRejectedValue(new Error404("stock group not found"));
    const result = await call("start_back_test", { strategyIds: [4], groupId: 3, startTime: 100, endTime: 200 });
    expect(result).toMatchObject({ isError: true, content: [{ text: "stock group not found" }] });
  });

  it("get_back_test and list_back_test_jobs read the user's jobs", async () => {
    backTestJobs.get.mockReturnValue({ jobId: "abc", status: "done" } as never);
    expect(json(await call("get_back_test", { jobId: "abc" }))).toEqual({ jobId: "abc", status: "done" });
    expect(backTestJobs.get).toHaveBeenCalledWith(USER, "abc", false);
    await call("get_back_test", { jobId: "abc", includeTrades: true });
    expect(backTestJobs.get).toHaveBeenLastCalledWith(USER, "abc", true);

    backTestJobs.get.mockImplementation(() => {
      throw new Error404("back test job not found");
    });
    expect(await call("get_back_test", { jobId: "other" })).toMatchObject({ isError: true });

    backTestJobs.list.mockReturnValue([]);
    expect(json(await call("list_back_test_jobs"))).toEqual([]);
    expect(backTestJobs.list).toHaveBeenCalledWith(USER);
  });

  it("create_strategy saves the strategy for the user, with an empty description by default", async () => {
    strategies.create.mockResolvedValue({ id: 21 });
    const screeners = [{ buySellFilters: { enter: { filters: [], connectors: [] }, exit: { filters: [], connectors: [] } } }];
    const result = await call("create_strategy", { name: "Dip", period: 5, screeners });
    expect(strategies.create).toHaveBeenCalledWith(USER, { name: "Dip", description: "", period: 5, screeners });
    expect(json(result)).toEqual({ id: 21 });
    expect((await client.listTools()).tools.find((t) => t.name === "create_strategy")?.annotations?.readOnlyHint).toBe(false);
  });

  it("create_strategy passes validation errors through, and needs a name, a period and a screener", async () => {
    strategies.create.mockRejectedValue(new Error400("screeners[0].buySellFilters.enter.filters[0].operator: operator must be one of = == != > >= < <="));
    const result = await call("create_strategy", { name: "Dip", period: 5, screeners: [{}] });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("screeners[0]") }] });

    strategies.create.mockClear();
    expect((await call("create_strategy", { period: 5, screeners: [{}] })).isError).toBe(true);
    expect((await call("create_strategy", { name: "Dip", screeners: [{}] })).isError).toBe(true);
    expect((await call("create_strategy", { name: "Dip", period: 5, screeners: [] })).isError).toBe(true);
    expect(strategies.create).not.toHaveBeenCalled();
  });

  it("update_strategy replaces the user's strategy and says which one", async () => {
    strategies.update.mockResolvedValue({ id: 21, name: "Dip 2" } as never);
    const screeners = [{ buySellFilters: { enter: { filters: [], connectors: [] }, exit: { filters: [], connectors: [] } } }];
    const result = await call("update_strategy", { strategyId: 21, name: "Dip 2", period: 5, screeners });
    expect(strategies.update).toHaveBeenCalledWith(USER, 21, { name: "Dip 2", description: "", period: 5, screeners });
    expect(json(result)).toEqual({ id: 21, name: "Dip 2", updated: true });
    const tool = (await client.listTools()).tools.find((t) => t.name === "update_strategy");
    expect(tool?.annotations?.destructiveHint).toBe(true);
  });

  it("update_strategy passes the service's refusals through, and needs a strategy id", async () => {
    strategies.update.mockRejectedValue(new Error404("strategy not found"));
    const screeners = [{ buySellFilters: {} }];
    const result = await call("update_strategy", { strategyId: 99, name: "X", period: 5, screeners });
    expect(result).toMatchObject({ isError: true, content: [{ text: "strategy not found" }] });
    expect((await call("update_strategy", { name: "X", period: 5, screeners })).isError).toBe(true);
    expect(strategies.update).toHaveBeenCalledTimes(1);
  });

  it("delete_strategy deletes the user's strategy, and passes a refusal for one with history through", async () => {
    strategies.remove.mockResolvedValueOnce(undefined);
    expect(json(await call("delete_strategy", { strategyId: 21 }))).toEqual({ id: 21, deleted: true });
    expect(strategies.remove).toHaveBeenCalledWith(USER, [21]);

    strategies.remove.mockRejectedValueOnce(new Error409("Can't delete: strategy 22 has 1 run."));
    expect(await call("delete_strategy", { strategyId: 22 })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("Can't delete") }],
    });
    const tool = (await client.listTools()).tools.find((t) => t.name === "delete_strategy");
    expect(tool?.annotations?.destructiveHint).toBe(true);
  });

  it("list_positions gives a run's open positions, on either server", async () => {
    const held = { runId: 5, status: "active", positions: [{ symbol: "DVN", side: "long" }] };
    runs.positions.mockResolvedValue(held as never);
    expect(json(await call("list_positions", { runId: 5 }))).toEqual(held);
    expect(runs.positions).toHaveBeenCalledWith(USER, 5);
    runs.positions.mockRejectedValue(new Error404("simulation run not found"));
    expect(await call("list_positions", { runId: 6 })).toMatchObject({ isError: true });
    expect((await call("list_positions", { runId: 0 })).isError).toBe(true);
    expect(runs.positions).toHaveBeenCalledTimes(2);
  });

  it("has no run controls outside the web server, and says so", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of RUN_CONTROLS) expect(names).not.toContain(name);
    expect(client.getInstructions()).toContain("not start or control them");
  });
});

const RUN_CONTROLS = ["start_runs", "pause_run", "resume_run", "end_run", "get_run_vars"];
type CurrentRun = Awaited<ReturnType<typeof RunService.listCurrent>>[number];

describe("MCP server inside the web server (liveRuns)", () => {
  beforeEach(async () => {
    await client.close();
    await connect({ liveRuns: true });
  });

  it("adds the run controls, with hints for what each one changes", async () => {
    const { tools } = await client.listTools();
    const tool = (name: string) => tools.find((t) => t.name === name);
    for (const name of RUN_CONTROLS) expect(tool(name)).toBeDefined();
    for (const name of ["start_runs", "pause_run", "resume_run", "end_run"]) {
      expect(tool(name)?.annotations?.readOnlyHint).toBe(false);
    }
    expect(tool("end_run")?.annotations?.destructiveHint).toBe(true);
    expect(tool("pause_run")?.annotations?.destructiveHint).toBe(false);
    expect(tool("get_run_vars")?.annotations?.readOnlyHint).toBe(true);
    expect(client.getInstructions()).toContain("never place real orders");
  });

  it("list_runs keeps `loaded`", async () => {
    runs.listCurrent.mockResolvedValue([{ id: 5, status: "active", loaded: false } as unknown as CurrentRun]);
    expect(json(await call("list_runs"))).toEqual([{ id: 5, status: "active", loaded: false }]);
  });

  it("start_runs starts the user's strategies on the group, without alerts unless asked", async () => {
    runs.start.mockResolvedValue([{ id: 11 } as never]);
    const result = await call("start_runs", { strategyIds: [4, 4, 6], groupId: 3 });
    expect(runs.start).toHaveBeenCalledWith(USER, { strategyIds: [4, 6], groupId: 3, notifyOnEntry: false });
    expect(json(result)).toEqual({ runs: [{ id: 11 }] });
    await call("start_runs", { strategyIds: [4], groupId: 3, alerts: true });
    expect(runs.start).toHaveBeenLastCalledWith(USER, { strategyIds: [4], groupId: 3, notifyOnEntry: true });
  });

  it.each([
    ["pause_run", "pause", "paused"],
    ["resume_run", "resume", "active"],
    ["end_run", "end", "ended"],
  ] as const)("%s calls RunService.%s for the user's run", async (tool, method, status) => {
    runs[method].mockResolvedValue(undefined);
    expect(json(await call(tool, { runId: 12 }))).toEqual({ runId: 12, status });
    expect(runs[method]).toHaveBeenCalledWith(USER, 12);
  });

  it("passes the service's refusals through: someone else's run, a wrong state, a run that isn't loaded", async () => {
    runs.pause.mockRejectedValue(new Error404("simulation run not found"));
    expect(await call("pause_run", { runId: 12 })).toMatchObject({ isError: true, content: [{ text: "simulation run not found" }] });
    runs.resume.mockRejectedValue(new Error409("Run 12 isn't loaded on this server; end it and start it again"));
    expect(await call("resume_run", { runId: 12 })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("isn't loaded") }] });
  });

  it("rejects bad run ids and an empty strategy list before calling a service", async () => {
    expect((await call("end_run", { runId: 0 })).isError).toBe(true);
    expect((await call("pause_run", { runId: 1.5 })).isError).toBe(true);
    expect((await call("start_runs", { strategyIds: [], groupId: 3 })).isError).toBe(true);
    expect(runs.end).not.toHaveBeenCalled();
    expect(runs.pause).not.toHaveBeenCalled();
    expect(runs.start).not.toHaveBeenCalled();
  });

  it("get_run_vars returns the run's indicator values", async () => {
    runs.getVars.mockResolvedValue({ runId: 12, vars: { AAPL: {} } } as never);
    expect(json(await call("get_run_vars", { runId: 12 }))).toEqual({ runId: 12, vars: { AAPL: {} } });
    expect(runs.getVars).toHaveBeenCalledWith(USER, 12);
  });
});

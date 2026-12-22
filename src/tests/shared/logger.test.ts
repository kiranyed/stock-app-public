import { installLogging, jsonLine, logger, resetLogging } from "../../shared/logger";

const NOW = new Date("2026-12-22T15:30:00.000Z");
const parse = (line: string) => JSON.parse(line);

afterEach(() => {
  resetLogging();
  vi.restoreAllMocks();
});

describe("jsonLine", () => {
  it("writes time, level and the message, with a leading [tag] as the component", () => {
    expect(parse(jsonLine("info", ["[scheduler] tick took 1200 ms"], {}, NOW))).toEqual({
      time: "2026-12-22T15:30:00.000Z",
      level: "info",
      component: "scheduler",
      msg: "tick took 1200 ms",
    });
  });

  it("formats the arguments the way console does, on one line", () => {
    const line = jsonLine("warn", ["[restore] ended runs", [1, 2], { group: { id: 3, name: "Tech" } }], {}, NOW);
    expect(line).not.toContain("\n");
    expect(parse(line).msg).toBe("ended runs [ 1, 2 ] { group: { id: 3, name: 'Tech' } }");
  });

  it("puts an Error in `error`, with its stack, instead of in the message", () => {
    const err = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const line = parse(jsonLine("error", ["[mcp] tool failed:", err], {}, NOW));
    expect(line.msg).toBe("tool failed:");
    expect(line.error).toMatchObject({ name: "Error", message: "connect ECONNREFUSED", code: "ECONNREFUSED" });
    expect(line.error.stack).toContain("connect ECONNREFUSED");
    expect(parse(jsonLine("error", [err], {}, NOW)).msg).toBe("connect ECONNREFUSED");
  });

  it("adds the caller's fields, and keeps a line whose fields can't be serialized", () => {
    expect(parse(jsonLine("info", ["[run] bought AAPL"], { runId: 5 }, NOW))).toMatchObject({ component: "run", msg: "bought AAPL", runId: 5 });
    const odd = parse(jsonLine("info", ["big"], { n: BigInt(1) }, NOW));
    expect(odd).toMatchObject({ level: "info", msg: "big" });
    expect(odd.fields).toContain("1n");
  });

  it("leaves a message without a tag alone", () => {
    const line = parse(jsonLine("info", ["Server started on http://127.0.0.1:3001"], {}, NOW));
    expect(line.component).toBeUndefined();
    expect(line.msg).toBe("Server started on http://127.0.0.1:3001");
  });
});

describe("installLogging", () => {
  it("json: console writes JSON lines, debug and info to stdout, warn and error to stderr", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    installLogging("json");
    console.log("[a] one");
    console.info("two");
    console.debug("three");
    console.warn("[b] four");
    console.error("five", new Error("boom"));
    const lines = (spy: typeof out) => spy.mock.calls.map(([chunk]) => parse(String(chunk)));
    expect(lines(out).map((l) => [l.level, l.msg])).toEqual([
      ["info", "one"],
      ["info", "two"],
      ["debug", "three"],
    ]);
    expect(lines(err).map((l) => [l.level, l.msg])).toEqual([
      ["warn", "four"],
      ["error", "five"],
    ]);
    expect(lines(err)[1].error.message).toBe("boom");
  });

  it("text: leaves console alone, and logger adds its fields to the line", () => {
    const original = console.log;
    installLogging("text");
    expect(console.log).toBe(original);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logger.info("[run] bought AAPL", { runId: 5 });
    expect(log).toHaveBeenCalledWith("[run] bought AAPL (runId=5)");
  });

  it("json: logger writes its fields as JSON", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    installLogging("json");
    logger.info("[run] sold AAPL", { runId: 5 });
    expect(parse(String(out.mock.calls[0][0]))).toMatchObject({ level: "info", component: "run", msg: "sold AAPL", runId: 5 });
  });
});

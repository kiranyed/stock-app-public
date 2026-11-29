// Groups saved before symbols were checked can hold symbols that fail isSymbol. Every run drops
// them once, where it starts, so all providers get the same symbols and one warning says so.
import { BackTest } from "../../back-testing/back-test";
import { BackTestService } from "../../run/back-test-service";
import { PeriodType } from "../../shared/constants";
import { ICandle } from "../../types/back-test-types";
import { IFetchedCandles } from "../../providers/market-data-provider";
import { NoValidSymbolsError } from "../../shared/symbols";
import { etTime, strategy, walkCandles, weekdays } from "../golden/golden-harness";

const asked: string[][] = [];
const days = weekdays("2025-06-02", 30);
const candlesFor = (symbol: string): ICandle[] =>
  walkCandles(
    days.map((d) => etTime(d, "15:59")),
    [...symbol].reduce((sum, c) => sum + c.charCodeAt(0), 0),
  );

// The provider every BackTestHelper gets: records what it's asked for, and has candles for
// every symbol, the bad ones included, so a bad symbol that got through would trade.
vi.mock("../../providers/market-data", () => ({
  createMarketDataProvider: () => ({
    getCandles: async (_period: PeriodType, symbols: string[]): Promise<IFetchedCandles[]> => {
      asked.push([...symbols]);
      return symbols.map((symbol) => ({ symbol, empty: false, candles: candlesFor(symbol) }));
    },
  }),
}));

const ALWAYS = { varName: "price", operator: ">", compareVal: "0" };
const config = () => ({ startTime: etTime(days[0], "09:30"), endTime: etTime(days[days.length - 1], "16:00") });
const backTest = (symbols: string[]) =>
  BackTestService.runBackTests(
    [new BackTest(strategy(PeriodType.DAY, [ALWAYS], [ALWAYS]))],
    { id: 9, name: "Old", symbols },
    config(),
  );

beforeEach(() => {
  asked.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("a back test on a stored group with symbols that fail the check", () => {
  const BAD = ["../../v3/x", "BRK/B", "AAPL\nMSFT", `${"Z".repeat(30)}/`];

  it("never asks the provider for them, and warns once naming them", async () => {
    await backTest(["AAPL", ...BAD, " MSFT "]);

    expect(asked).toEqual([["AAPL", "MSFT"]]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    const [message] = (console.warn as unknown as { mock: { calls: string[][] } }).mock.calls[0];
    expect(message).toBe(
      '[symbols] back test on group 9: skipping 4 symbols that aren\'t valid ("../../v3/x", "BRK/B", "AAPL\\nMSFT", ' +
        `"${"Z".repeat(20)}…"). Edit the group to fix them.`,
    );
  });

  it("gives the same results as the group without them", async () => {
    const withBad = await backTest(["AAPL", ...BAD, "MSFT"]);
    const clean = await backTest(["AAPL", "MSFT"]);
    expect(withBad).toEqual(clean);
    expect(JSON.stringify(clean)).toMatch(/AAPL/);
  });

  it("changes nothing for a group whose symbols are all valid", async () => {
    await backTest(["AAPL", "MSFT", "AAPL"]);
    expect(asked).toEqual([["AAPL", "MSFT", "AAPL"]]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("refuses (400) when none is valid, in the worker as well, instead of running an empty group", async () => {
    const err = await backTest(BAD).catch((e) => e);
    expect(err).toBeInstanceOf(NoValidSymbolsError);
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/^group 9 has no valid symbols: "\.\.\/\.\.\/v3\/x", "BRK\/B"/);
    expect(asked).toEqual([]);
  });
});

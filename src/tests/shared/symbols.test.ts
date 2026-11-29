import { describeSymbols, invalidSymbols, isSymbol, usableSymbols } from "../../shared/symbols";

describe("isSymbol", () => {
  it.each([
    "AAPL",
    "A",
    "aapl",
    "BRK.B",
    "BF-B",
    "BACpK",
    "XYZ.WS.A",
    "$SPX",
    "I:SPX",
    "X:BTCUSD",
    "C:EURUSD",
    "ABCDEFGHIJKLMNO",
  ])("accepts %s", (symbol) => {
    expect(isSymbol(symbol)).toBe(true);
  });

  it.each([
    "",
    " AAPL",
    "AA PL",
    "../../v3/x",
    "..",
    ".",
    "AAPL/../MSFT",
    "BRK/B",
    "/ES",
    "AAPL?x=1",
    "AAPL#x",
    "AAPL%2F",
    "AAPL\\x",
    ".AAPL",
    "AAPL.",
    "BRK..B",
    "A-.B",
    "$",
    "I:",
    "$$SPX",
    "IX:SPX",
    "I:SPX:Y",
    "$I:SPX",
    "ABCDEFGHIJKLMNOP",
    "AAPL\n",
    "ÄAPL",
  ])("refuses %j", (symbol) => {
    expect(isSymbol(symbol)).toBe(false);
  });

  it("refuses anything that isn't a string", () => {
    for (const value of [undefined, null, 3, ["AAPL"], { symbol: "AAPL" }]) {
      expect(isSymbol(value)).toBe(false);
    }
  });
});

describe("invalidSymbols", () => {
  it("lists each bad entry once, in order", () => {
    expect(invalidSymbols(["AAPL", "a/b", "MSFT", "x y", "a/b"])).toEqual(["a/b", "x y"]);
    expect(invalidSymbols(["AAPL", "BRK.B"])).toEqual([]);
  });
});

describe("describeSymbols", () => {
  it("quotes up to 10, cuts each to 20 characters, and counts the rest", () => {
    expect(describeSymbols(["a/b"])).toBe('"a/b"');
    expect(describeSymbols(["AAPL\nMSFT", `${"Y".repeat(25)}/`])).toBe(`"AAPL\\nMSFT", "${"Y".repeat(20)}…"`);
    const many = Array.from({ length: 13 }, (_, i) => `x/${i}`);
    expect(describeSymbols(many)).toBe(`${many.slice(0, 10).map((s) => `"${s}"`).join(", ")} and 3 more`);
  });
});

describe("usableSymbols", () => {
  beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it("passes valid symbols through trimmed, in order, duplicates included, without a warning", () => {
    expect(usableSymbols([" AAPL", "MSFT ", "AAPL", "BRK.B"], "test")).toEqual(["AAPL", "MSFT", "AAPL", "BRK.B"]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("drops the rest with one warning naming them", () => {
    expect(usableSymbols(["AAPL", "a/b", "x y", "a/b", "MSFT"], "back test on group 3")).toEqual(["AAPL", "MSFT"]);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[symbols] back test on group 3: skipping 2 symbols that aren\'t valid ("a/b", "x y"). Edit the group to fix them.',
    );
    usableSymbols(["../x"], "runs 5 on group 3");
    expect(console.warn).toHaveBeenLastCalledWith(
      '[symbols] runs 5 on group 3: skipping a symbol that isn\'t valid ("../x"). Edit the group to fix it.',
    );
  });
});

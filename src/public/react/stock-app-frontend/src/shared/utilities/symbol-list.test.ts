import { parseSymbolList } from "./symbol-list";

describe("parseSymbolList", () => {
  it("splits a comma-separated file", () => {
    expect(parseSymbolList("AAPL,MSFT, NVDA ,")).toEqual(["AAPL", "MSFT", "NVDA"]);
  });

  it("splits a file with one symbol per line, Windows or Unix line breaks", () => {
    expect(parseSymbolList("AAPL\nMSFT\r\nNVDA\n\n")).toEqual(["AAPL", "MSFT", "NVDA"]);
  });

  it("splits on spaces and tabs, and mixed separators", () => {
    expect(parseSymbolList("AAPL MSFT\tNVDA,\nBRK.B")).toEqual(["AAPL", "MSFT", "NVDA", "BRK.B"]);
  });

  it("splits chips that hold more than one symbol, keeping order", () => {
    expect(parseSymbolList(["AAPL", "MSFT\nNVDA", " TSLA "])).toEqual(["AAPL", "MSFT", "NVDA", "TSLA"]);
  });

  it("gives nothing for blank text", () => {
    expect(parseSymbolList(" \n,\r\n ")).toEqual([]);
    expect(parseSymbolList([])).toEqual([]);
  });
});

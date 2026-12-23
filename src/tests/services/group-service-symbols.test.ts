import Error400 from "../../errors/error-400";
import { GroupService } from "../../services/group-service";
import StockGroupRepository from "../../shared/services/repos/stock-group-repository";
import type { Mocked } from "vitest";

vi.mock("../../shared/services/repos/stock-group-repository");
vi.mock("../../shared/services/repos/run-repository");
vi.mock("../../services/run-service", () => ({ RunService: { reloadGroup: vi.fn() } }));

const repo = StockGroupRepository as Mocked<typeof StockGroupRepository>;

beforeEach(() => {
  vi.clearAllMocks();
  repo.createGroup.mockResolvedValue(12);
  repo.updateGroup.mockResolvedValue(1);
  repo.getOwnedGroup.mockResolvedValue([{ id: 3, name: "Mixed", symbols: "[]", user_id: 7 }] as never);
});

describe("GroupService symbol check", () => {
  it("saves symbols in every accepted form, trimmed", async () => {
    const symbols = [" AAPL ", "brk.b", "BF-B", "$SPX", "I:SPX", "X:BTCUSD"];
    const cleaned = ["AAPL", "brk.b", "BF-B", "$SPX", "I:SPX", "X:BTCUSD"];
    await expect(GroupService.create(7, { name: "Mixed", symbols })).resolves.toEqual({
      id: 12,
      name: "Mixed",
      symbols: cleaned,
    });
    expect(repo.createGroup).toHaveBeenCalledWith("Mixed", cleaned, 7);
    await GroupService.update(7, 3, { name: "Mixed", symbols });
    expect(repo.updateGroup).toHaveBeenCalledWith(3, 7, "Mixed", cleaned);
  });

  it("refuses an entry holding a line break instead of joining it into one symbol", async () => {
    for (const bad of ["AAPL\nMSFT", "AAPL\r\nMSFT", " AAPL\nMSFT\n"]) {
      const err = await GroupService.create(7, { name: "Bad", symbols: [bad] }).catch((e) => e);
      expect(err).toBeInstanceOf(Error400);
      expect(err.message).toContain(`Not a valid symbol: ${JSON.stringify(bad.trim())}`);
    }
    expect(repo.createGroup).not.toHaveBeenCalled();
    // a line break at either end is still trimmed
    await GroupService.create(7, { name: "Ok", symbols: ["AAPL\r\n", "\nMSFT"] });
    expect(repo.createGroup).toHaveBeenCalledWith("Ok", ["AAPL", "MSFT"], 7);
  });

  it.each(["../../v3/x", "AAPL/../MSFT", "BRK/B", "/ES", "AA PL", "AAPL?apiKey=x", "AAPL%2F", ".."])(
    "refuses %j with a 400 that names it, on create and update, and saves nothing",
    async (bad) => {
      const input = { name: "Bad", symbols: ["AAPL", bad] };
      for (const save of [() => GroupService.create(7, input), () => GroupService.update(7, 3, input)]) {
        const err = await save().catch((e) => e);
        expect(err).toBeInstanceOf(Error400);
        expect(err.message).toContain(`Not a valid symbol: ${JSON.stringify(bad)}`);
        expect(err.message).not.toContain('"AAPL"');
      }
      expect(repo.createGroup).not.toHaveBeenCalled();
      expect(repo.updateGroup).not.toHaveBeenCalled();
    },
  );

  it("names up to 10 bad symbols, shortened, and counts the rest", async () => {
    const bad = Array.from({ length: 12 }, (_, i) => `x/${i}`);
    const err = await GroupService.create(7, { name: "Bad", symbols: [...bad, "Y".repeat(40) + "/"] }).catch((e) => e);
    expect(err).toBeInstanceOf(Error400);
    expect(err.message).toMatch(/^Not valid symbols: "x\/0", "x\/1", .*"x\/9" and 3 more\. A symbol is /);
    expect(err.message).not.toContain("x/10");
  });

  it("still reads a stored group whose symbols fail the check", async () => {
    repo.getOwnedGroup.mockResolvedValue([{ id: 3, name: "Old", symbols: '["AAPL","BRK/B","a b"]', user_id: 7 }] as never);
    await expect(GroupService.get(7, 3)).resolves.toEqual({ id: 3, name: "Old", symbols: ["AAPL", "BRK/B", "a b"] });
  });
});

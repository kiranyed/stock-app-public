import Error400 from "../../errors/error-400";
import Error404 from "../../errors/error-404";
import Error409 from "../../errors/error-409";
import { GroupService, parseSymbols } from "../../services/group-service";
import { parseId } from "../../services/parse";
import StockGroupRepository from "../../shared/services/repos/stock-group-repository";
import RunRepository from "../../shared/services/repos/run-repository";
import { RunService } from "../../services/run-service";
import type { Mocked } from "vitest";

vi.mock("../../shared/services/repos/stock-group-repository");
vi.mock("../../shared/services/repos/run-repository");
vi.mock("../../services/run-service", () => ({ RunService: { reloadGroup: vi.fn() } }));

const repo = StockGroupRepository as Mocked<typeof StockGroupRepository>;
const row = (id: number, symbols: unknown) =>
  ({ id, name: `G${id}`, symbols, user_id: 7 }) as never;

beforeEach(() => vi.clearAllMocks());

describe("GroupService", () => {
  it("lists the user's groups, reading every way symbols have been stored", async () => {
    repo.getAllStockGroups.mockResolvedValue([row(1, '["AAPL","MSFT"]'), row(2, ["TSLA"]), row(3, "NVDA"), row(4, "")]);
    await expect(GroupService.list(7)).resolves.toEqual([
      { id: 1, name: "G1", symbols: ["AAPL", "MSFT"] },
      { id: 2, name: "G2", symbols: ["TSLA"] },
      { id: 3, name: "G3", symbols: ["NVDA"] },
      { id: 4, name: "G4", symbols: [] },
    ]);
    expect(repo.getAllStockGroups).toHaveBeenCalledWith(7);
  });

  it("creates a group with cleaned-up symbols", async () => {
    repo.createGroup.mockResolvedValue(12);
    await expect(GroupService.create(7, { name: "Big Tech", symbols: [" AAPL\r\n", "MSFT", " "] })).resolves.toEqual({
      id: 12,
      name: "Big Tech",
      symbols: ["AAPL", "MSFT"],
    });
    expect(repo.createGroup).toHaveBeenCalledWith("Big Tech", ["AAPL", "MSFT"], 7);
  });

  it.each([
    [{ name: "bad;name", symbols: [] }, /alphanumeric/],
    [{ name: 5, symbols: [] }, /alphanumeric/],
    [{ name: "ok", symbols: "AAPL" }, /array/],
    [{ name: "ok", symbols: ["AAPL", 3] }, /string/],
  ])("rejects bad input %j", async (input, message) => {
    await expect(GroupService.create(7, input)).rejects.toThrow(message);
    await expect(GroupService.create(7, input)).rejects.toBeInstanceOf(Error400);
    expect(repo.createGroup).not.toHaveBeenCalled();
  });

  it("updates only the user's own group, and says 404 otherwise", async () => {
    repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A"]')]).mockResolvedValueOnce([]);
    repo.updateGroup.mockResolvedValueOnce(1);
    await expect(GroupService.update(7, 3, { name: "New", symbols: ["A"] })).resolves.toEqual({
      id: 3,
      name: "New",
      symbols: ["A"],
    });
    expect(repo.getOwnedGroup).toHaveBeenCalledWith(3, 7);
    expect(repo.updateGroup).toHaveBeenCalledWith(3, 7, "New", ["A"]);
    await expect(GroupService.update(7, 4, { name: "New", symbols: ["A"] })).rejects.toBeInstanceOf(Error404);
    expect(repo.updateGroup).toHaveBeenCalledTimes(1);
  });

  it("is a 404 when the group goes between the read and the update", async () => {
    repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A"]')]);
    repo.updateGroup.mockResolvedValueOnce(0);
    await expect(GroupService.update(7, 3, { name: "New", symbols: ["B"] })).rejects.toBeInstanceOf(Error404);
    expect(RunService.reloadGroup).not.toHaveBeenCalled();
  });

  describe("live runs on an edited group", () => {
    const runs = RunRepository as Mocked<typeof RunRepository>;
    beforeEach(() => repo.updateGroup.mockResolvedValue(1));

    it.each([
      ["a symbol added", ["A", "B", "C"]],
      ["a symbol removed", ["A"]],
      ["a symbol's case changed", ["A", "b"]],
    ])("reloads them when the symbols change: %s", async (_, symbols) => {
      repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A","B"]')]);
      await GroupService.update(7, 3, { name: "G3", symbols });
      expect(RunService.reloadGroup).toHaveBeenCalledWith(3);
    });

    it.each([
      ["only the name changed", "Renamed", ["A", "B"]],
      ["the same symbols reordered or padded", "G3", [" B ", "A"]],
    ])("leaves them alone when %s", async (_, name, symbols) => {
      repo.getOwnedGroup.mockResolvedValueOnce([row(3, ["A", "B"])]);
      await GroupService.update(7, 3, { name, symbols });
      expect(RunService.reloadGroup).not.toHaveBeenCalled();
    });

    it("refuses to empty a group that has runs, and saves nothing", async () => {
      repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A"]')]);
      runs.getCurrentRunsOnGroup.mockResolvedValueOnce([{ id: 9 }] as never);
      await expect(GroupService.update(7, 3, { name: "G3", symbols: [] })).rejects.toBeInstanceOf(Error409);
      expect(repo.updateGroup).not.toHaveBeenCalled();
      expect(RunService.reloadGroup).not.toHaveBeenCalled();
    });

    it("lets a group without runs be emptied", async () => {
      repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A"]')]);
      runs.getCurrentRunsOnGroup.mockResolvedValueOnce([]);
      await expect(GroupService.update(7, 3, { name: "G3", symbols: [] })).resolves.toMatchObject({ symbols: [] });
      expect(repo.updateGroup).toHaveBeenCalledWith(3, 7, "G3", []);
    });
  });

  it("gets a group only for its owner", async () => {
    repo.getOwnedGroup.mockResolvedValueOnce([row(3, '["A"]')]).mockResolvedValueOnce([]);
    await expect(GroupService.get(7, 3)).resolves.toEqual({ id: 3, name: "G3", symbols: ["A"] });
    await expect(GroupService.get(7, 4)).rejects.toBeInstanceOf(Error404);
  });

  it("refuses (409) to delete a group with runs or saved back tests, says why, and deletes none", async () => {
    repo.getOwnedIds.mockResolvedValueOnce([3, 4]);
    repo.getHistoryCounts.mockResolvedValueOnce([
      { id: 3, name: "Tech", runs: 1, backtests: 0 },
      { id: 4, name: "Other", runs: 0, backtests: 0 },
    ]);
    const err = await GroupService.remove(7, [3, 4]).catch((e) => e);
    expect(err).toBeInstanceOf(Error409);
    expect(err.message).toBe(
      'Can\'t delete: "Tech" has 1 run. ' +
        "Run history and back-test results are kept, so a group that has any can't be deleted. Nothing was deleted.",
    );
    expect(repo.deleteGroups).not.toHaveBeenCalled();

    repo.getOwnedIds.mockResolvedValueOnce([4]);
    repo.getHistoryCounts.mockResolvedValueOnce([{ id: 4, name: "Other", runs: 0, backtests: 0 }]);
    repo.deleteGroups.mockRejectedValueOnce(Object.assign(new Error("fk"), { code: "ER_ROW_IS_REFERENCED_2" }));
    await expect(GroupService.remove(7, [4])).rejects.toThrow(/group now has run history/);
  });

  it("deletes all requested groups or none", async () => {
    repo.getOwnedIds.mockResolvedValueOnce([3, 4]);
    repo.getHistoryCounts.mockResolvedValueOnce([]);
    await GroupService.remove(7, [3, 4, 3]);
    expect(repo.getHistoryCounts).toHaveBeenCalledWith([3, 4], 7);
    expect(repo.deleteGroups).toHaveBeenCalledWith([3, 4], 7);

    repo.deleteGroups.mockClear();
    repo.getOwnedIds.mockResolvedValueOnce([3]);
    await expect(GroupService.remove(7, [3, 99])).rejects.toBeInstanceOf(Error404);
    expect(repo.deleteGroups).not.toHaveBeenCalled();

    await expect(GroupService.remove(7, [])).rejects.toBeInstanceOf(Error400);
  });
});

describe("parseId and parseSymbols", () => {
  it("accepts positive integers only", () => {
    expect(parseId("12")).toBe(12);
    expect(parseId(5)).toBe(5);
    for (const bad of ["0", "-1", "1.5", "1 or 1=1", "", undefined, null]) {
      expect(() => parseId(bad)).toThrow(Error400);
    }
  });

  it("keeps a bare string that isn't JSON", () => {
    expect(parseSymbols("[not json")).toEqual(["[not json"]);
    expect(parseSymbols(undefined)).toEqual([]);
  });
});

import Error400 from "../errors/error-400";
import Error404 from "../errors/error-404";
import Error409 from "../errors/error-409";
import RunRepository from "../shared/services/repos/run-repository";
import StockGroupRepository from "../shared/services/repos/stock-group-repository";
import { SYMBOL_FORMAT, describeSymbols, invalidSymbols } from "../shared/symbols";
import { IStockGroup, IStockGroupEntity } from "../types/entity-types";
import { deleteUnlessReferenced, refuseIfHistory } from "./run-history";
import { RunService } from "./run-service";

/** What a caller sends to create or change a group. */
export interface IGroupInput {
  name: unknown;
  symbols: unknown;
}

/** Stock groups, always on behalf of one user. REST routes and MCP tools both call this. */
export class GroupService {
  static listNames(userId: number): Promise<{ id: number; name: string }[]> {
    return StockGroupRepository.getAllStockGroupNames(userId).then((rows) =>
      rows.map(({ id, name }) => ({ id, name })),
    );
  }

  static async list(userId: number): Promise<IStockGroup[]> {
    return (await StockGroupRepository.getAllStockGroups(userId)).map(toGroup);
  }

  /** The group, or 404 if it doesn't exist or belongs to someone else. */
  static async get(userId: number, id: number): Promise<IStockGroup> {
    const [row] = await StockGroupRepository.getOwnedGroup(id, userId);
    if (!row) throw new Error404("group not found");
    return toGroup(row);
  }

  static async create(userId: number, input: IGroupInput): Promise<IStockGroup> {
    const { name, symbols } = validate(input);
    const id = await StockGroupRepository.createGroup(name, symbols, userId);
    return { id, name, symbols };
  }

  /**
   * Saves the group. When its symbols change, its live runs are reloaded with the new ones
   * (RunService.reloadGroup) in the background, so the reply doesn't wait for their warm-up.
   * Emptying a group that has active or paused runs is refused: they'd have nothing to run on.
   */
  static async update(userId: number, id: number, input: IGroupInput): Promise<IStockGroup> {
    const { name, symbols } = validate(input);
    const [before] = await StockGroupRepository.getOwnedGroup(id, userId);
    if (!before) throw new Error404("group not found");
    const changed = !sameSymbols(parseSymbols(before.symbols), symbols);
    if (changed && !symbols.length && (await RunRepository.getCurrentRunsOnGroup(id)).length) {
      throw new Error409("This group has active or paused runs, so it needs at least one symbol. End those runs first.");
    }
    const matched = await StockGroupRepository.updateGroup(id, userId, name, symbols);
    if (!matched) throw new Error404("group not found");
    if (changed) void RunService.reloadGroup(id);
    return { id, name, symbols };
  }

  /**
   * Deletes all of `ids`, or nothing: 404 if any is missing or belongs to someone else,
   * 409 if any has runs or saved back-test results (that history is kept).
   */
  static async remove(userId: number, ids: number[]): Promise<void> {
    const unique = [...new Set(ids)];
    if (!unique.length) throw new Error400("Must pass an id or multiple ids of stock groups to delete");
    const owned = await StockGroupRepository.getOwnedIds(unique, userId);
    if (owned.length !== unique.length) throw new Error404("group not found");
    refuseIfHistory("group", await StockGroupRepository.getHistoryCounts(unique, userId));
    await deleteUnlessReferenced("group", () => StockGroupRepository.deleteGroups(unique, userId));
  }
}

/**
 * The group's name and its trimmed symbols, or Error400 naming what's wrong. An entry is one
 * symbol: one holding a line break or a space ("AAPL\nMSFT") is refused, not joined or split.
 */
const validate = ({ name, symbols }: IGroupInput): { name: string; symbols: string[] } => {
  if (typeof name !== "string" || !name.match(/^[a-zA-Z0-9 ]+$/)) {
    throw new Error400("name must consist of alphanumeric characters");
  }
  if (!Array.isArray(symbols)) {
    throw new Error400("symbols must be an array");
  }
  if (!symbols.every((symbol) => typeof symbol === "string")) {
    throw new Error400("every symbol must be a string");
  }
  const cleaned = symbols.map((s: string) => s.trim()).filter(Boolean);
  const bad = invalidSymbols(cleaned);
  if (bad.length) {
    throw new Error400(
      `${bad.length === 1 ? "Not a valid symbol" : "Not valid symbols"}: ${describeSymbols(bad)}. A symbol is ${SYMBOL_FORMAT}.`,
    );
  }
  return { name, symbols: cleaned };
};

/** Whether two symbol lists hold the same symbols, in any order. Case counts: runs key positions by the symbol as stored. */
const sameSymbols = (a: string[], b: string[]) => {
  const norm = (list: string[]) => JSON.stringify([...new Set(list.map((x) => x.trim()))].sort());
  return norm(a) === norm(b);
};

/** Older rows store symbols as a JSON string, a bare string, or JSON already parsed by the driver. */
export const parseSymbols = (symbols: unknown): string[] => {
  if (Array.isArray(symbols)) return symbols.map(String);
  if (typeof symbols !== "string") return [];
  const trimmed = symbols.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
  } catch {
    return [trimmed];
  }
};

const toGroup = (row: IStockGroupEntity): IStockGroup => ({
  id: row.id,
  name: row.name,
  symbols: parseSymbols(row.symbols),
});

import Error400 from "../errors/error-400";

/**
 * The one symbol format the app accepts, checked where symbols come in (saving a stock group)
 * and again by any client that puts a symbol into a URL path (Massive).
 *
 * - Letters and digits, optionally joined by single `.` or `-`: `AAPL`, `BRK.B`, `BF-B`,
 *   Massive's `BACpK`. Lower case is kept as typed.
 * - An optional leading `$` (Schwab's index symbols, `$SPX`) or one letter and a colon
 *   (Massive's market prefixes: `I:SPX`, `X:BTCUSD`, `C:EURUSD`).
 * - At most 15 characters.
 *
 * Every allowed character may appear unencoded in a URL path segment (RFC 3986 `pchar`), and a
 * symbol always starts with a letter, a digit, `$` or a prefix, so it can never be `.` or `..`.
 * Anything that could change a path (`/`, `\`, `%`, `?`, `#`, spaces) is refused. That also
 * leaves out futures (`/ES`) and options, which the app's equity sessions don't support.
 */
const SYMBOL_PATTERN = /^(?:\$|[A-Za-z]:)?[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*$/;
const MAX_SYMBOL_LENGTH = 15;

/** What a valid symbol looks like, for error messages. */
export const SYMBOL_FORMAT =
  "letters and digits, optionally joined by . or - (BRK.B), with an optional $ or one-letter prefix (I:SPX), up to 15 characters";

export const isSymbol = (value: unknown): value is string =>
  typeof value === "string" && value.length <= MAX_SYMBOL_LENGTH && SYMBOL_PATTERN.test(value);

/** The entries of `symbols` that aren't valid symbols, in order, without repeats. */
export const invalidSymbols = <T>(symbols: readonly T[]): T[] => [
  ...new Set(symbols.filter((symbol) => !isSymbol(symbol))),
];

/** How many bad symbols a message names, and how much of each it shows. */
const MAX_NAMED = 10;
const MAX_SHOWN_LENGTH = 20;

/** Bad symbols for a message: up to 10, quoted, each cut to 20 characters, then how many more. */
export const describeSymbols = (bad: readonly string[]): string => {
  const shown = bad
    .slice(0, MAX_NAMED)
    .map((s) => JSON.stringify(s.length > MAX_SHOWN_LENGTH ? `${s.slice(0, MAX_SHOWN_LENGTH)}…` : s));
  const more = bad.length > MAX_NAMED ? ` and ${bad.length - MAX_NAMED} more` : "";
  return `${shown.join(", ")}${more}`;
};

/**
 * A stored group's symbols, trimmed, without the ones that fail `isSymbol` (groups saved before
 * symbols were checked can hold them). Called once where a run starts, so every provider gets
 * the same symbols; one warning names what was skipped. Valid symbols pass through unchanged,
 * duplicates and order included.
 */
export const usableSymbols = (symbols: readonly string[], what: string): string[] => {
  const trimmed = symbols.map((s) => s.trim());
  const bad = invalidSymbols(trimmed);
  if (bad.length) {
    console.warn(
      `[symbols] ${what}: skipping ${bad.length === 1 ? "a symbol that isn't valid" : `${bad.length} symbols that aren't valid`} ` +
        `(${describeSymbols(bad)}). Edit the group to fix ${bad.length === 1 ? "it" : "them"}.`,
    );
  }
  return trimmed.filter(isSymbol);
};

/** 400: a group with nothing a run could use, so it isn't run as an empty group. */
export class NoValidSymbolsError extends Error400 {
  constructor(groupId: number, bad: readonly string[]) {
    super(bad.length ? `group ${groupId} has no valid symbols: ${describeSymbols(bad)}` : `group ${groupId} has no symbols`);
  }
}

/**
 * Throws NoValidSymbolsError unless at least one of the group's symbols passes `isSymbol` (after
 * trimming). Checked when a back test, analysis, variable check or live run is set up, before
 * anything is stored or started, and again where runs start, as a backstop.
 */
export const requireValidSymbols = (group: { id: number; symbols: readonly string[] }): void => {
  const trimmed = group.symbols.map((s) => s.trim());
  if (trimmed.some(isSymbol)) return;
  throw new NoValidSymbolsError(group.id, invalidSymbols(trimmed.filter(Boolean)));
};

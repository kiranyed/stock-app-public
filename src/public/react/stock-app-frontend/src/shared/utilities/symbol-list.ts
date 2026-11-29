/**
 * Symbols from typed, pasted or uploaded text: split on commas, spaces and line breaks, blanks
 * dropped, so a file with one symbol per line works as well as a comma-separated one. The
 * server checks each symbol's format and names any it refuses.
 */
export const parseSymbolList = (text: string | readonly string[]): string[] =>
  (typeof text === "string" ? [text] : text).flatMap((part) => part.split(/[,\s]+/)).filter(Boolean);

import { formatWithOptions, InspectOptions } from "util";

/**
 * Where log lines go and in what form (`LOG_FORMAT`, read through settings):
 * - `text`: what `console` writes, as before. For a person reading a terminal.
 * - `json`: one JSON object per line, for a host that collects stdout and stderr (Docker, a log
 *   service): `{"time":"…","level":"info","component":"scheduler","msg":"…", …fields}`.
 * debug and info go to stdout, warn and error to stderr, the same as `console`.
 */
export type LogFormat = "text" | "json";
export const LOG_FORMATS: readonly LogFormat[] = ["text", "json"];

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

/** `[scheduler] …`, `[mcp] …`: the tag most log lines already start with. */
const TAG = /^\[([A-Za-z][\w .:/-]{0,39})\]\s*/;
/** One line, whatever is inspected: a JSON log line must not span lines. */
const INSPECT: InspectOptions = { breakLength: Infinity, compact: true, depth: 4 };

let format: LogFormat = "text";
let installed = false;
const original = {
  debug: console.debug,
  info: console.info,
  log: console.log,
  warn: console.warn,
  error: console.error,
};

const asError = (value: unknown): { name?: string; message: string; stack?: string; code?: unknown } | undefined => {
  if (value instanceof Error) {
    const { name, message, stack } = value;
    const code = (value as { code?: unknown }).code;
    return { name, message, stack, ...(code !== undefined ? { code } : {}) };
  }
  return undefined;
};

/**
 * The JSON line for one `console` call or `logger` call. The message is the arguments formatted
 * the way `console` would, on one line; a leading `[tag]` becomes `component`, and an Error
 * becomes `error` (name, message, stack) instead of a multi-line stack in the message.
 * Exported for tests.
 */
export const jsonLine = (level: LogLevel, args: unknown[], fields: LogFields = {}, now = new Date()): string => {
  const errors: ReturnType<typeof asError>[] = [];
  const rest = args.filter((arg) => {
    const error = asError(arg);
    if (error) errors.push(error);
    return !error;
  });
  let msg = formatWithOptions(INSPECT, ...rest);
  const line: LogFields = { time: now.toISOString(), level };
  const tag = TAG.exec(msg);
  if (tag) {
    line.component = tag[1];
    msg = msg.slice(tag[0].length);
  }
  if (!msg && errors.length) msg = errors[0]!.message;
  line.msg = msg;
  Object.assign(line, fields);
  if (errors.length === 1) line.error = errors[0];
  else if (errors.length > 1) line.errors = errors;
  try {
    return JSON.stringify(line);
  } catch {
    // a field that can't be serialized (a BigInt, a cycle) mustn't lose the line
    return JSON.stringify({ time: line.time, level, msg, fields: formatWithOptions(INSPECT, fields) });
  }
};

const write = (level: LogLevel, args: unknown[], fields?: LogFields) => {
  const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
  stream.write(jsonLine(level, args, fields) + "\n");
};

/** `runId=5 symbol=AAPL`, for text lines. */
const textFields = (fields: LogFields) =>
  Object.entries(fields)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : formatWithOptions(INSPECT, value)}`)
    .join(" ");

const emit = (level: LogLevel, msg: string, fields: LogFields = {}) => {
  if (format === "json") {
    write(level, [msg], fields);
    return;
  }
  const suffix = textFields(fields);
  const text = suffix ? `${msg} (${suffix})` : msg;
  // the console of the moment, not `original`, so a test's spy sees it; in text mode it isn't replaced
  console[level === "info" ? "log" : level](text);
};

/** For code that has fields to give (a run id, a symbol); everything else can keep using `console`. */
export const logger = {
  debug: (msg: string, fields?: LogFields) => emit("debug", msg, fields),
  info: (msg: string, fields?: LogFields) => emit("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => emit("warn", msg, fields),
  error: (msg: string, fields?: LogFields) => emit("error", msg, fields),
};

/**
 * Sets the format for this process (each entry point calls it once: the web server, the MCP
 * server, each back-test worker). With `json`, `console.*` writes JSON lines, so the existing
 * calls, and libraries', need no change. `text` leaves `console` as it is.
 */
export const installLogging = (logFormat: LogFormat) => {
  format = logFormat;
  if (logFormat !== "json" || installed) return;
  installed = true;
  console.debug = (...args: unknown[]) => write("debug", args);
  console.info = (...args: unknown[]) => write("info", args);
  console.log = (...args: unknown[]) => write("info", args);
  console.warn = (...args: unknown[]) => write("warn", args);
  console.error = (...args: unknown[]) => write("error", args);
};

/** Puts `console` back and the format to text. For tests. */
export const resetLogging = () => {
  Object.assign(console, original);
  format = "text";
  installed = false;
};

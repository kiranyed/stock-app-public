import { logger } from "../logger";

/**
 * A live run's own log lines (entries, exits, pause and end). They used to go to a file per run
 * in `outputFolder`; now they're ordinary log lines tagged with the run id, so the host keeps
 * them with the rest (LOG_FORMAT, logger.ts). What users should see stays in the database.
 */
export class TradeLogger {
  private static readonly debugMode = process.env.DEBUG === "true" || process.env.DEBUG === "1";

  public static log(text: string) {
    logger.info(text);
  }

  public static debug(text: string) {
    if (this.debugMode) logger.debug(`[DEBUG] ${text}`);
  }

  /** A line about one run: `[run] bought AAPL … (runId=5)`, or `"runId":5` in JSON. */
  public static logRun(runId: number, text: string) {
    logger.info(`[run] ${text}`, { runId });
  }
}

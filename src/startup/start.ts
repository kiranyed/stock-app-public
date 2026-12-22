import AppServer from "./app-server";
import { SchwabAuth } from "../providers/schwab/schwab-auth";

import dotenv from "dotenv";
import { DatabaseAPI } from "../shared/services/db-api";
import { RunService } from "../services/run-service";
import { BackTestPool } from "../run/back-test-pool";
import { AlertOutbox } from "../notify/alert-outbox";
import { settings } from "../shared/settings";
import { redactError } from "../shared/upstream-error";
import { installLogging } from "../shared/logger";
import { ProviderService } from "../services/provider-service";
dotenv.config({ quiet: true });

const server = new AppServer();


const boot = async () => {
  const bootTime = Date.now();
  // first, so a bad PORT or LISTEN_HOST stops startup before anything else runs
  const { port, listen, schwabTokenPort, logFormat } = settings();
  installLogging(logFormat);
  await DatabaseAPI.createConnection();
  // the admin's provider choice, before anything uses market data (workers get it with each task)
  await ProviderService.load();
  await SchwabAuth.initialize();
  BackTestPool.start();
  AlertOutbox.start();
  await server.start(port, listen, schwabTokenPort);
  console.debug('booting up');

  // not awaited: warming up every group can take minutes, and nothing else should wait for it
  RunService.restoreRuns(bootTime).catch((err) => console.error("[Startup] Failed to reload runs:", redactError(err)));
};



boot().catch((err) => {
  console.error("Startup failed", redactError(err));
  process.exit(1);
});
/* connect using admin credentials, and then clean the strategies that are no longer running */

import { logger } from "@mcp/observability";
import { startStaleTaskReclaimerScheduler } from "./stale-task-reclaimer-scheduler.js";

const scheduler = await startStaleTaskReclaimerScheduler();
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("stale task reclaimer process shutting down", { signal });
  try {
    await scheduler.close();
    process.exitCode = 0;
  } catch (error) {
    logger.error("stale task reclaimer shutdown failed", {
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    process.exitCode = 1;
  }
}

process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
process.once("SIGINT", () => { void shutdown("SIGINT"); });

logger.info("stale task reclaimer process started");

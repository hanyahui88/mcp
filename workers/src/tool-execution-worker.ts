import { logger } from "@mcp/observability";
import { startToolExecutionWorker } from "./tool-execution-consumer.js";
import { startOutboxDispatcher } from "./outbox-dispatcher.js";

const dispatcher = await startOutboxDispatcher();
let runtime: Awaited<ReturnType<typeof startToolExecutionWorker>>;
try {
  runtime = await startToolExecutionWorker();
} catch (error) {
  await dispatcher.close();
  throw error;
}
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("tool execution worker shutting down", { signal });
  try {
    await dispatcher.close();
    await runtime.close();
    process.exitCode = 0;
  } catch (error) {
    logger.error("tool execution worker shutdown failed", {
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    process.exitCode = 1;
  }
}

process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
process.once("SIGINT", () => { void shutdown("SIGINT"); });

logger.info("tool execution worker started");

#!/usr/bin/env node

import { loadExecutorConfig, parseExecutorCliArgs } from "./config";
import { ExecutorLogger } from "./logger";
import { RemoteExecutor } from "./runtime";

async function main(): Promise<void> {
  const logger = new ExecutorLogger();
  const cliArgs = parseExecutorCliArgs(process.argv.slice(2));
  const config = loadExecutorConfig(process.env, cliArgs);
  const executor = new RemoteExecutor(config, logger);

  const shutdown = () => {
    logger.info("shutdown requested", {
      executorId: config.executorId
    });
    executor.stop();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await executor.runUntilStopped();
}

void main().catch((error) => {
  const logger = new ExecutorLogger();
  logger.error("executor exited with failure", {
    error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }
  });
  process.exitCode = 1;
});

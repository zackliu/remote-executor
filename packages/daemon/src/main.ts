#!/usr/bin/env node

import { loadDaemonConfig } from "./config";
import { DaemonLogger } from "./logger";
import { RemoteDaemon } from "./runtime";

async function main(): Promise<void> {
  const logger = new DaemonLogger();
  const config = loadDaemonConfig();
  const daemon = new RemoteDaemon(config, logger);
  const runExecutorId = process.env.DAEMON_RUN_EXECUTOR_ID;
  const runCommand = process.env.DAEMON_RUN_COMMAND;
  const cancelAfterMs = process.env.DAEMON_RUN_CANCEL_AFTER_MS ? Number(process.env.DAEMON_RUN_CANCEL_AFTER_MS) : undefined;

  const shutdown = () => {
    logger.info("shutdown requested", {
      daemonId: config.daemonId
    });
    daemon.stop();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (runExecutorId && runCommand) {
    await daemon.start();
    try {
      await daemon.waitForExecutor(runExecutorId);
      const routed = daemon.beginTaskRun(runExecutorId, {
        command: runCommand,
        cwd: process.env.DAEMON_RUN_CWD,
        timeoutMs: process.env.DAEMON_RUN_TIMEOUT_MS ? Number(process.env.DAEMON_RUN_TIMEOUT_MS) : undefined,
        pty: false
      });
      if (cancelAfterMs && cancelAfterMs > 0) {
        setTimeout(() => {
          void daemon.cancelTask(routed.requestId, "cancel requested by DAEMON_RUN_CANCEL_AFTER_MS").catch((error) => {
            logger.warn("delayed cancel skipped", {
              daemonId: config.daemonId,
              requestId: routed.requestId,
              error: error instanceof Error ? error.message : String(error)
            });
          });
        }, cancelAfterMs);
      }

      const result = await routed.completion;

      logger.info("remote run result", {
        daemonId: config.daemonId,
        requestId: result.requestId,
        executorId: result.executorId,
        ok: result.ok,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr
      });
    } finally {
      daemon.stop();
      await daemon.waitUntilStopped();
    }
    return;
  }

  await daemon.runUntilStopped();
}

void main().catch((error) => {
  const logger = new DaemonLogger();
  logger.error("daemon exited with failure", {
    error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }
  });
  process.exitCode = 1;
});

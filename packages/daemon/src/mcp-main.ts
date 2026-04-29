#!/usr/bin/env node

import { loadDaemonConfig, loadDaemonMcpHttpConfig } from "./config";
import { DaemonLogger } from "./logger";
import type { DaemonMcpHttpServerHandle } from "./mcp-http";
import { startDaemonMcpHttpServer } from "./mcp-http";
import { RemoteDaemon } from "./runtime";

async function main(): Promise<void> {
  const logger = new DaemonLogger({
    infoStream: process.stderr,
    warnStream: process.stderr,
    errorStream: process.stderr
  });
  const daemonConfig = loadDaemonConfig();
  const mcpHttpConfig = loadDaemonMcpHttpConfig();
  const daemon = new RemoteDaemon(daemonConfig, logger);
  let mcpHttpServer: DaemonMcpHttpServerHandle | undefined;
  let shutdownPromise: Promise<void> | undefined;

  const shutdown = async () => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    process.off("SIGINT", shutdownFromSignal);
    process.off("SIGTERM", shutdownFromSignal);

    shutdownPromise = (async () => {
      await mcpHttpServer?.close().catch(() => undefined);
      daemon.stop();
      await daemon.waitUntilStopped().catch(() => undefined);
    })();

    return shutdownPromise;
  };

  const shutdownFromSignal = () => {
    void shutdown();
  };

  process.on("SIGINT", shutdownFromSignal);
  process.on("SIGTERM", shutdownFromSignal);

  try {
    await daemon.start();
    mcpHttpServer = await startDaemonMcpHttpServer(daemon, daemonConfig, mcpHttpConfig, logger);
    await daemon.waitUntilStopped();
  } finally {
    await shutdown();
  }
}

void main().catch((error) => {
  const logger = new DaemonLogger({
    infoStream: process.stderr,
    warnStream: process.stderr,
    errorStream: process.stderr
  });
  logger.error("mcp streamable http server exited with failure", {
    error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }
  });
  process.exitCode = 1;
});

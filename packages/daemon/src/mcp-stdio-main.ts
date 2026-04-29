#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadDaemonConfig } from "./config";
import { DaemonLogger } from "./logger";
import { createDaemonMcpServer } from "./mcp-server";
import { RemoteDaemon } from "./runtime";

async function main(): Promise<void> {
  const logger = new DaemonLogger({
    infoStream: process.stderr,
    warnStream: process.stderr,
    errorStream: process.stderr
  });
  const config = loadDaemonConfig();
  const daemon = new RemoteDaemon(config, logger);
  const server = createDaemonMcpServer(daemon, config);
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    process.stdin.off("end", shutdownFromStdin);
    process.off("SIGINT", shutdownFromSignal);
    process.off("SIGTERM", shutdownFromSignal);

    await server.close().catch(() => undefined);
    daemon.stop();
    await daemon.waitUntilStopped().catch(() => undefined);
  };

  const shutdownFromSignal = () => {
    void shutdown();
  };

  const shutdownFromStdin = () => {
    void shutdown();
  };

  process.on("SIGINT", shutdownFromSignal);
  process.on("SIGTERM", shutdownFromSignal);
  process.stdin.on("end", shutdownFromStdin);

  await daemon.start();
  await server.connect(transport);
}

void main().catch((error) => {
  const logger = new DaemonLogger({
    infoStream: process.stderr,
    warnStream: process.stderr,
    errorStream: process.stderr
  });
  logger.error("mcp stdio server exited with failure", {
    error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }
  });
  process.exitCode = 1;
});

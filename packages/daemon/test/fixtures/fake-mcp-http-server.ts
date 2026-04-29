import { DaemonLogger } from "../../src/logger";
import { startDaemonMcpHttpServer } from "../../src/mcp-http";
import { FakeDaemon } from "../helpers/fake-daemon";

async function main(): Promise<void> {
  const logger = new DaemonLogger({
    infoStream: process.stderr,
    warnStream: process.stderr,
    errorStream: process.stderr
  });
  const port = Number(process.env.REMOTE_AGENT_TEST_MCP_PORT ?? "8765");
  const server = await startDaemonMcpHttpServer(
    new FakeDaemon(),
    {
      daemonId: "daemon-test",
      version: "0.1.0"
    },
    {
      host: "127.0.0.1",
      port,
      path: "/mcp"
    },
    logger
  );

  const shutdown = async () => {
    process.off("SIGINT", shutdownFromSignal);
    process.off("SIGTERM", shutdownFromSignal);
    await server.close().catch(() => undefined);
  };

  const shutdownFromSignal = () => {
    void shutdown();
  };

  process.on("SIGINT", shutdownFromSignal);
  process.on("SIGTERM", shutdownFromSignal);
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createDaemonMcpServer } from "../../src/mcp-server";
import { FakeDaemon } from "../helpers/fake-daemon";

async function main(): Promise<void> {
  const server = createDaemonMcpServer(
    new FakeDaemon(),
    {
      daemonId: "daemon-test",
      version: "0.1.0"
    },
    {
      name: "remote-agent-daemon-test",
      version: "0.1.0"
    }
  );

  await server.connect(new StdioServerTransport());
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

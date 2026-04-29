import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createDaemonMcpServer } from "../src/mcp-server";
import { FakeDaemon } from "./helpers/fake-daemon";
import { createExecutorRecord } from "./helpers/executor-record";

test("mcp server exposes discovery tools and a synchronous remote.run path", async (t) => {
  const daemon = new FakeDaemon();
  const server = createDaemonMcpServer(daemon, {
    daemonId: "daemon-test",
    version: "0.1.0"
  });
  const client = new Client({
    name: "daemon-mcp-test-client",
    version: "0.1.0"
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport)
  ]);

  t.after(async () => {
    await client.close();
    await server.close();
  });

  const listedTools = await client.listTools();
  assert.deepEqual(
    listedTools.tools.map((tool) => tool.name).sort(),
    [
      "executor.instruction.set",
      "executors.find",
      "executors.get",
      "executors.list",
      "remote.cancel",
      "remote.request_status",
      "remote.run"
    ]
  );

  const listResult = await client.callTool({
    name: "executors.list"
  });
  assert.equal(listResult.isError, undefined);
  assert.equal(Array.isArray(listResult.structuredContent?.executors), true);
  assert.equal(listResult.structuredContent?.executors[0]?.executorId, "exec-dev");

  const getResult = await client.callTool({
    name: "executors.get",
    arguments: {
      executorId: "exec-dev"
    }
  });
  assert.equal(getResult.structuredContent?.executor?.hostname, "vm-dev-01");
  assert.equal(getResult.structuredContent?.executor?.instruction, null);

  const instructionText = "Use this executor for dev runtime validation only. Do not run builds here.";
  const setInstructionResult = await client.callTool({
    name: "executor.instruction.set",
    arguments: {
      executorId: "exec-dev",
      instruction: instructionText
    }
  });
  assert.equal(setInstructionResult.isError, undefined);
  assert.equal(setInstructionResult.structuredContent?.executorInstruction?.instruction, instructionText);

  const getWithInstructionResult = await client.callTool({
    name: "executors.get",
    arguments: {
      executorId: "exec-dev"
    }
  });
  assert.equal(getWithInstructionResult.structuredContent?.executor?.instruction, instructionText);
  assert.equal(typeof getWithInstructionResult.structuredContent?.executor?.instructionUpdatedAt, "string");

  const findResult = await client.callTool({
    name: "executors.find",
    arguments: {
      tags: {
        env: "dev",
        region: "aue"
      },
      connectivity: "online"
    }
  });
  assert.equal(findResult.structuredContent?.count, 1);
  assert.equal(findResult.structuredContent?.executors[0]?.executorId, "exec-dev");

  const runResult = await client.callTool({
    name: "remote.run",
    arguments: {
      executorId: "exec-dev",
      command: "echo milestone-5"
    }
  });
  assert.equal(runResult.isError, undefined);
  assert.equal(runResult.structuredContent?.request?.status, "completed");
  assert.equal(runResult.structuredContent?.request?.ok, true);
  assert.match(String(runResult.structuredContent?.request?.stdout), /milestone-5/);
});

test("mcp server supports detached remote.run plus remote.cancel and request polling", async (t) => {
  const daemon = new FakeDaemon();
  const server = createDaemonMcpServer(daemon, {
    daemonId: "daemon-test",
    version: "0.1.0"
  });
  const client = new Client({
    name: "daemon-mcp-test-client",
    version: "0.1.0"
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport)
  ]);

  t.after(async () => {
    await client.close();
    await server.close();
  });

  const detachedRun = await client.callTool({
    name: "remote.run",
    arguments: {
      executorId: "exec-dev",
      command: "slow command",
      waitForCompletion: false
    }
  });
  const requestId = String(detachedRun.structuredContent?.request?.requestId);

  assert.equal(detachedRun.structuredContent?.request?.status, "pending");

  const cancelResult = await client.callTool({
    name: "remote.cancel",
    arguments: {
      requestId,
      reason: "cancel from test"
    }
  });
  assert.equal(cancelResult.structuredContent?.cancelled, true);

  const statusResult = await waitForRequestStatus(client, requestId, "completed");
  assert.equal(statusResult.structuredContent?.request?.ok, false);
  assert.equal(statusResult.structuredContent?.request?.exitCode, null);
});

test("streamable http mcp server can be spawned and called through the official client transport", async (t) => {
  const port = await getAvailablePort();
  const client = new Client({
    name: "daemon-mcp-http-client",
    version: "0.1.0"
  });
  const fixturePath = path.resolve(__dirname, "fixtures", "fake-mcp-http-server.ts");
  const repoRoot = path.resolve(__dirname, "..", "..");
  const serverProcess = spawn(process.execPath, ["--import", "tsx", fixturePath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      REMOTE_AGENT_TEST_MCP_PORT: String(port)
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  const serverLogs = captureProcessLogs(serverProcess);
  const url = new URL(`http://127.0.0.1:${port}/mcp`);

  t.after(async () => {
    await client.close().catch(() => undefined);
    await stopProcess(serverProcess).catch(() => undefined);
  });

  await waitForHttpServer(url, serverProcess, serverLogs);
  await client.connect(new StreamableHTTPClientTransport(url));

  try {
    const tools = await client.listTools();
    assert.equal(tools.tools.some((tool) => tool.name === "remote.run"), true);

    const runResult = await client.callTool({
      name: "remote.run",
      arguments: {
        executorId: "exec-dev",
        command: "echo via-http"
      }
    });

    assert.equal(runResult.structuredContent?.request?.status, "completed");
    assert.match(String(runResult.structuredContent?.request?.stdout), /via-http/);
  } finally {
    await client.close();
  }
});

test("remote daemon stores executor instructions in memory and rejects unknown executors", async () => {
  const { RemoteDaemon } = await import("../src/runtime");

  const daemon = new RemoteDaemon({
    daemonId: "daemon-test",
    connectionString: "Endpoint=https://example.invalid;AccessKey=test;Version=1.0;",
    hub: "rexec",
    inventoryLogIntervalMs: 30_000,
    registryRefreshIntervalMs: 5_000,
    executorHeartbeatIntervalMs: 15_000,
    suspectAfterMs: 45_000,
    offlineAfterMs: 90_000,
    tokenExpirationTimeInMinutes: 60,
    version: "0.1.0",
    hostname: "daemon-host",
    connectionLabel: "test"
  });

  const registry = (daemon as unknown as { registry: { get: (executorId: string) => unknown; ingest: (message: unknown) => void } }).registry;
  registry.ingest({
    v: 1,
    type: "executor.hello",
    messageId: "msg-hello-1",
    from: {
      kind: "executor",
      id: "exec-dev"
    },
    ts: "2026-04-29T00:00:00.000Z",
    body: {
      executorId: "exec-dev",
      hostname: "vm-dev-01",
      os: "linux",
      arch: "x64",
      version: "0.1.0",
      tags: {
        env: "dev"
      },
      joinedGroups: ["discovery", "executor:exec-dev"]
    }
  });

  const instruction = daemon.setExecutorInstruction(
    "exec-dev",
    "Use this executor only for runtime checks in the dev environment."
  );
  assert.equal(instruction.executorId, "exec-dev");
  assert.equal(
    daemon.getExecutorInstruction("exec-dev")?.instruction,
    "Use this executor only for runtime checks in the dev environment."
  );
  assert.throws(() => {
    daemon.setExecutorInstruction("exec-missing", "unknown");
  }, /not in the registry/);
});

async function waitForRequestStatus(client: Client, requestId: string, expectedStatus: string) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const statusResult = await client.callTool({
      name: "remote.request_status",
      arguments: {
        requestId
      }
    });

    if (statusResult.structuredContent?.request?.status === expectedStatus) {
      return statusResult;
    }

    await delay(25);
  }

  throw new Error(`Request ${requestId} did not reach status ${expectedStatus}.`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function getAvailablePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Failed to reserve a TCP port for the MCP HTTP test server."));
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(port);
      });
    });
    server.once("error", reject);
  });
}

type ProcessLogs = {
  stderr: string[];
  stdout: string[];
};

function captureProcessLogs(child: ChildProcessWithoutNullStreams): ProcessLogs {
  const logs: ProcessLogs = {
    stdout: [],
    stderr: []
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    pushLogChunk(logs.stdout, chunk);
  });
  child.stderr.on("data", (chunk: string) => {
    pushLogChunk(logs.stderr, chunk);
  });

  return logs;
}

async function waitForHttpServer(
  url: URL,
  child: ChildProcessWithoutNullStreams,
  logs: ProcessLogs
): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`HTTP MCP test server exited early with code ${child.exitCode}.\n${formatProcessLogs(logs)}`);
    }

    try {
      await fetch(url, {
        method: "GET"
      });
      return;
    } catch {
      await delay(100);
    }
  }

  throw new Error(`HTTP MCP test server did not become ready in time.\n${formatProcessLogs(logs)}`);
}

async function stopProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return;
  }

  child.kill();
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Child process ${child.pid} did not exit after kill().`));
    }, 5_000);

    const onExit = () => {
      cleanup();
      resolve();
    };

    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };

    const cleanup = () => {
      clearTimeout(timeout);
      child.off("exit", onExit);
      child.off("error", onError);
    };

    child.once("exit", onExit);
    child.once("error", onError);
  });
}

function pushLogChunk(target: string[], chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (!line) {
      continue;
    }

    target.push(line);
    if (target.length > 100) {
      target.shift();
    }
  }
}

function formatProcessLogs(logs: ProcessLogs): string {
  return [
    "stdout:",
    logs.stdout.length > 0 ? logs.stdout.join("\n") : "<empty>",
    "stderr:",
    logs.stderr.length > 0 ? logs.stderr.join("\n") : "<empty>"
  ].join("\n");
}

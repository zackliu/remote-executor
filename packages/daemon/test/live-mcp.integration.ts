import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const liveConnectionString = process.env.REMOTE_AGENT_LIVE_WEB_PUBSUB_CONNECTION_STRING;
const liveHub = process.env.REMOTE_AGENT_LIVE_WEB_PUBSUB_HUB ?? "rexec";

if (!liveConnectionString) {
  test("live MCP integration is skipped without REMOTE_AGENT_LIVE_WEB_PUBSUB_CONNECTION_STRING", {
    skip: "Set REMOTE_AGENT_LIVE_WEB_PUBSUB_CONNECTION_STRING to run the live Azure Web PubSub integration test."
  }, () => {});
} else {
  test("live MCP integration runs harmless commands through daemon and executor", async (t) => {
    const repoRoot = path.resolve(__dirname, "..", "..", "..");
    const tsxLoaderPath = pathToFileURL(
      path.resolve(repoRoot, "node_modules", "tsx", "dist", "loader.mjs")
    ).href;
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "remote-agent-live-"));
    const workspaceDir = path.join(tempRoot, "executor-workspace");
    const daemonId = `daemon-live-${randomUUID()}`;
    const executorId = `executor-live-${randomUUID()}`;
    const mcpPort = await getAvailablePort();
    const executorScript = path.resolve(repoRoot, "packages", "executor", "src", "main.ts");
    const mcpScript = path.resolve(repoRoot, "packages", "daemon", "src", "mcp-main.ts");

    await mkdir(workspaceDir, { recursive: true });
    await writeFile(path.join(workspaceDir, "alpha.txt"), "alpha\n", "utf8");
    await writeFile(path.join(workspaceDir, "beta.txt"), "beta\n", "utf8");

    const executor = spawnLoggedProcess(
      "executor",
      repoRoot,
      tsxLoaderPath,
      workspaceDir,
      executorScript,
      {
        EXECUTOR_ID: executorId,
        WEB_PUBSUB_CONNECTION_STRING: liveConnectionString,
        WEB_PUBSUB_HUB: liveHub,
        EXECUTOR_HEARTBEAT_INTERVAL_MS: "1000"
      }
    );

    const mcpServer = spawnLoggedProcess(
      "mcp-http",
      repoRoot,
      tsxLoaderPath,
      repoRoot,
      mcpScript,
      {
        DAEMON_ID: daemonId,
        WEB_PUBSUB_CONNECTION_STRING: liveConnectionString,
        WEB_PUBSUB_HUB: liveHub,
        DAEMON_INVENTORY_LOG_INTERVAL_MS: "60000",
        DAEMON_REGISTRY_REFRESH_INTERVAL_MS: "1000",
        DAEMON_EXECUTOR_HEARTBEAT_INTERVAL_MS: "1000",
        DAEMON_EXECUTOR_SUSPECT_AFTER_MS: "3000",
        DAEMON_EXECUTOR_OFFLINE_AFTER_MS: "6000",
        DAEMON_MCP_HOST: "127.0.0.1",
        DAEMON_MCP_PORT: String(mcpPort),
        DAEMON_MCP_PATH: "/mcp"
      }
    );
    const client = new Client({
      name: "remote-agent-live-test-client",
      version: "0.1.0"
    });
    const mcpUrl = new URL(`http://127.0.0.1:${mcpPort}/mcp`);

    t.after(async () => {
      await client.close().catch(() => undefined);
      await stopLoggedProcess(mcpServer).catch(() => undefined);
      await stopLoggedProcess(executor).catch(() => undefined);
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    });

    try {
      await waitForHttpServer(mcpUrl, mcpServer);
      await client.connect(new StreamableHTTPClientTransport(mcpUrl));
      const executorRecord = await waitForExecutor(client, executorId, executor);
      assert.equal(executorRecord.connectivity, "online");

      const listedTools = await client.listTools();
      assert.equal(listedTools.tools.some((tool) => tool.name === "remote.run"), true);

      const listDirResult = await client.callTool({
        name: "remote.run",
        arguments: {
          executorId,
          cwd: workspaceDir,
          command: buildListDirectoryCommand()
        }
      });

      assert.equal(listDirResult.isError, undefined, formatToolResult(listDirResult));
      assert.equal(listDirResult.structuredContent?.request?.status, "completed", formatToolResult(listDirResult));
      assert.equal(listDirResult.structuredContent?.request?.ok, true, formatToolResult(listDirResult));
      assert.match(String(listDirResult.structuredContent?.request?.stdout), /alpha\.txt/);
      assert.match(String(listDirResult.structuredContent?.request?.stdout), /beta\.txt/);

      const detachedRun = await client.callTool({
        name: "remote.run",
        arguments: {
          executorId,
          command: buildLongRunningCommand(),
          waitForCompletion: false
        }
      });
      assert.equal(detachedRun.isError, undefined, formatToolResult(detachedRun));
      const requestId = String(detachedRun.structuredContent?.request?.requestId);
      assert.match(requestId, /^[-0-9a-f]+$/i);

      const cancelResult = await client.callTool({
        name: "remote.cancel",
        arguments: {
          requestId,
          reason: "live integration cancel"
        }
      });
      assert.equal(cancelResult.isError, undefined, formatToolResult(cancelResult));
      assert.equal(cancelResult.structuredContent?.cancelled, true, formatToolResult(cancelResult));

      const cancelledRequest = await waitForRequestCompletion(client, requestId);
      assert.equal(cancelledRequest.ok, false);
      assert.equal(cancelledRequest.exitCode, null);
    } catch (error) {
      throw new Error([
        error instanceof Error ? error.message : String(error),
        formatProcessLogs(mcpServer),
        formatProcessLogs(executor)
      ].join("\n\n"));
    }
  });
}

type LoggedProcess = {
  name: string;
  child: ChildProcessWithoutNullStreams;
  stdout: string[];
  stderr: string[];
};

function spawnLoggedProcess(
  name: string,
  repoRoot: string,
  tsxLoaderPath: string,
  cwd: string,
  scriptPath: string,
  env: Record<string, string>
): LoggedProcess {
  const child = spawn(
    process.execPath,
    ["--import", tsxLoaderPath, scriptPath],
    {
      cwd,
      env: {
        ...process.env,
        ...env
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    }
  );
  const handle: LoggedProcess = {
    name,
    child,
    stdout: [],
    stderr: []
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    pushLogChunk(handle.stdout, chunk);
  });
  child.stderr.on("data", (chunk: string) => {
    pushLogChunk(handle.stderr, chunk);
  });

  return handle;
}

async function stopLoggedProcess(processHandle: LoggedProcess): Promise<void> {
  const { child } = processHandle;
  if (child.exitCode !== null || child.killed) {
    return;
  }

  child.kill();
  await waitForExit(child, 5_000).catch(async () => {
    if (process.platform === "win32" && child.pid) {
      await killProcessTreeWindows(child.pid);
      return;
    }

    child.kill("SIGKILL");
    await waitForExit(child, 2_000);
  });
}

async function waitForExecutor(client: Client, executorId: string, executor: LoggedProcess) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await client.callTool({
      name: "executors.get",
      arguments: {
        executorId
      }
    });

    if (!result.isError && result.structuredContent?.executor) {
      return result.structuredContent.executor as {
        connectivity: string;
      };
    }

    await assertProcessAlive(executor);
    await delay(1_000);
  }

  throw new Error(`Executor ${executorId} did not appear in MCP inventory within timeout.`);
}

async function waitForRequestCompletion(client: Client, requestId: string) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await client.callTool({
      name: "remote.request_status",
      arguments: {
        requestId
      }
    });

    if (!result.isError && result.structuredContent?.request?.status === "completed") {
      return result.structuredContent.request as {
        ok: boolean;
        exitCode: number | null;
      };
    }

    await delay(500);
  }

  throw new Error(`Request ${requestId} did not complete within timeout.`);
}

async function assertProcessAlive(processHandle: LoggedProcess): Promise<void> {
  const { child, name } = processHandle;
  if (child.exitCode === null) {
    return;
  }

  throw new Error(`${name} exited early with code ${child.exitCode}.\n${formatProcessLogs(processHandle)}`);
}

function buildListDirectoryCommand(): string {
  if (process.platform === "win32") {
    return "dir /b";
  }

  return "ls -1";
}

function buildLongRunningCommand(): string {
  if (process.platform === "win32") {
    return "ping -n 30 127.0.0.1 >nul";
  }

  return "sleep 30";
}

function formatToolResult(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return JSON.stringify(result.structuredContent ?? result.content);
}

function formatProcessLogs(processHandle: LoggedProcess): string {
  const stdout = processHandle.stdout.length > 0 ? processHandle.stdout.join("\n") : "<empty>";
  const stderr = processHandle.stderr.length > 0 ? processHandle.stderr.join("\n") : "<empty>";

  return [
    `${processHandle.name} stdout:`,
    stdout,
    `${processHandle.name} stderr:`,
    stderr
  ].join("\n");
}

function pushLogChunk(target: string[], chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (!line) {
      continue;
    }

    target.push(line);
    if (target.length > 200) {
      target.shift();
    }
  }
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
        reject(new Error("Failed to reserve a TCP port for the MCP HTTP live test server."));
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

async function waitForHttpServer(url: URL, processHandle: LoggedProcess): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await assertProcessAlive(processHandle);

    try {
      await fetch(url, {
        method: "GET"
      });
      return;
    } catch {
      await delay(250);
    }
  }

  throw new Error(`HTTP MCP server did not become ready within timeout.\n${formatProcessLogs(processHandle)}`);
}

function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Process ${child.pid} did not exit within ${timeoutMs}ms.`));
    }, timeoutMs);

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

async function killProcessTreeWindows(pid: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true
    });

    killer.once("exit", (code) => {
      if (code === 0 || code === 128 || code === 255) {
        resolve();
        return;
      }

      reject(new Error(`taskkill exited with code ${code}.`));
    });
    killer.once("error", reject);
  });
}

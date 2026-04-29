import type { RegistryRecord } from "@remote-agent/contracts";

import type { ExecutorInstructionRecord } from "../../src/executor-instruction-store";
import type { DaemonMcpBridge } from "../../src/mcp-server";
import type {
  RemoteTaskRunSnapshot,
  RemoteRunArgs,
  RemoteRunCompletion,
  RoutedTaskRun
} from "../../src/request-router";
import type { ExecutorInventoryRecord } from "../../src/registry";
import { createExecutorRecord } from "./executor-record";

type FakeRequest =
  | {
      requestId: string;
      executorId: string;
      status: "pending";
      startedAt: string;
      ackedAt: string | null;
      stdout: string;
      stderr: string;
      completion: Promise<RemoteRunCompletion>;
      resolve: (value: RemoteRunCompletion) => void;
      reject: (reason?: unknown) => void;
      timer: NodeJS.Timeout;
    }
  | {
      requestId: string;
      executorId: string;
      status: "completed";
      startedAt: string;
      ackedAt: string | null;
      stdout: string;
      stderr: string;
      ok: boolean;
      exitCode: number | null;
      durationMs: number;
      finishedAt: string;
    }
  | {
      requestId: string;
      executorId: string;
      status: "failed";
      startedAt: string;
      ackedAt: string | null;
      stdout: string;
      stderr: string;
      errorMessage: string;
      finishedAt: string;
    };

export class FakeDaemon implements DaemonMcpBridge {
  private readonly executors: RegistryRecord[] = [
    createExecutorRecord({
      executorId: "exec-dev",
      hostname: "vm-dev-01",
      os: "linux",
      arch: "x64",
      version: "0.1.0",
      connectivity: "online",
      workload: "idle",
      tags: { env: "dev", region: "aue" }
    }),
    createExecutorRecord({
      executorId: "exec-offline",
      hostname: "vm-dev-02",
      os: "linux",
      arch: "x64",
      version: "0.1.0",
      connectivity: "offline",
      workload: "idle",
      tags: { env: "dev", region: "use" }
    })
  ];

  private readonly requests = new Map<string, FakeRequest>();
  private readonly instructions = new Map<string, ExecutorInstructionRecord>();
  private nextRequestId = 1;

  listExecutors(): ExecutorInventoryRecord[] {
    return this.executors.map((executor) => ({
      executorId: executor.executorId,
      hostname: executor.hostname,
      os: executor.os,
      arch: executor.arch,
      version: executor.version,
      connectivity: executor.connectivity,
      workload: executor.workload,
      runningRequests: executor.runningRequests,
      lastSeenAt: executor.lastSeenAt,
      lastHelloAt: executor.lastHelloAt,
      lastCapabilitiesAt: executor.lastCapabilitiesAt,
      tags: executor.tags
    }));
  }

  snapshotExecutors(): RegistryRecord[] {
    return [...this.executors];
  }

  getExecutor(executorId: string): RegistryRecord | undefined {
    return this.executors.find((executor) => executor.executorId === executorId);
  }

  getExecutorInstruction(executorId: string): ExecutorInstructionRecord | undefined {
    return this.instructions.get(executorId);
  }

  setExecutorInstruction(executorId: string, instruction: string): ExecutorInstructionRecord {
    if (!this.getExecutor(executorId)) {
      throw new Error(`Executor ${executorId} is not in the registry.`);
    }

    const record: ExecutorInstructionRecord = {
      executorId,
      instruction,
      updatedAt: new Date().toISOString()
    };

    this.instructions.set(executorId, record);
    return record;
  }

  beginTaskRun(executorId: string, args: RemoteRunArgs): RoutedTaskRun {
    const executor = this.getExecutor(executorId);
    if (!executor) {
      throw new Error(`Executor ${executorId} is not in the registry.`);
    }

    if (executor.connectivity !== "online") {
      throw new Error(`Executor ${executorId} is not online.`);
    }

    const requestId = `req-${this.nextRequestId++}`;
    const startedAt = new Date().toISOString();
    let resolve!: (value: RemoteRunCompletion) => void;
    let reject!: (reason?: unknown) => void;
    const completion = new Promise<RemoteRunCompletion>((innerResolve, innerReject) => {
      resolve = innerResolve;
      reject = innerReject;
    });

    const timer = setTimeout(() => {
      const request = this.requests.get(requestId);
      if (!request || request.status !== "pending") {
        return;
      }

      const stdout = `executed: ${args.command}\n`;
      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(1, Date.now() - Date.parse(startedAt));
      const result: RemoteRunCompletion = {
        requestId,
        executorId,
        stdout,
        stderr: "",
        ackedAt: request.ackedAt,
        exitCode: 0,
        ok: true,
        durationMs
      };

      this.requests.set(requestId, {
        requestId,
        executorId,
        status: "completed",
        startedAt,
        ackedAt: request.ackedAt,
        stdout,
        stderr: "",
        ok: true,
        exitCode: 0,
        durationMs,
        finishedAt
      });
      resolve(result);
    }, getDelayMs(args.command));

    this.requests.set(requestId, {
      requestId,
      executorId,
      status: "pending",
      startedAt,
      ackedAt: new Date().toISOString(),
      stdout: "",
      stderr: "",
      completion,
      resolve,
      reject,
      timer
    });

    return {
      requestId,
      completion
    };
  }

  async cancelTask(requestId: string, _reason?: string): Promise<void> {
    const request = this.requests.get(requestId);
    if (!request || request.status !== "pending") {
      throw new Error(`Request ${requestId} is not pending.`);
    }

    clearTimeout(request.timer);
    const durationMs = Math.max(1, Date.now() - Date.parse(request.startedAt));
    const stdout = "partial output before cancel\n";
    const finishedAt = new Date().toISOString();
    const result: RemoteRunCompletion = {
      requestId,
      executorId: request.executorId,
      stdout,
      stderr: "",
      ackedAt: request.ackedAt,
      exitCode: null,
      ok: false,
      durationMs
    };

    this.requests.set(requestId, {
      requestId,
      executorId: request.executorId,
      status: "completed",
      startedAt: request.startedAt,
      ackedAt: request.ackedAt,
      stdout,
      stderr: "",
      ok: false,
      exitCode: null,
      durationMs,
      finishedAt
    });
    request.resolve(result);
  }

  getRequest(requestId: string): RemoteTaskRunSnapshot | undefined {
    const request = this.requests.get(requestId);
    if (!request) {
      return undefined;
    }

    if (request.status === "pending") {
      return {
        requestId: request.requestId,
        executorId: request.executorId,
        status: "pending",
        startedAt: request.startedAt,
        ackedAt: request.ackedAt,
        stdout: request.stdout,
        stderr: request.stderr
      };
    }

    if (request.status === "failed") {
      return {
        requestId: request.requestId,
        executorId: request.executorId,
        status: "failed",
        startedAt: request.startedAt,
        finishedAt: request.finishedAt,
        ackedAt: request.ackedAt,
        stdout: request.stdout,
        stderr: request.stderr,
        errorMessage: request.errorMessage
      };
    }

    return {
      requestId: request.requestId,
      executorId: request.executorId,
      status: "completed",
      startedAt: request.startedAt,
      finishedAt: request.finishedAt,
      ackedAt: request.ackedAt,
      stdout: request.stdout,
      stderr: request.stderr,
      ok: request.ok,
      exitCode: request.exitCode,
      durationMs: request.durationMs
    };
  }
}

function getDelayMs(command: string): number {
  return command.includes("sleep") || command.includes("slow") ? 250 : 25;
}

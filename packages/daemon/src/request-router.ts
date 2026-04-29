import { randomUUID } from "node:crypto";

import {
  PROTOCOL_VERSION,
  streamChunkMessageSchema,
  streamOpenMessageSchema,
  toolAckMessageSchema,
  toolErrorMessageSchema,
  toolInvokeMessageSchema,
  toolResultMessageSchema,
  type ProtocolMessage,
  type ToolInvocation
} from "@remote-agent/contracts";

import type { DaemonConfig } from "./config";

export type RemoteRunArgs = Extract<ToolInvocation, { tool: "task.run" }>["args"];

export type PendingTaskRun = {
  requestId: string;
  executorId: string;
  startedAt: string;
  stdout: string;
  stderr: string;
  ackedAt: string | null;
  openedStreams: Set<string>;
  closedStreams: Set<string>;
  resolve: (value: RemoteRunCompletion) => void;
  reject: (reason?: unknown) => void;
};

export type RemoteRunCompletion = {
  requestId: string;
  executorId: string;
  stdout: string;
  stderr: string;
  ackedAt: string | null;
  exitCode: number | null;
  ok: boolean;
  durationMs: number;
};

export type RoutedTaskRun = {
  requestId: string;
  completion: Promise<RemoteRunCompletion>;
};

export type PendingTaskRunSnapshot = {
  requestId: string;
  executorId: string;
  status: "pending";
  startedAt: string;
  ackedAt: string | null;
  stdout: string;
  stderr: string;
};

export type CompletedTaskRunSnapshot = RemoteRunCompletion & {
  status: "completed";
  startedAt: string;
  finishedAt: string;
};

export type FailedTaskRunSnapshot = {
  requestId: string;
  executorId: string;
  status: "failed";
  startedAt: string;
  finishedAt: string;
  ackedAt: string | null;
  stdout: string;
  stderr: string;
  errorMessage: string;
};

export type RemoteTaskRunSnapshot =
  | PendingTaskRunSnapshot
  | CompletedTaskRunSnapshot
  | FailedTaskRunSnapshot;

export function getExecutorControlGroup(executorId: string): string {
  return `executor:${executorId}`;
}

export function getDaemonReplyGroup(daemonId: string): string {
  return `daemon:${daemonId}`;
}

export function buildTaskRunInvokeMessage(
  config: DaemonConfig,
  executorId: string,
  args: RemoteRunArgs,
  now: Date = new Date()
) {
  return toolInvokeMessageSchema.parse({
    v: PROTOCOL_VERSION,
    type: "tool.invoke",
    messageId: randomUUID(),
    requestId: randomUUID(),
    from: {
      kind: "daemon" as const,
      id: config.daemonId
    },
    to: {
      kind: "executor" as const,
      id: executorId
    },
    ts: now.toISOString(),
    timeoutMs: args.timeoutMs,
    replyTo: {
      group: getDaemonReplyGroup(config.daemonId)
    },
    body: {
      tool: "task.run",
      args
    }
  });
}

export function canHandlePendingTaskMessage(message: ProtocolMessage): boolean {
  return [
    "tool.ack",
    "stream.open",
    "stream.chunk",
    "stream.close",
    "tool.result",
    "tool.error"
  ].includes(message.type);
}

export function applyPendingTaskMessage(pending: PendingTaskRun, message: ProtocolMessage): RemoteRunCompletion | undefined {
  switch (message.type) {
    case "tool.ack": {
      const parsed = toolAckMessageSchema.parse(message);
      pending.ackedAt = parsed.body.acceptedAt;
      return undefined;
    }
    case "stream.open": {
      const parsed = streamOpenMessageSchema.parse(message);
      pending.openedStreams.add(parsed.body.stream);
      return undefined;
    }
    case "stream.chunk": {
      const parsed = streamChunkMessageSchema.parse(message);
      if (parsed.body.stream === "stdout") {
        pending.stdout += parsed.body.data;
      } else if (parsed.body.stream === "stderr" || parsed.body.stream === "system") {
        pending.stderr += parsed.body.data;
      }
      return undefined;
    }
    case "stream.close": {
      pending.closedStreams.add(message.body.stream);
      return undefined;
    }
    case "tool.result": {
      const parsed = toolResultMessageSchema.parse(message);
      if (parsed.body.tool !== "task.run") {
        return undefined;
      }

      return {
        requestId: pending.requestId,
        executorId: pending.executorId,
        stdout: pending.stdout,
        stderr: pending.stderr,
        ackedAt: pending.ackedAt,
        exitCode: parsed.body.result.exitCode,
        ok: parsed.body.result.ok,
        durationMs: parsed.body.result.durationMs
      };
    }
    case "tool.error": {
      const parsed = toolErrorMessageSchema.parse(message);
      throw new Error(`${parsed.body.code}: ${parsed.body.message}`);
    }
    default:
      return undefined;
  }
}

export function snapshotPendingTaskRun(pending: PendingTaskRun): PendingTaskRunSnapshot {
  return {
    requestId: pending.requestId,
    executorId: pending.executorId,
    status: "pending",
    startedAt: pending.startedAt,
    ackedAt: pending.ackedAt,
    stdout: pending.stdout,
    stderr: pending.stderr
  };
}

export function snapshotCompletedTaskRun(
  pending: PendingTaskRun,
  completion: RemoteRunCompletion,
  finishedAt: Date = new Date()
): CompletedTaskRunSnapshot {
  return {
    ...completion,
    status: "completed",
    startedAt: pending.startedAt,
    finishedAt: finishedAt.toISOString()
  };
}

export function snapshotFailedTaskRun(
  pending: PendingTaskRun,
  error: unknown,
  finishedAt: Date = new Date()
): FailedTaskRunSnapshot {
  return {
    requestId: pending.requestId,
    executorId: pending.executorId,
    status: "failed",
    startedAt: pending.startedAt,
    finishedAt: finishedAt.toISOString(),
    ackedAt: pending.ackedAt,
    stdout: pending.stdout,
    stderr: pending.stderr,
    errorMessage: formatErrorMessage(error)
  };
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

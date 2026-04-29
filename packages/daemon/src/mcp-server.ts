import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { RegistryRecord } from "@remote-agent/contracts";

import type { DaemonConfig } from "./config";
import type { ExecutorInstructionRecord } from "./executor-instruction-store";
import type {
  RemoteTaskRunSnapshot,
  RemoteRunArgs,
  RoutedTaskRun
} from "./request-router";
import type { ExecutorInventoryRecord } from "./registry";
 
export interface DaemonMcpBridge {
  beginTaskRun(executorId: string, args: RemoteRunArgs): RoutedTaskRun;
  cancelTask(requestId: string, reason?: string): Promise<void>;
  getExecutor(executorId: string): RegistryRecord | undefined;
  getExecutorInstruction(executorId: string): ExecutorInstructionRecord | undefined;
  getRequest(requestId: string): RemoteTaskRunSnapshot | undefined;
  listExecutors(): ExecutorInventoryRecord[];
  setExecutorInstruction(executorId: string, instruction: string): ExecutorInstructionRecord;
  snapshotExecutors(): RegistryRecord[];
}

const executorIdSchema = z.string().min(1).describe("Target executor id.");
const tagsSchema = z.record(z.string()).describe("Exact-match tag filters.");
const remoteRunInputSchema = {
  executorId: executorIdSchema,
  command: z.string().min(1).describe("Command to run on the target executor."),
  cwd: z.string().min(1).optional().describe("Optional working directory."),
  env: z.record(z.string()).optional().describe("Optional environment variables."),
  timeoutMs: z.number().int().positive().optional().describe("Optional timeout in milliseconds."),
  pty: z.boolean().optional().describe("Whether the command should request PTY mode."),
  waitForCompletion: z.boolean().optional().describe("Wait for final completion; defaults to true.")
};

const requestIdSchema = z.string().min(1).describe("Remote request id.");

const executorsGetInputSchema = {
  executorId: executorIdSchema
};

const executorsFindInputSchema = {
  executorId: z.string().min(1).optional().describe("Exact executor id."),
  hostname: z.string().min(1).optional().describe("Exact hostname."),
  os: z.string().min(1).optional().describe("Exact operating system."),
  arch: z.string().min(1).optional().describe("Exact architecture."),
  connectivity: z.enum(["online", "suspect", "offline"]).optional().describe("Connectivity filter."),
  workload: z.enum(["idle", "busy"]).optional().describe("Workload filter."),
  tags: tagsSchema.optional()
};

const remoteCancelInputSchema = {
  requestId: requestIdSchema,
  reason: z.string().min(1).optional().describe("Optional cancellation reason.")
};

const remoteRequestStatusInputSchema = {
  requestId: requestIdSchema
};

const executorInstructionSetInputSchema = {
  executorId: executorIdSchema,
  instruction: z.string().min(1).describe("Full replacement instruction for the target executor.")
};

type DaemonMcpServerOptions = {
  name?: string;
  version?: string;
};

type DiscoveryFilters = {
  executorId?: string | undefined;
  hostname?: string | undefined;
  os?: string | undefined;
  arch?: string | undefined;
  connectivity?: RegistryRecord["connectivity"] | undefined;
  workload?: RegistryRecord["workload"] | undefined;
  tags?: Record<string, string> | undefined;
};

type ExecutorsGetArgs = {
  executorId: string;
};

type RemoteRunToolArgs = RemoteRunArgs & {
  executorId: string;
  waitForCompletion?: boolean | undefined;
};

type RemoteRequestStatusArgs = {
  requestId: string;
};

type RemoteCancelArgs = {
  requestId: string;
  reason?: string | undefined;
};

type ExecutorInstructionSetArgs = {
  executorId: string;
  instruction: string;
};

export function createDaemonMcpServer(
  daemon: DaemonMcpBridge,
  config: Pick<DaemonConfig, "daemonId" | "version">,
  options: DaemonMcpServerOptions = {}
): McpServer {
  const server = new McpServer(
    {
      name: options.name ?? "remote-agent-daemon",
      version: options.version ?? config.version
    },
    {
      instructions: [
        "Use executors.list or executors.find to discover candidate executors.",
        "Use executors.get to inspect one executor's full details, including its executor instruction.",
        "When an executor's environment or intended use is clearly known but its executor instruction is missing or outdated, call executor.instruction.set with the full replacement instruction.",
        "Do not guess executor instructions. Only set them when the user or confirmed execution context provides enough information.",
        "Use remote.* tools for single-executor command execution through the daemon."
      ].join(" ")
    }
  );

  const registerTool = (
    name: string,
    toolConfig: {
      description: string;
      inputSchema?: Record<string, unknown>;
      annotations?: Record<string, unknown>;
    },
    handler: (args: unknown) => Promise<CallToolResult>
  ): void => {
    (server.registerTool as (toolName: string, config: unknown, cb: unknown) => void)(name, toolConfig, handler);
  };

  registerTool(
    "executors.list",
    {
      description: "List the current executor inventory known to the daemon.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true
      }
    },
    async (): Promise<CallToolResult> => {
      const executors = daemon.listExecutors();
      return toolResult(summarizeExecutorList(executors), {
        daemonId: config.daemonId,
        executors
      });
    }
  );

  registerTool(
    "executors.get",
    {
      description: "Get the full registry record for one executor.",
      inputSchema: executorsGetInputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const { executorId } = args as ExecutorsGetArgs;
      const executor = daemon.getExecutor(executorId);
      if (!executor) {
        return toolError(`Executor ${executorId} was not found.`, {
          executorId
        });
      }

      const instruction = daemon.getExecutorInstruction(executorId);
      return toolResult(`Executor ${executorId} is ${executor.connectivity}.`, {
        executor: annotateExecutor(executor, instruction)
      });
    }
  );

  registerTool(
    "executor.instruction.set",
    {
      description: "Replace the full executor instruction for one executor known to the daemon.",
      inputSchema: executorInstructionSetInputSchema,
      annotations: {
        destructiveHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const { executorId, instruction } = args as ExecutorInstructionSetArgs;
      try {
        const record = daemon.setExecutorInstruction(executorId, instruction);
        return toolResult(`Replaced executor instruction for ${executorId}.`, {
          executorInstruction: record
        });
      } catch (error) {
        return toolError(formatError(error), {
          executorId
        });
      }
    }
  );

  registerTool(
    "executors.find",
    {
      description: "Filter executors by identity, platform, connectivity, workload, or tags.",
      inputSchema: executorsFindInputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const normalizedFilters = args as DiscoveryFilters;
      const executors = daemon.snapshotExecutors().filter((record) => matchesExecutorFilters(record, normalizedFilters));
      return toolResult(summarizeExecutorMatches(executors, normalizedFilters), {
        count: executors.length,
        executors
      });
    }
  );

  registerTool(
    "remote.run",
    {
      description: "Run one command on one executor through the daemon.",
      inputSchema: remoteRunInputSchema,
      annotations: {
        destructiveHint: true,
        openWorldHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const { executorId, waitForCompletion, ...runArgs } = args as RemoteRunToolArgs;
      let routed: RoutedTaskRun;
      try {
        routed = daemon.beginTaskRun(executorId, runArgs);
      } catch (error) {
        return toolError(formatError(error), {
          executorId,
          status: "rejected"
        });
      }

      if (waitForCompletion === false) {
        return toolResult(`Accepted remote.run ${routed.requestId} on ${executorId}.`, {
          request: daemon.getRequest(routed.requestId) ?? null
        });
      }

      try {
        await routed.completion;
      } catch (error) {
        return toolError(formatError(error), {
          request: daemon.getRequest(routed.requestId) ?? null
        });
      }

      return toolResult(`Completed remote.run ${routed.requestId} on ${executorId}.`, {
        request: daemon.getRequest(routed.requestId) ?? null
      });
    }
  );

  registerTool(
    "remote.request_status",
    {
      description: "Inspect the current daemon-side state for one remote request.",
      inputSchema: remoteRequestStatusInputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const { requestId } = args as RemoteRequestStatusArgs;
      const request = daemon.getRequest(requestId);
      if (!request) {
        return toolError(`Request ${requestId} was not found.`, {
          requestId
        });
      }

      return toolResult(summarizeRequest(request), {
        request
      });
    }
  );

  registerTool(
    "remote.cancel",
    {
      description: "Cancel a pending remote.run request.",
      inputSchema: remoteCancelInputSchema,
      annotations: {
        destructiveHint: true
      }
    },
    async (args: unknown): Promise<CallToolResult> => {
      const { requestId, reason } = args as RemoteCancelArgs;
      const request = daemon.getRequest(requestId);
      if (!request) {
        return toolError(`Request ${requestId} was not found.`, {
          requestId
        });
      }

      if (request.status !== "pending") {
        return toolResult(`Request ${requestId} is already ${request.status}.`, {
          cancelled: false,
          request
        });
      }

      try {
        await daemon.cancelTask(requestId, reason);
      } catch (error) {
        return toolError(formatError(error), {
          request: daemon.getRequest(requestId) ?? request
        });
      }

      return toolResult(`Cancellation routed for request ${requestId}.`, {
        cancelled: true,
        request: daemon.getRequest(requestId) ?? request
      });
    }
  );

  return server;
}

function summarizeExecutorList(executors: ExecutorInventoryRecord[]): string {
  if (executors.length === 0) {
    return "No executors are currently registered.";
  }

  return `Found ${executors.length} executor(s): ${executors.map((executor) => executor.executorId).join(", ")}.`;
}

function summarizeExecutorMatches(executors: RegistryRecord[], filters: DiscoveryFilters): string {
  if (executors.length === 0) {
    return `No executors matched filters ${JSON.stringify(filters)}.`;
  }

  return `Matched ${executors.length} executor(s): ${executors.map((executor) => executor.executorId).join(", ")}.`;
}

function summarizeRequest(request: RemoteTaskRunSnapshot): string {
  if (request.status === "pending") {
    return `Request ${request.requestId} is pending on ${request.executorId}.`;
  }

  if (request.status === "failed") {
    return `Request ${request.requestId} failed on ${request.executorId}: ${request.errorMessage}`;
  }

  return `Request ${request.requestId} completed on ${request.executorId} with ok=${request.ok}.`;
}

function annotateExecutor(
  executor: RegistryRecord,
  instruction: ExecutorInstructionRecord | undefined
): RegistryRecord & {
  instruction: string | null;
  instructionUpdatedAt?: string | undefined;
} {
  return {
    ...executor,
    instruction: instruction?.instruction ?? null,
    instructionUpdatedAt: instruction?.updatedAt
  };
}

function matchesExecutorFilters(record: RegistryRecord, filters: DiscoveryFilters): boolean {
  if (filters.executorId && record.executorId !== filters.executorId) {
    return false;
  }

  if (filters.hostname && record.hostname !== filters.hostname) {
    return false;
  }

  if (filters.os && record.os !== filters.os) {
    return false;
  }

  if (filters.arch && record.arch !== filters.arch) {
    return false;
  }

  if (filters.connectivity && record.connectivity !== filters.connectivity) {
    return false;
  }

  if (filters.workload && record.workload !== filters.workload) {
    return false;
  }

  if (!filters.tags) {
    return true;
  }

  return Object.entries(filters.tags).every(([key, value]) => record.tags[key] === value);
}

function toolResult(text: string, structuredContent: Record<string, unknown>): CallToolResult {
  return {
    content: [textContent(text)],
    structuredContent
  };
}

function toolError(message: string, structuredContent: Record<string, unknown>): CallToolResult {
  return {
    isError: true,
    content: [textContent(message)],
    structuredContent
  };
}

function textContent(text: string): { type: "text"; text: string } {
  return {
    type: "text",
    text
  };
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

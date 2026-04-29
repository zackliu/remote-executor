import { randomUUID } from "node:crypto";

import { WebPubSubClient, type OnConnectedArgs, type OnGroupDataMessageArgs, type OnStoppedArgs, type SendMessageError } from "@azure/web-pubsub-client";
import {
  parseProtocolMessage,
  streamChunkMessageSchema,
  streamCloseMessageSchema,
  streamOpenMessageSchema,
  toolAckMessageSchema,
  toolErrorMessageSchema,
  toolResultMessageSchema,
  type ProtocolMessage,
  type ToolInvocation
} from "@remote-agent/contracts";

import { createClientAccessCredential, type ExecutorConfig } from "./config";
import { buildHeartbeatMessage, buildHelloMessage, DISCOVERY_GROUP, getExecutorGroup, getExecutorGroups, isDiscoveryProbe } from "./discovery";
import { ExecutorLogger } from "./logger";
import { startTaskRun, UnsupportedTaskRunError, type StartedTask } from "./task-runner";

export class ExecutorStartupError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "ExecutorStartupError";
  }
}

export class RemoteExecutor {
  private readonly client: WebPubSubClient;
  private readonly logger: ExecutorLogger;
  private readonly baselineGroups: string[];
  private readonly runningTasks = new Map<string, StartedTask>();
  private readonly preCancelledRequests = new Map<string, string | undefined>();
  private readonly streamSequences = new Map<string, { stdout: number; stderr: number }>();

  private heartbeatTimer: NodeJS.Timeout | undefined;
  private stopRequested = false;
  private started = false;
  private startReady = createDeferred<void>();
  private runStopped = createDeferred<void>();

  constructor(private readonly config: ExecutorConfig, logger?: ExecutorLogger) {
    this.logger = logger ?? new ExecutorLogger();
    this.baselineGroups = getExecutorGroups(config.executorId);
    const credential = createClientAccessCredential(config);
    this.client = typeof credential === "string"
      ? new WebPubSubClient(credential, {
          autoReconnect: true,
          autoRejoinGroups: false
        })
      : new WebPubSubClient(credential, {
          autoReconnect: true,
          autoRejoinGroups: false
        });

    this.client.on("connected", (event) => {
      void this.handleConnected(event);
    });
    this.client.on("disconnected", (event) => {
      this.stopHeartbeat();
      this.logger.warn("webpubsub disconnected", {
        executorId: this.config.executorId,
        connectionId: event.connectionId,
        message: event.message?.message
      });
    });
    this.client.on("group-message", (event) => {
      void this.handleGroupMessage(event);
    });
    this.client.on("stopped", (_event) => {
      this.handleStopped();
    });
    this.client.on("rejoin-group-failed", (event) => {
      this.logger.warn("webpubsub group rejoin failed", {
        executorId: this.config.executorId,
        group: event.group,
        error: event.error.message
      });
    });
  }

  async start(): Promise<void> {
    this.logger.info("executor starting", {
      executorId: this.config.executorId,
      connection: this.config.connectionLabel,
      authMode: this.config.authMode,
      heartbeatIntervalMs: this.config.heartbeatIntervalMs
    });

    try {
      await this.client.start();
      await this.startReady.promise;
    } catch (error) {
      throw new ExecutorStartupError("Executor failed during Web PubSub startup.", error);
    }
  }

  async runUntilStopped(): Promise<void> {
    await this.start();
    await this.runStopped.promise;
  }

  stop(): void {
    if (this.stopRequested) {
      return;
    }

    this.stopRequested = true;
    this.stopHeartbeat();
    this.client.stop();
  }

  private async handleConnected(event: OnConnectedArgs): Promise<void> {
    this.logger.info("webpubsub connected", {
      executorId: this.config.executorId,
      connectionId: event.connectionId,
      userId: event.userId
    });

    try {
      await this.ensureBaselineGroups();
      await this.publishHello();
      this.startHeartbeat();
      if (!this.started) {
        this.started = true;
        this.startReady.resolve();
      }
    } catch (error) {
      this.logger.error("executor bootstrap failed", {
        executorId: this.config.executorId,
        error: formatError(error)
      });

      if (!this.started) {
        this.startReady.reject(error);
      }

      this.stop();
    }
  }

  private async handleGroupMessage(event: OnGroupDataMessageArgs): Promise<void> {
    if (event.message.dataType !== "json") {
      return;
    }

    try {
      const parsed = parseProtocolMessage(event.message.data);
      if (isDiscoveryProbe(parsed)) {
        this.logger.info("discovery probe received", {
          executorId: this.config.executorId,
          group: event.message.group
        });
        await this.publishHello();
        return;
      }

      await this.handleProtocolMessage(parsed, event.message.group);
    } catch (error) {
      this.logger.warn("ignored invalid group message", {
        executorId: this.config.executorId,
        group: event.message.group,
        error: formatError(error)
      });
    }
  }

  private async handleProtocolMessage(message: ProtocolMessage, group: string): Promise<void> {
    if (group !== getExecutorGroup(this.config.executorId)) {
      return;
    }

    if (message.type === "tool.invoke") {
      await this.handleToolInvoke(message);
      return;
    }

    if (message.type === "tool.cancel") {
      await this.handleToolCancel(message);
      return;
    }
  }

  private async handleToolInvoke(message: Extract<ProtocolMessage, { type: "tool.invoke" }>): Promise<void> {
    if (message.to.id !== this.config.executorId) {
      return;
    }

    if (message.body.tool !== "task.run") {
      await this.publishToolError(
        message.requestId,
        message.replyTo.group,
        message.body.tool,
        "UNSUPPORTED_TOOL",
        `Tool ${message.body.tool} is not supported by the executor.`
      );
      return;
    }

    const preCancelledReason = this.consumePreCancelledRequest(message.requestId);
    if (preCancelledReason !== undefined) {
      await this.publishCancelledTaskRun(
        message.requestId,
        message.replyTo.group,
        preCancelledReason
      );
      this.logger.info("task.run skipped because cancel arrived first", {
        executorId: this.config.executorId,
        requestId: message.requestId
      });
      return;
    }

    try {
      const task = startTaskRun(message.requestId, message.body.args, {
        onStdout: (chunk) => {
          void this.publishStreamChunk(message.requestId, message.replyTo.group, "stdout", chunk);
        },
        onStderr: (chunk) => {
          void this.publishStreamChunk(message.requestId, message.replyTo.group, "stderr", chunk);
        },
        onClose: (result) => {
          this.runningTasks.delete(message.requestId);
          this.streamSequences.delete(message.requestId);
          void (async () => {
            await this.publishHeartbeat();
            await this.publishStreamClose(message.requestId, message.replyTo.group, "stdout");
            await this.publishStreamClose(message.requestId, message.replyTo.group, "stderr");
            await this.publishTaskRunResult(message.requestId, message.replyTo.group, result.ok, result.exitCode, result.durationMs);
          })();
        },
        onError: (error) => {
          this.runningTasks.delete(message.requestId);
          this.streamSequences.delete(message.requestId);
          void (async () => {
            await this.publishHeartbeat();
            await this.publishStreamClose(message.requestId, message.replyTo.group, "stdout");
            await this.publishStreamClose(message.requestId, message.replyTo.group, "stderr");
            await this.publishToolError(
              message.requestId,
              message.replyTo.group,
              "task.run",
              "TASK_RUN_FAILED",
              error.message
            );
          })();
        }
      });

      this.runningTasks.set(message.requestId, task);
      this.streamSequences.set(message.requestId, { stdout: 0, stderr: 0 });
      const queuedCancelReason = this.consumePreCancelledRequest(message.requestId);
      if (queuedCancelReason !== undefined) {
        task.cancel(queuedCancelReason);
      }
      await this.publishToolAck(message.requestId, message.replyTo.group, "task.run", task.taskId);
      await this.publishStreamOpen(message.requestId, message.replyTo.group, "stdout");
      await this.publishStreamOpen(message.requestId, message.replyTo.group, "stderr");
      this.logger.info("task.run started", {
        executorId: this.config.executorId,
        requestId: message.requestId,
        taskId: task.taskId
      });
      await this.publishHeartbeat();
    } catch (error) {
      const code = error instanceof UnsupportedTaskRunError ? "UNSUPPORTED_TASK_RUN" : "TASK_RUN_FAILED";
      await this.publishToolError(
        message.requestId,
        message.replyTo.group,
        "task.run",
        code,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  private async handleToolCancel(message: Extract<ProtocolMessage, { type: "tool.cancel" }>): Promise<void> {
    const runningTask = this.runningTasks.get(message.requestId);
    if (!runningTask) {
      this.preCancelledRequests.set(message.requestId, message.body.reason);
      this.logger.info("task.cancel queued before task.run start", {
        executorId: this.config.executorId,
        requestId: message.requestId
      });
      return;
    }

    runningTask.cancel(message.body.reason);
    this.logger.info("task.cancel received", {
      executorId: this.config.executorId,
      requestId: message.requestId
    });
  }

  private async publishToolAck(
    requestId: string,
    group: string,
    tool: ToolInvocation["tool"],
    executorTaskId?: string
  ): Promise<void> {
    const message = toolAckMessageSchema.parse({
      v: 1,
      type: "tool.ack",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      body: {
        tool,
        acceptedAt: new Date().toISOString(),
        executorTaskId
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private consumePreCancelledRequest(requestId: string): string | undefined {
    if (!this.preCancelledRequests.has(requestId)) {
      return undefined;
    }

    const reason = this.preCancelledRequests.get(requestId) ?? "cancelled before task.run started";
    this.preCancelledRequests.delete(requestId);
    return reason;
  }

  private async publishCancelledTaskRun(requestId: string, group: string, reason: string): Promise<void> {
    await this.publishToolAck(requestId, group, "task.run");
    await this.publishStreamOpen(requestId, group, "stdout");
    await this.publishStreamOpen(requestId, group, "stderr");
    await this.publishStreamChunk(requestId, group, "stderr", `${reason}\n`);
    await this.publishStreamClose(requestId, group, "stdout");
    await this.publishStreamClose(requestId, group, "stderr");
    await this.publishTaskRunResult(requestId, group, false, null, 0);
  }

  private async publishStreamOpen(requestId: string, group: string, stream: "stdout" | "stderr"): Promise<void> {
    const message = streamOpenMessageSchema.parse({
      v: 1,
      type: "stream.open",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      body: {
        stream,
        encoding: "utf-8"
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private async publishStreamChunk(requestId: string, group: string, stream: "stdout" | "stderr", data: string): Promise<void> {
    const sequences = this.streamSequences.get(requestId) ?? { stdout: 0, stderr: 0 };
    const sequence = sequences[stream];
    sequences[stream] += 1;
    this.streamSequences.set(requestId, sequences);
    const message = streamChunkMessageSchema.parse({
      v: 1,
      type: "stream.chunk",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      seq: sequence,
      body: {
        stream,
        encoding: "utf-8",
        data
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private async publishStreamClose(requestId: string, group: string, stream: "stdout" | "stderr"): Promise<void> {
    const message = streamCloseMessageSchema.parse({
      v: 1,
      type: "stream.close",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      body: {
        stream
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private async publishTaskRunResult(
    requestId: string,
    group: string,
    ok: boolean,
    exitCode: number | null,
    durationMs: number
  ): Promise<void> {
    const message = toolResultMessageSchema.parse({
      v: 1,
      type: "tool.result",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      body: {
        tool: "task.run",
        result: {
          ok,
          exitCode,
          durationMs,
          artifacts: []
        }
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private async publishToolError(
    requestId: string,
    group: string,
    tool: ToolInvocation["tool"],
    code: string,
    errorMessage: string
  ): Promise<void> {
    const message = toolErrorMessageSchema.parse({
      v: 1,
      type: "tool.error",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "executor",
        id: this.config.executorId
      },
      ts: new Date().toISOString(),
      body: {
        tool,
        code,
        message: errorMessage,
        retriable: false
      }
    });

    await this.client.sendToGroup(group, message, "json", { noEcho: true });
  }

  private handleStopped(_event?: OnStoppedArgs): void {
    this.stopHeartbeat();
    this.logger.info("executor stopped", {
      executorId: this.config.executorId
    });

    if (!this.started && !this.startReady.settled) {
      this.startReady.reject(new Error("Web PubSub client stopped before startup completed."));
    }

    this.runStopped.resolve();
  }

  private async ensureBaselineGroups(): Promise<void> {
    if (this.config.joinStrategy === "token-groups") {
      this.logger.info("baseline groups provisioned by token", {
        executorId: this.config.executorId,
        groups: this.baselineGroups
      });
      return;
    }

    for (const group of this.baselineGroups) {
      await this.client.joinGroup(group);
      this.logger.info("joined group", {
        executorId: this.config.executorId,
        group
      });
    }
  }

  private async publishHello(): Promise<void> {
    const message = buildHelloMessage(this.config);
    await this.client.sendToGroup(DISCOVERY_GROUP, message, "json", { noEcho: true });
    this.logger.info("hello published", {
      executorId: this.config.executorId,
      group: DISCOVERY_GROUP
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.publishHeartbeat();
    }, this.config.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private async publishHeartbeat(): Promise<void> {
    try {
      const runningRequests = this.runningTasks.size;
      const message = buildHeartbeatMessage(
        this.config,
        runningRequests > 0 ? "busy" : "idle",
        runningRequests
      );
      await this.client.sendToGroup(DISCOVERY_GROUP, message, "json", { noEcho: true });
      this.logger.info("heartbeat published", {
        executorId: this.config.executorId,
        group: DISCOVERY_GROUP,
        workload: runningRequests > 0 ? "busy" : "idle",
        runningRequests
      });
    } catch (error) {
      this.logger.error("heartbeat publish failed", {
        executorId: this.config.executorId,
        error: formatError(error)
      });
      this.stop();
    }
  }
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  settled: boolean;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  let settled = false;

  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = (value) => {
      settled = true;
      innerResolve(value);
    };
    reject = (reason) => {
      settled = true;
      innerReject(reason);
    };
  });

  return {
    promise,
    resolve,
    reject,
    get settled() {
      return settled;
    }
  };
}

function formatError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const sendMessageError = error as SendMessageError & {
      ackId?: number;
      errorDetail?: { name?: string; message?: string };
    };

    return {
      name: sendMessageError.name,
      message: sendMessageError.message,
      ackId: sendMessageError.ackId,
      errorDetail: sendMessageError.errorDetail
    };
  }

  return {
    message: String(error)
  };
}

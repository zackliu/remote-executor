import { randomUUID } from "node:crypto";

import { WebPubSubClient, type OnConnectedArgs, type OnGroupDataMessageArgs } from "@azure/web-pubsub-client";
import type { WebPubSubGroup } from "@azure/web-pubsub";
import { parseProtocolMessage, toolCancelMessageSchema, type ProtocolMessage } from "@remote-agent/contracts";

import { createDaemonClientCredential, createDaemonServiceClient, type DaemonConfig } from "./config";
import { buildDiscoveryProbeMessage, DISCOVERY_GROUP, isExecutorDiscoveryMessage } from "./discovery";
import { DaemonLogger } from "./logger";
import {
  applyPendingTaskMessage,
  buildTaskRunInvokeMessage,
  canHandlePendingTaskMessage,
  getExecutorControlGroup,
  type PendingTaskRun,
  type RemoteTaskRunSnapshot,
  type RemoteRunArgs,
  type RemoteRunCompletion,
  type RoutedTaskRun,
  snapshotCompletedTaskRun,
  snapshotFailedTaskRun,
  snapshotPendingTaskRun
} from "./request-router";
import { ExecutorInstructionStore, type ExecutorInstructionRecord } from "./executor-instruction-store";
import { type ExecutorInventoryRecord, ExecutorRegistry } from "./registry";

export class DaemonStartupError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "DaemonStartupError";
  }
}

export class RemoteDaemon {
  private readonly client: WebPubSubClient;
  private readonly logger: DaemonLogger;
  private readonly registry: ExecutorRegistry;
  private readonly discoveryGroupClient: WebPubSubGroup;
  private readonly serviceClient;
  private readonly pendingRequests = new Map<string, PendingTaskRun>();
  private readonly completedRequests = new Map<string, RemoteTaskRunSnapshot>();
  private readonly instructionStore = new ExecutorInstructionStore();

  private inventoryLogTimer: NodeJS.Timeout | undefined;
  private registryRefreshTimer: NodeJS.Timeout | undefined;
  private started = false;
  private stopRequested = false;
  private startReady = createDeferred<void>();
  private runStopped = createDeferred<void>();

  constructor(private readonly config: DaemonConfig, logger?: DaemonLogger) {
    this.logger = logger ?? new DaemonLogger();
    this.registry = new ExecutorRegistry({
      heartbeatIntervalMs: config.executorHeartbeatIntervalMs,
      suspectAfterMs: config.suspectAfterMs,
      offlineAfterMs: config.offlineAfterMs
    });
    this.serviceClient = createDaemonServiceClient(config);
    this.discoveryGroupClient = this.serviceClient.group(DISCOVERY_GROUP);
    this.client = new WebPubSubClient(createDaemonClientCredential(config), {
      autoReconnect: true,
      autoRejoinGroups: false
    });

    this.client.on("connected", (event) => {
      void this.handleConnected(event);
    });
    this.client.on("disconnected", (event) => {
      this.logger.warn("webpubsub disconnected", {
        daemonId: this.config.daemonId,
        connectionId: event.connectionId,
        message: event.message?.message
      });
    });
    this.client.on("group-message", (event) => {
      void this.handleGroupMessage(event);
    });
    this.client.on("stopped", () => {
      this.handleStopped();
    });
  }

  async start(): Promise<void> {
    this.logger.info("daemon starting", {
      daemonId: this.config.daemonId,
      connection: this.config.connectionLabel,
      inventoryLogIntervalMs: this.config.inventoryLogIntervalMs,
      registryRefreshIntervalMs: this.config.registryRefreshIntervalMs
    });

    try {
      await this.client.start();
      await this.startReady.promise;
    } catch (error) {
      throw new DaemonStartupError("Daemon failed during Web PubSub startup.", error);
    }
  }

  async runUntilStopped(): Promise<void> {
    await this.start();
    await this.runStopped.promise;
  }

  async waitUntilStopped(): Promise<void> {
    await this.runStopped.promise;
  }

  listExecutors(): ExecutorInventoryRecord[] {
    return this.registry.inventorySummary();
  }

  snapshotExecutors() {
    return this.registry.snapshot();
  }

  getExecutor(executorId: string) {
    return this.registry.get(executorId);
  }

  getExecutorInstruction(executorId: string): ExecutorInstructionRecord | undefined {
    return this.instructionStore.get(executorId);
  }

  setExecutorInstruction(executorId: string, instruction: string): ExecutorInstructionRecord {
    const executor = this.registry.get(executorId);
    if (!executor) {
      throw new Error(`Executor ${executorId} is not in the registry.`);
    }

    return this.instructionStore.set(executorId, instruction);
  }

  getRequest(requestId: string): RemoteTaskRunSnapshot | undefined {
    const pending = this.pendingRequests.get(requestId);
    if (pending) {
      return snapshotPendingTaskRun(pending);
    }

    return this.completedRequests.get(requestId);
  }

  async waitForExecutor(executorId: string, timeoutMs: number = 10_000): Promise<void> {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      const executor = this.registry.snapshot().find((record) => record.executorId === executorId);
      if (executor && executor.connectivity === "online") {
        return;
      }

      await delay(200);
    }

    throw new Error(`Executor ${executorId} did not become available within ${timeoutMs}ms.`);
  }

  beginTaskRun(executorId: string, args: RemoteRunArgs): RoutedTaskRun {
    const executor = this.registry.snapshot().find((record) => record.executorId === executorId);
    if (!executor) {
      throw new Error(`Executor ${executorId} is not in the registry.`);
    }

    if (executor.connectivity !== "online") {
      throw new Error(`Executor ${executorId} is not online.`);
    }

    const invokeMessage = buildTaskRunInvokeMessage(this.config, executorId, args);
    const controlGroup = this.serviceClient.group(getExecutorControlGroup(executorId));

    const completion = new Promise<RemoteRunCompletion>((resolve, reject) => {
      this.pendingRequests.set(invokeMessage.requestId, {
        requestId: invokeMessage.requestId,
        executorId,
        startedAt: invokeMessage.ts,
        stdout: "",
        stderr: "",
        ackedAt: null,
        openedStreams: new Set<string>(),
        closedStreams: new Set<string>(),
        resolve,
        reject
      });
    });

    void controlGroup.sendToAll(invokeMessage).then(() => {
      this.logger.info("task.run routed", {
        daemonId: this.config.daemonId,
        requestId: invokeMessage.requestId,
        executorId
      });
    }).catch((error) => {
      const pending = this.pendingRequests.get(invokeMessage.requestId);
      this.pendingRequests.delete(invokeMessage.requestId);
      if (pending) {
        this.completedRequests.set(invokeMessage.requestId, snapshotFailedTaskRun(pending, error));
      }
      pending?.reject(error);
    });

    return {
      requestId: invokeMessage.requestId,
      completion
    };
  }

  async runTask(executorId: string, args: RemoteRunArgs): Promise<RemoteRunCompletion> {
    const routed = this.beginTaskRun(executorId, args);
    return await routed.completion;
  }

  async cancelTask(requestId: string, reason?: string): Promise<void> {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      throw new Error(`Request ${requestId} is not pending.`);
    }

    const controlGroup = this.serviceClient.group(getExecutorControlGroup(pending.executorId));
    const cancelMessage = toolCancelMessageSchema.parse({
      v: 1,
      type: "tool.cancel",
      messageId: randomUUID(),
      requestId,
      from: {
        kind: "daemon",
        id: this.config.daemonId
      },
      to: {
        kind: "executor",
        id: pending.executorId
      },
      ts: new Date().toISOString(),
      body: {
        reason
      }
    });

    await controlGroup.sendToAll(cancelMessage);
    this.logger.info("task.cancel routed", {
      daemonId: this.config.daemonId,
      requestId,
      executorId: pending.executorId
    });
  }

  stop(): void {
    if (this.stopRequested) {
      return;
    }

    this.stopRequested = true;
    this.stopTimers();
    this.client.stop();
  }

  private async handleConnected(event: OnConnectedArgs): Promise<void> {
    this.logger.info("webpubsub connected", {
      daemonId: this.config.daemonId,
      connectionId: event.connectionId,
      userId: event.userId
    });

    try {
      await this.publishDiscoveryProbe();
      this.startTimers();
      this.logInventory("startup");

      if (!this.started) {
        this.started = true;
        this.startReady.resolve();
      }
    } catch (error) {
      this.logger.error("daemon bootstrap failed", {
        daemonId: this.config.daemonId,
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

    let parsed: ProtocolMessage;
    try {
      parsed = parseProtocolMessage(event.message.data);
    } catch (error) {
      this.logger.warn("ignored invalid group message", {
        daemonId: this.config.daemonId,
        group: event.message.group,
        error: formatError(error)
      });
      return;
    }

    if (!isExecutorDiscoveryMessage(parsed)) {
      if (canHandlePendingTaskMessage(parsed)) {
        this.handlePendingTaskMessage(parsed);
      }
      return;
    }

    const update = this.registry.ingest(parsed);
    if (!update.changed) {
      if (update.reason === "unknown-executor") {
        return;
      }

      this.logger.warn("ignored registry message", {
        daemonId: this.config.daemonId,
        type: parsed.type,
        reason: update.reason
      });
      return;
    }

    this.logger.info("registry updated", {
      daemonId: this.config.daemonId,
      type: parsed.type,
      executorId: update.record.executorId,
      connectivity: update.record.connectivity,
      workload: update.record.workload
    });
    this.logInventory(parsed.type);
  }

  private handleStopped(): void {
    this.stopTimers();
    this.logger.info("daemon stopped", {
      daemonId: this.config.daemonId
    });

    if (!this.started && !this.startReady.settled) {
      this.startReady.reject(new Error("Web PubSub client stopped before daemon startup completed."));
    }

    this.runStopped.resolve();
  }

  private async publishDiscoveryProbe(): Promise<void> {
    const probe = buildDiscoveryProbeMessage(this.config);
    await this.discoveryGroupClient.sendToAll(probe);
    this.logger.info("discovery probe published", {
      daemonId: this.config.daemonId,
      group: DISCOVERY_GROUP
    });
  }

  private startTimers(): void {
    this.stopTimers();

    this.inventoryLogTimer = setInterval(() => {
      this.logInventory("periodic");
    }, this.config.inventoryLogIntervalMs);

    this.registryRefreshTimer = setInterval(() => {
      const updates = this.registry.refresh();
      if (updates.length > 0) {
        for (const update of updates) {
          this.logger.info("registry connectivity refreshed", {
            daemonId: this.config.daemonId,
            executorId: update.record.executorId,
            connectivity: update.record.connectivity
          });
        }
        this.logInventory("refresh");
      }
    }, this.config.registryRefreshIntervalMs);
  }

  private stopTimers(): void {
    if (this.inventoryLogTimer) {
      clearInterval(this.inventoryLogTimer);
      this.inventoryLogTimer = undefined;
    }

    if (this.registryRefreshTimer) {
      clearInterval(this.registryRefreshTimer);
      this.registryRefreshTimer = undefined;
    }
  }

  private logInventory(reason: string): void {
    this.logger.info("inventory snapshot", {
      daemonId: this.config.daemonId,
      reason,
      executors: this.registry.inventorySummary()
    });
  }

  private handlePendingTaskMessage(message: ProtocolMessage): void {
    const requestId = message.requestId;
    if (!requestId) {
      return;
    }

    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }

    try {
      const completion = applyPendingTaskMessage(pending, message);
      if (!completion) {
        return;
      }

      this.pendingRequests.delete(requestId);
      this.completedRequests.set(requestId, snapshotCompletedTaskRun(pending, completion));
      pending.resolve(completion);
      this.logger.info("task.run completed", {
        daemonId: this.config.daemonId,
        requestId,
        executorId: completion.executorId,
        ok: completion.ok,
        exitCode: completion.exitCode
      });
    } catch (error) {
      this.pendingRequests.delete(requestId);
      this.completedRequests.set(requestId, snapshotFailedTaskRun(pending, error));
      pending.reject(error);
      this.logger.error("task.run failed", {
        daemonId: this.config.daemonId,
        requestId,
        executorId: pending.executorId,
        error: formatError(error)
      });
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function formatError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message
    };
  }

  return {
    message: String(error)
  };
}

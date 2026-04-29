import {
  applyCapabilities,
  applyGoodbye,
  applyHeartbeat,
  applyHello,
  refreshConnectivity,
  registryLeasePolicySchema,
  type ProtocolMessage,
  type RegistryLeasePolicy,
  type RegistryRecord
} from "@remote-agent/contracts";

export type RegistryUpdate =
  | { changed: false; reason: "ignored" | "unknown-executor" }
  | { changed: true; reason: "hello" | "heartbeat" | "capabilities" | "goodbye" | "refresh"; record: RegistryRecord };

export type ChangedRegistryUpdate = Extract<RegistryUpdate, { changed: true }>;

export type ExecutorInventoryRecord = {
  executorId: string;
  hostname: string;
  os: string;
  arch: string;
  version: string;
  connectivity: RegistryRecord["connectivity"];
  workload: RegistryRecord["workload"];
  runningRequests: number;
  lastSeenAt: string;
  lastHelloAt: string;
  lastCapabilitiesAt?: string | undefined;
  tags: Record<string, string>;
};

export class ExecutorRegistry {
  private readonly records = new Map<string, RegistryRecord>();
  private readonly leasePolicy: RegistryLeasePolicy;

  constructor(leasePolicy: Partial<RegistryLeasePolicy>) {
    this.leasePolicy = registryLeasePolicySchema.parse(leasePolicy);
  }

  ingest(message: ProtocolMessage, at: Date = new Date()): RegistryUpdate {
    switch (message.type) {
      case "executor.hello": {
        const current = this.records.get(message.body.executorId);
        const next = current
          ? applyHello(current, message.body, at)
          : applyHello(undefined, message.body, at);
        const withLease = { ...next, leasePolicy: this.leasePolicy };
        this.records.set(message.body.executorId, withLease);
        return { changed: true, reason: "hello", record: withLease };
      }
      case "executor.heartbeat": {
        const current = this.records.get(message.body.executorId);
        if (!current) {
          return { changed: false, reason: "unknown-executor" };
        }

        const next = applyHeartbeat(current, message.body, at);
        this.records.set(message.body.executorId, next);
        return { changed: true, reason: "heartbeat", record: next };
      }
      case "executor.capabilities": {
        const current = this.records.get(message.body.executorId);
        if (!current) {
          return { changed: false, reason: "unknown-executor" };
        }

        const next = applyCapabilities(current, message.body, at);
        this.records.set(message.body.executorId, next);
        return { changed: true, reason: "capabilities", record: next };
      }
      case "executor.goodbye": {
        const current = this.records.get(message.body.executorId);
        if (!current) {
          return { changed: false, reason: "unknown-executor" };
        }

        const next = applyGoodbye(current, message.body, at);
        this.records.set(message.body.executorId, next);
        return { changed: true, reason: "goodbye", record: next };
      }
      default:
        return { changed: false, reason: "ignored" };
    }
  }

  refresh(now: Date = new Date()): ChangedRegistryUpdate[] {
    const updates: ChangedRegistryUpdate[] = [];

    for (const [executorId, record] of this.records.entries()) {
      const next = refreshConnectivity(record, now);
      if (next.connectivity !== record.connectivity) {
        this.records.set(executorId, next);
        updates.push({ changed: true, reason: "refresh", record: next });
      }
    }

    return updates;
  }

  snapshot(): RegistryRecord[] {
    return Array.from(this.records.values()).sort((left, right) => left.executorId.localeCompare(right.executorId));
  }

  get(executorId: string): RegistryRecord | undefined {
    return this.records.get(executorId);
  }

  inventorySummary(): ExecutorInventoryRecord[] {
    return this.snapshot().map((record) => ({
      executorId: record.executorId,
      hostname: record.hostname,
      os: record.os,
      arch: record.arch,
      version: record.version,
      connectivity: record.connectivity,
      workload: record.workload,
      runningRequests: record.runningRequests,
      lastSeenAt: record.lastSeenAt,
      lastHelloAt: record.lastHelloAt,
      lastCapabilitiesAt: record.lastCapabilitiesAt,
      tags: record.tags
    }));
  }
}

import { z } from "zod";

import { capabilityManifestSchema } from "./capabilities";
import { executorCapabilitiesMessageSchema, executorGoodbyeMessageSchema, executorHeartbeatMessageSchema, executorHelloMessageSchema } from "./messages";
import { idSchema, isoDateTimeSchema, nonEmptyStringSchema, nonNegativeIntSchema, positiveIntSchema, tagMapSchema } from "./common";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_SUSPECT_AFTER_MS = 45_000;
export const DEFAULT_OFFLINE_AFTER_MS = 90_000;

export const connectivityStateSchema = z.enum(["online", "suspect", "offline"]);
export const workloadStateSchema = z.enum(["idle", "busy"]);

export const registryLeasePolicySchema = z.object({
  heartbeatIntervalMs: positiveIntSchema.default(DEFAULT_HEARTBEAT_INTERVAL_MS),
  suspectAfterMs: positiveIntSchema.default(DEFAULT_SUSPECT_AFTER_MS),
  offlineAfterMs: positiveIntSchema.default(DEFAULT_OFFLINE_AFTER_MS)
}).superRefine((value, ctx) => {
  if (value.suspectAfterMs <= value.heartbeatIntervalMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "suspectAfterMs must be greater than heartbeatIntervalMs",
      path: ["suspectAfterMs"]
    });
  }

  if (value.offlineAfterMs <= value.suspectAfterMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "offlineAfterMs must be greater than suspectAfterMs",
      path: ["offlineAfterMs"]
    });
  }
});

export const registryRecordSchema = z.object({
  executorId: idSchema,
  connectionId: idSchema.optional(),
  hostname: nonEmptyStringSchema,
  os: nonEmptyStringSchema,
  arch: nonEmptyStringSchema,
  version: nonEmptyStringSchema,
  tags: tagMapSchema,
  connectivity: connectivityStateSchema,
  workload: workloadStateSchema,
  runningRequests: nonNegativeIntSchema,
  firstSeenAt: isoDateTimeSchema,
  lastSeenAt: isoDateTimeSchema,
  lastHelloAt: isoDateTimeSchema,
  lastCapabilitiesAt: isoDateTimeSchema.optional(),
  lastGoodbyeAt: isoDateTimeSchema.optional(),
  capabilities: capabilityManifestSchema.optional(),
  leasePolicy: registryLeasePolicySchema
});

export type ConnectivityState = z.infer<typeof connectivityStateSchema>;
export type WorkloadState = z.infer<typeof workloadStateSchema>;
export type RegistryLeasePolicy = z.infer<typeof registryLeasePolicySchema>;
export type RegistryRecord = z.infer<typeof registryRecordSchema>;
export type ExecutorHelloBody = z.infer<typeof executorHelloMessageSchema.shape.body>;
export type ExecutorHeartbeatBody = z.infer<typeof executorHeartbeatMessageSchema.shape.body>;
export type ExecutorGoodbyeBody = z.infer<typeof executorGoodbyeMessageSchema.shape.body>;
export type ExecutorCapabilitiesBody = z.infer<typeof executorCapabilitiesMessageSchema.shape.body>;

function toIso(input: Date | string): string {
  return typeof input === "string" ? input : input.toISOString();
}

function fromIso(value: string): number {
  return Date.parse(value);
}

export function createRegistryRecord(
  hello: ExecutorHelloBody,
  at: Date | string,
  leasePolicy?: Partial<RegistryLeasePolicy>
): RegistryRecord {
  const timestamp = toIso(at);
  const policy = registryLeasePolicySchema.parse(leasePolicy ?? {});

  return registryRecordSchema.parse({
    executorId: hello.executorId,
    hostname: hello.hostname,
    os: hello.os,
    arch: hello.arch,
    version: hello.version,
    tags: hello.tags,
    connectivity: "online",
    workload: "idle",
    runningRequests: 0,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastHelloAt: timestamp,
    leasePolicy: policy
  });
}

export function applyHello(record: RegistryRecord | undefined, hello: ExecutorHelloBody, at: Date | string): RegistryRecord {
  if (!record) {
    return createRegistryRecord(hello, at);
  }

  const timestamp = toIso(at);
  return registryRecordSchema.parse({
    ...record,
    executorId: hello.executorId,
    hostname: hello.hostname,
    os: hello.os,
    arch: hello.arch,
    version: hello.version,
    tags: hello.tags,
    connectivity: "online",
    lastSeenAt: timestamp,
    lastHelloAt: timestamp,
    lastGoodbyeAt: undefined
  });
}

export function applyHeartbeat(record: RegistryRecord, heartbeat: ExecutorHeartbeatBody, at: Date | string): RegistryRecord {
  if (record.executorId !== heartbeat.executorId) {
    throw new Error(`Heartbeat executorId mismatch: expected ${record.executorId}, received ${heartbeat.executorId}`);
  }

  const timestamp = toIso(at);
  return registryRecordSchema.parse({
    ...record,
    connectivity: "online",
    workload: heartbeat.workload,
    runningRequests: heartbeat.runningRequests,
    lastSeenAt: timestamp
  });
}

export function applyCapabilities(record: RegistryRecord, capabilities: ExecutorCapabilitiesBody, at: Date | string): RegistryRecord {
  if (record.executorId !== capabilities.executorId) {
    throw new Error(`Capability manifest executorId mismatch: expected ${record.executorId}, received ${capabilities.executorId}`);
  }

  const timestamp = toIso(at);
  return registryRecordSchema.parse({
    ...record,
    capabilities,
    lastCapabilitiesAt: timestamp,
    lastSeenAt: timestamp,
    connectivity: "online"
  });
}

export function applyGoodbye(record: RegistryRecord, goodbye: ExecutorGoodbyeBody, at: Date | string): RegistryRecord {
  if (record.executorId !== goodbye.executorId) {
    throw new Error(`Goodbye executorId mismatch: expected ${record.executorId}, received ${goodbye.executorId}`);
  }

  const timestamp = toIso(at);
  return registryRecordSchema.parse({
    ...record,
    connectivity: "offline",
    lastSeenAt: timestamp,
    lastGoodbyeAt: timestamp
  });
}

export function deriveConnectivity(record: RegistryRecord, now: Date | string): ConnectivityState {
  if (record.lastGoodbyeAt) {
    const lastGoodbye = fromIso(record.lastGoodbyeAt);
    if (lastGoodbye >= fromIso(record.lastHelloAt)) {
      return "offline";
    }
  }

  const ageMs = fromIso(toIso(now)) - fromIso(record.lastSeenAt);
  if (ageMs >= record.leasePolicy.offlineAfterMs) {
    return "offline";
  }

  if (ageMs >= record.leasePolicy.suspectAfterMs) {
    return "suspect";
  }

  return "online";
}

export function refreshConnectivity(record: RegistryRecord, now: Date | string): RegistryRecord {
  return registryRecordSchema.parse({
    ...record,
    connectivity: deriveConnectivity(record, now)
  });
}

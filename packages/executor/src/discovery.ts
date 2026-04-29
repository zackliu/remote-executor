import { randomUUID } from "node:crypto";

import {
  PROTOCOL_VERSION,
  executorHeartbeatMessageSchema,
  executorHelloMessageSchema,
  type ProtocolMessage
} from "@remote-agent/contracts";

import type { ExecutorConfig } from "./config";

export const DISCOVERY_GROUP = "discovery";

export function getExecutorGroup(executorId: string): string {
  return `executor:${executorId}`;
}

export function getExecutorGroups(executorId: string): string[] {
  return [DISCOVERY_GROUP, getExecutorGroup(executorId)];
}

function createEnvelopeBase(config: ExecutorConfig, now: Date) {
  return {
    v: PROTOCOL_VERSION,
    messageId: randomUUID(),
    from: {
      kind: "executor" as const,
      id: config.executorId
    },
    ts: now.toISOString()
  };
}

export function buildHelloMessage(config: ExecutorConfig, now: Date = new Date()) {
  return executorHelloMessageSchema.parse({
    ...createEnvelopeBase(config, now),
    type: "executor.hello",
    body: {
      executorId: config.executorId,
      hostname: config.hostname,
      os: config.os,
      arch: config.arch,
      version: config.version,
      tags: config.tags,
      joinedGroups: getExecutorGroups(config.executorId)
    }
  });
}

export function buildHeartbeatMessage(
  config: ExecutorConfig,
  workload: "idle" | "busy" = "idle",
  runningRequests: number = 0,
  now: Date = new Date()
) {
  return executorHeartbeatMessageSchema.parse({
    ...createEnvelopeBase(config, now),
    type: "executor.heartbeat",
    body: {
      executorId: config.executorId,
      workload,
      runningRequests
    }
  });
}

export function isDiscoveryProbe(message: unknown): message is ProtocolMessage {
  if (!message || typeof message !== "object") {
    return false;
  }

  const candidate = message as { type?: unknown };
  return candidate.type === "discovery.probe";
}

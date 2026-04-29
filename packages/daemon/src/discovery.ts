import { randomUUID } from "node:crypto";

import {
  PROTOCOL_VERSION,
  discoveryProbeMessageSchema,
  type ProtocolMessage
} from "@remote-agent/contracts";

import type { DaemonConfig } from "./config";

export const DISCOVERY_GROUP = "discovery";

export function buildDiscoveryProbeMessage(config: DaemonConfig, now: Date = new Date()) {
  return discoveryProbeMessageSchema.parse({
    v: PROTOCOL_VERSION,
    type: "discovery.probe",
    messageId: randomUUID(),
    from: {
      kind: "daemon" as const,
      id: config.daemonId
    },
    ts: now.toISOString(),
    body: {}
  });
}

export function isExecutorDiscoveryMessage(message: ProtocolMessage): boolean {
  return [
    "executor.hello",
    "executor.heartbeat",
    "executor.goodbye",
    "executor.capabilities"
  ].includes(message.type);
}

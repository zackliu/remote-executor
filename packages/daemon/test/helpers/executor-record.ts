import type { RegistryRecord } from "@remote-agent/contracts";

export function createExecutorRecord(
  input: Pick<
    RegistryRecord,
    "executorId" | "hostname" | "os" | "arch" | "version" | "connectivity" | "workload" | "tags"
  >
): RegistryRecord {
  const now = new Date("2026-04-21T01:00:00.000Z").toISOString();

  return {
    ...input,
    runningRequests: 0,
    firstSeenAt: now,
    lastSeenAt: now,
    lastHelloAt: now,
    leasePolicy: {
      heartbeatIntervalMs: 15_000,
      suspectAfterMs: 45_000,
      offlineAfterMs: 90_000
    }
  };
}

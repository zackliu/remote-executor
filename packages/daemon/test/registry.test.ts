import test from "node:test";
import assert from "node:assert/strict";

import { buildHeartbeatMessage, buildHelloMessage } from "@remote-agent/executor";

import { ExecutorRegistry } from "../src/registry";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

const executorConfig = {
  executorId: "exec-01",
  connectionString: testWebPubSubConfig.connectionString,
  endpoint: undefined,
  hub: testWebPubSubConfig.hub,
  clientAccessUrl: undefined,
  heartbeatIntervalMs: 15_000,
  tokenExpirationTimeInMinutes: 60,
  version: "0.1.0",
  tags: {
    env: "dev"
  },
  hostname: "vm-build-01",
  os: "linux",
  arch: "x64",
  authMode: "service-client-token" as const,
  joinStrategy: "token-groups" as const,
  connectionLabel: `service-client-token:connection-string#${testWebPubSubConfig.hub}`
};

test("registry tracks hello and heartbeat updates", () => {
  const registry = new ExecutorRegistry({
    heartbeatIntervalMs: 15_000,
    suspectAfterMs: 45_000,
    offlineAfterMs: 90_000
  });

  const hello = buildHelloMessage(executorConfig, new Date("2026-04-21T01:00:00.000Z"));
  const helloUpdate = registry.ingest(hello, new Date("2026-04-21T01:00:00.000Z"));
  assert.equal(helloUpdate.changed, true);

  const heartbeat = buildHeartbeatMessage(executorConfig, "idle", 0, new Date("2026-04-21T01:00:10.000Z"));
  const heartbeatUpdate = registry.ingest(heartbeat, new Date("2026-04-21T01:00:10.000Z"));
  assert.equal(heartbeatUpdate.changed, true);

  const inventory = registry.inventorySummary();
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0]?.executorId, "exec-01");
});

test("registry refresh marks records suspect after lease threshold", () => {
  const registry = new ExecutorRegistry({
    heartbeatIntervalMs: 15_000,
    suspectAfterMs: 45_000,
    offlineAfterMs: 90_000
  });

  const hello = buildHelloMessage(executorConfig, new Date("2026-04-21T01:00:00.000Z"));
  registry.ingest(hello, new Date("2026-04-21T01:00:00.000Z"));

  const updates = registry.refresh(new Date("2026-04-21T01:00:50.000Z"));
  assert.equal(updates.length, 1);
  if (updates[0]?.changed) {
    assert.equal(updates[0].record.connectivity, "suspect");
  }
});

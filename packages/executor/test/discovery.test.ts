import test from "node:test";
import assert from "node:assert/strict";

import { executorHeartbeatMessageSchema, executorHelloMessageSchema } from "@remote-agent/contracts";

import { buildHeartbeatMessage, buildHelloMessage, getExecutorGroups } from "../src/discovery";
import type { ExecutorConfig } from "../src/config";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

const config: ExecutorConfig = {
  executorId: "exec-01",
  endpoint: testWebPubSubConfig.endpoint,
  hub: testWebPubSubConfig.hub,
  clientAccessUrl: undefined,
  webPubSubClientAccessUrl: testWebPubSubConfig.clientAccessUrl,
  heartbeatIntervalMs: 15_000,
  version: "0.1.0",
  tags: {
    env: "dev"
  },
  hostname: "vm-build-01",
  os: "linux",
  arch: "x64"
};

test("getExecutorGroups returns discovery and direct executor groups", () => {
  assert.deepEqual(getExecutorGroups("exec-01"), [
    "discovery",
    "executor:exec-01"
  ]);
});

test("buildHelloMessage produces a contract-valid hello payload", () => {
  const message = buildHelloMessage(config, new Date("2026-04-21T01:00:00.000Z"));
  const parsed = executorHelloMessageSchema.parse(message);

  assert.equal(parsed.body.executorId, "exec-01");
  assert.deepEqual(parsed.body.joinedGroups, [
    "discovery",
    "executor:exec-01"
  ]);
});

test("buildHeartbeatMessage produces a contract-valid heartbeat payload", () => {
  const message = buildHeartbeatMessage(config, "idle", 0, new Date("2026-04-21T01:00:15.000Z"));
  const parsed = executorHeartbeatMessageSchema.parse(message);

  assert.equal(parsed.body.workload, "idle");
  assert.equal(parsed.body.runningRequests, 0);
});

import test from "node:test";
import assert from "node:assert/strict";

import { toolInvokeMessageSchema } from "@remote-agent/contracts";

import { loadDaemonConfig } from "../src/config";
import { buildTaskRunInvokeMessage, getDaemonReplyGroup, getExecutorControlGroup } from "../src/request-router";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

test("buildTaskRunInvokeMessage creates a contract-valid task.run invoke envelope", () => {
  const config = loadDaemonConfig({
    DAEMON_ID: "daemon-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString,
    WEB_PUBSUB_HUB: testWebPubSubConfig.hub
  });

  const message = buildTaskRunInvokeMessage(
    config,
    "exec-01",
    {
      command: "echo hello",
      pty: false
    },
    new Date("2026-04-21T01:00:00.000Z")
  );

  const parsed = toolInvokeMessageSchema.parse(message);
  assert.equal(parsed.to.id, "exec-01");
  assert.equal(parsed.body.tool, "task.run");
  assert.equal(parsed.replyTo.group, "daemon:daemon-01");
});

test("routing helpers derive stable group names", () => {
  assert.equal(getExecutorControlGroup("exec-01"), "executor:exec-01");
  assert.equal(getDaemonReplyGroup("daemon-01"), "daemon:daemon-01");
});

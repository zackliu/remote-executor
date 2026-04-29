import test from "node:test";
import assert from "node:assert/strict";

import {
  applyCapabilities,
  applyGoodbye,
  applyHeartbeat,
  applyHello,
  capabilityManifestSchema,
  createRegistryRecord,
  deriveConnectivity,
  hasCapability,
  parseProtocolMessage,
  protocolMessageSchema,
  refreshConnectivity
} from "../src";

const helloBody = {
  executorId: "exec-01",
  hostname: "vm-build-01",
  os: "ubuntu-24.04",
  arch: "x86_64",
  version: "0.1.0",
  tags: {
    env: "dev",
    region: "aue"
  },
  joinedGroups: ["discovery", "executor:exec-01"]
};

const manifest = {
  protocolVersion: 1,
  executorId: "exec-01",
  updatedAt: "2026-04-21T01:00:00.000Z",
  tools: [
    {
      name: "task.run",
      enabled: true,
      streaming: true,
      cancellable: true,
      requiresPty: false,
      maxChunkBytes: 65536
    },
    {
      name: "fs.read",
      enabled: true,
      streaming: false,
      cancellable: false,
      requiresPty: false
    }
  ]
} as const;

test("protocol message parsing accepts a valid task.run invocation", () => {
  const parsed = parseProtocolMessage({
    v: 1,
    type: "tool.invoke",
    messageId: "msg-01",
    requestId: "req-01",
    sessionId: "sess-01",
    traceId: "trace-01",
    from: {
      kind: "daemon",
      id: "daemon-01"
    },
    to: {
      kind: "executor",
      id: "exec-01"
    },
    ts: "2026-04-21T01:00:00.000Z",
    timeoutMs: 30_000,
    replyTo: {
      group: "session:sess-01"
    },
    body: {
      tool: "task.run",
      args: {
        command: "echo hello",
        cwd: "/tmp",
        env: {
          CI: "true"
        },
        timeoutMs: 10_000,
        pty: false
      }
    }
  });

  assert.equal(parsed.type, "tool.invoke");
  assert.equal(parsed.body.tool, "task.run");
  assert.equal(parsed.body.args.command, "echo hello");
});

test("protocol message parsing rejects invalid tool args", () => {
  assert.throws(() => {
    protocolMessageSchema.parse({
      v: 1,
      type: "tool.invoke",
      messageId: "msg-02",
      requestId: "req-02",
      from: {
        kind: "daemon",
        id: "daemon-01"
      },
      to: {
        kind: "executor",
        id: "exec-01"
      },
      ts: "2026-04-21T01:00:00.000Z",
      replyTo: {
        group: "session:sess-02"
      },
      body: {
        tool: "fs.read",
        args: {
          path: ""
        }
      }
    });
  });
});

test("capability manifest enforces unique tools and helper lookup", () => {
  const parsedManifest = capabilityManifestSchema.parse(manifest);

  assert.equal(hasCapability(parsedManifest, "task.run"), true);
  assert.equal(hasCapability(parsedManifest, "artifact.get"), false);

  assert.throws(() => {
    capabilityManifestSchema.parse({
      ...manifest,
      tools: [...manifest.tools, manifest.tools[0]]
    });
  });
});

test("registry state flows from hello to heartbeat to capabilities", () => {
  const created = createRegistryRecord(helloBody, "2026-04-21T01:00:00.000Z");
  assert.equal(created.connectivity, "online");
  assert.equal(created.workload, "idle");

  const afterHeartbeat = applyHeartbeat(
    created,
    {
      executorId: "exec-01",
      workload: "busy",
      runningRequests: 2
    },
    "2026-04-21T01:00:10.000Z"
  );
  assert.equal(afterHeartbeat.workload, "busy");
  assert.equal(afterHeartbeat.runningRequests, 2);

  const afterCapabilities = applyCapabilities(afterHeartbeat, manifest, "2026-04-21T01:00:12.000Z");
  assert.equal(afterCapabilities.capabilities?.tools.length, 2);

  const resetByHello = applyHello(afterCapabilities, helloBody, "2026-04-21T01:00:15.000Z");
  assert.equal(resetByHello.connectivity, "online");
});

test("registry connectivity derives suspect and offline thresholds", () => {
  const record = createRegistryRecord(helloBody, "2026-04-21T01:00:00.000Z");

  assert.equal(deriveConnectivity(record, "2026-04-21T01:00:44.000Z"), "online");
  assert.equal(deriveConnectivity(record, "2026-04-21T01:00:45.000Z"), "suspect");
  assert.equal(deriveConnectivity(record, "2026-04-21T01:01:30.000Z"), "offline");

  const refreshed = refreshConnectivity(record, "2026-04-21T01:00:50.000Z");
  assert.equal(refreshed.connectivity, "suspect");
});

test("goodbye forces offline until a later hello arrives", () => {
  const created = createRegistryRecord(helloBody, "2026-04-21T01:00:00.000Z");
  const offline = applyGoodbye(
    created,
    {
      executorId: "exec-01",
      reason: "shutdown"
    },
    "2026-04-21T01:00:20.000Z"
  );

  assert.equal(deriveConnectivity(offline, "2026-04-21T01:00:21.000Z"), "offline");

  const revived = applyHello(offline, helloBody, "2026-04-21T01:00:30.000Z");
  assert.equal(deriveConnectivity(revived, "2026-04-21T01:00:31.000Z"), "online");
});

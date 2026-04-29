import test from "node:test";
import assert from "node:assert/strict";

import { discoveryProbeMessageSchema } from "@remote-agent/contracts";

import { loadDaemonConfig } from "../src/config";
import { buildDiscoveryProbeMessage } from "../src/discovery";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

test("buildDiscoveryProbeMessage produces a contract-valid probe", () => {
  const config = loadDaemonConfig({
    DAEMON_ID: "daemon-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString,
    WEB_PUBSUB_HUB: testWebPubSubConfig.hub
  });

  const probe = buildDiscoveryProbeMessage(config, new Date("2026-04-21T01:00:00.000Z"));
  const parsed = discoveryProbeMessageSchema.parse(probe);

  assert.equal(parsed.from.kind, "daemon");
  assert.equal(parsed.from.id, "daemon-01");
});

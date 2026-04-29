import test from "node:test";
import assert from "node:assert/strict";

import {
  createDaemonClientCredential,
  getDaemonGroups,
  loadDaemonConfig,
  loadDaemonMcpHttpConfig
} from "../src/config";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

test("getDaemonGroups returns discovery and daemon-specific groups", () => {
  assert.deepEqual(getDaemonGroups("daemon-01"), [
    "discovery",
    "daemon:daemon-01"
  ]);
});

test("loadDaemonConfig parses required connection settings", () => {
  const config = loadDaemonConfig({
    DAEMON_ID: "daemon-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString
  });

  assert.equal(config.daemonId, "daemon-01");
  assert.equal(config.hub, testWebPubSubConfig.hub);
  assert.equal(config.connectionLabel, `service-client-token:connection-string#${testWebPubSubConfig.hub}`);
});

test("createDaemonClientCredential returns a token callback", () => {
  const config = loadDaemonConfig({
    DAEMON_ID: "daemon-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString
  });

  const credential = createDaemonClientCredential(config);
  assert.equal(typeof credential.getClientAccessUrl, "function");
});

test("loadDaemonMcpHttpConfig uses streamable http defaults", () => {
  const config = loadDaemonMcpHttpConfig({});

  assert.deepEqual(config, {
    allowedHosts: undefined,
    host: "127.0.0.1",
    port: 8765,
    path: "/mcp"
  });
});

test("loadDaemonMcpHttpConfig normalizes the path and allowed hosts list", () => {
  const config = loadDaemonMcpHttpConfig({
    DAEMON_MCP_HOST: "0.0.0.0",
    DAEMON_MCP_PORT: "9000",
    DAEMON_MCP_PATH: "remote-agent",
    DAEMON_MCP_ALLOWED_HOSTS: "localhost, 127.0.0.1 ,daemon.example.com"
  });

  assert.deepEqual(config, {
    host: "0.0.0.0",
    port: 9000,
    path: "/remote-agent",
    allowedHosts: ["localhost", "127.0.0.1", "daemon.example.com"]
  });
});

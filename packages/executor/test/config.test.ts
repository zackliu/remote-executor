import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAnonymousClientAccessUrl,
  createClientAccessCredential,
  getTokenRoles,
  loadExecutorConfig,
  parseExecutorCliArgs,
  parseTags
} from "../src/config";
import { testWebPubSubConfig } from "../../../test-support/webpubsub";

test("buildAnonymousClientAccessUrl derives a direct client url from endpoint and hub", () => {
  assert.equal(
    buildAnonymousClientAccessUrl(testWebPubSubConfig.endpoint, testWebPubSubConfig.hub),
    testWebPubSubConfig.clientAccessUrl
  );
});

test("parseTags supports comma separated key value pairs", () => {
  assert.deepEqual(parseTags("env=dev, region=aue"), {
    env: "dev",
    region: "aue"
  });
});

test("loadExecutorConfig prefers explicit client access url when present", () => {
  const config = loadExecutorConfig({
    EXECUTOR_ID: "exec-01",
    EXECUTOR_CLIENT_ACCESS_URL: testWebPubSubConfig.authenticatedClientAccessUrl,
    EXECUTOR_TAGS: "env=dev"
  });

  assert.equal(config.executorId, "exec-01");
  assert.equal(config.webPubSubClientAccessUrl, testWebPubSubConfig.authenticatedClientAccessUrl);
  assert.equal(config.tags.env, "dev");
});

test("loadExecutorConfig defaults hub to rexec", () => {
  const config = loadExecutorConfig({
    EXECUTOR_ID: "exec-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString
  });

  assert.equal(config.hub, testWebPubSubConfig.hub);
});

test("loadExecutorConfig supports service client token mode", () => {
  const config = loadExecutorConfig({
    EXECUTOR_ID: "exec-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString,
    WEB_PUBSUB_HUB: testWebPubSubConfig.hub
  });

  assert.equal(config.authMode, "service-client-token");
  assert.equal(config.joinStrategy, "token-groups");
});

test("loadExecutorConfig accepts executor id from cli args", () => {
  const config = loadExecutorConfig(
    {
      WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString
    },
    {
      executorId: "exec-from-cli"
    }
  );

  assert.equal(config.executorId, "exec-from-cli");
});

test("parseExecutorCliArgs supports --executor-id and --id", () => {
  assert.deepEqual(parseExecutorCliArgs(["--executor-id", "exec-01"]), {
    executorId: "exec-01"
  });

  assert.deepEqual(parseExecutorCliArgs(["--id=exec-02"]), {
    executorId: "exec-02"
  });
});

test("getTokenRoles grants executor send permission for routed replies", () => {
  assert.deepEqual(getTokenRoles("exec-01"), [
    "webpubsub.sendToGroup"
  ]);
});

test("createClientAccessCredential returns a credential callback in service-client-token mode", async () => {
  const config = loadExecutorConfig({
    EXECUTOR_ID: "exec-01",
    WEB_PUBSUB_CONNECTION_STRING: testWebPubSubConfig.connectionString,
    WEB_PUBSUB_HUB: testWebPubSubConfig.hub
  });

  const credential = createClientAccessCredential(config);
  assert.equal(typeof credential, "object");
  assert.equal(typeof credential.getClientAccessUrl, "function");
});

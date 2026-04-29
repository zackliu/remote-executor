const TEST_WEB_PUBSUB_ENDPOINT = "https://example.webpubsub.azure.com";
const TEST_WEB_PUBSUB_HUB = "rexec";

const endpointUrl = new URL(TEST_WEB_PUBSUB_ENDPOINT);
const clientAccessBaseUrl = `wss://${endpointUrl.host}/client/hubs/${TEST_WEB_PUBSUB_HUB}`;

export const testWebPubSubConfig = {
  endpoint: TEST_WEB_PUBSUB_ENDPOINT,
  hub: TEST_WEB_PUBSUB_HUB,
  connectionString: `Endpoint=${TEST_WEB_PUBSUB_ENDPOINT};AccessKey=abc;Version=1.0;`,
  clientAccessUrl: clientAccessBaseUrl,
  authenticatedClientAccessUrl: `${clientAccessBaseUrl}?access_token=abc`
} as const;

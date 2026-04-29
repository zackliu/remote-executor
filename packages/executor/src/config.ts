import os from "node:os";
import path from "node:path";

import { WebPubSubServiceClient } from "@azure/web-pubsub";
import type { WebPubSubClientCredential } from "@azure/web-pubsub-client";

import { z } from "zod";

import { DISCOVERY_GROUP, getExecutorGroups } from "./discovery";

const packageJsonPath = path.resolve(__dirname, "../package.json");
const DEFAULT_WEB_PUBSUB_HUB = "rexec";

export type ExecutorCliArgs = {
  executorId?: string;
};

const rawConfigSchema = z.object({
  executorId: z.string().min(1),
  connectionString: z.string().min(1).optional(),
  endpoint: z.string().url().optional(),
  hub: z.string().min(1).optional(),
  clientAccessUrl: z.string().url().optional(),
  heartbeatIntervalMs: z.number().int().positive().default(15_000),
  tokenExpirationTimeInMinutes: z.number().int().positive().default(60),
  version: z.string().min(1),
  tags: z.record(z.string()),
  hostname: z.string().min(1),
  os: z.string().min(1),
  arch: z.string().min(1)
}).superRefine((value, ctx) => {
  const hasAnonymousUrlParts = Boolean(value.endpoint && value.hub);
  const hasServiceClientParts = Boolean(value.connectionString && value.hub);
  if (!value.clientAccessUrl && !hasAnonymousUrlParts && !hasServiceClientParts) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provide EXECUTOR_CLIENT_ACCESS_URL, or WEB_PUBSUB_CONNECTION_STRING with WEB_PUBSUB_HUB, or WEB_PUBSUB_ENDPOINT with WEB_PUBSUB_HUB."
    });
  }
});

export type ExecutorConfig = z.infer<typeof rawConfigSchema> & (
  | {
      authMode: "service-client-token";
      joinStrategy: "token-groups";
      connectionLabel: string;
    }
  | {
      authMode: "explicit-client-access-url" | "anonymous-endpoint";
      joinStrategy: "explicit";
      webPubSubClientAccessUrl: string;
      connectionLabel: string;
    }
);

export function parseExecutorCliArgs(argv: string[] = process.argv.slice(2)): ExecutorCliArgs {
  const cliArgs: ExecutorCliArgs = {};

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) {
      continue;
    }

    if (arg === "--executor-id" || arg === "--id") {
      const value = argv[index + 1];
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}.`);
      }

      cliArgs.executorId = value;
      index += 1;
      continue;
    }

    if (arg.startsWith("--executor-id=")) {
      const value = arg.slice("--executor-id=".length).trim();
      if (!value) {
        throw new Error("Missing value for --executor-id.");
      }

      cliArgs.executorId = value;
      continue;
    }

    if (arg.startsWith("--id=")) {
      const value = arg.slice("--id=".length).trim();
      if (!value) {
        throw new Error("Missing value for --id.");
      }

      cliArgs.executorId = value;
      continue;
    }

    throw new Error(`Unknown executor argument "${arg}". Supported arguments: --executor-id, --id.`);
  }

  return cliArgs;
}

function readPackageVersion(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pkg = require(packageJsonPath) as { version?: string };
  return pkg.version ?? "0.1.0";
}

function parsePositiveInt(input: string | undefined, fallback: number): number {
  if (!input) {
    return fallback;
  }

  const parsed = Number(input);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer but received "${input}".`);
  }

  return parsed;
}

export function parseTags(input: string | undefined): Record<string, string> {
  if (!input) {
    return {};
  }

  return input
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .reduce<Record<string, string>>((tags, entry) => {
      const separatorIndex = entry.indexOf("=");
      if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
        throw new Error(`Invalid EXECUTOR_TAGS entry "${entry}". Expected key=value.`);
      }

      const key = entry.slice(0, separatorIndex).trim();
      const value = entry.slice(separatorIndex + 1).trim();
      if (!key || !value) {
        throw new Error(`Invalid EXECUTOR_TAGS entry "${entry}". Expected key=value.`);
      }

      tags[key] = value;
      return tags;
    }, {});
}

export function buildAnonymousClientAccessUrl(endpoint: string, hub: string): string {
  const parsed = new URL(endpoint);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `/client/hubs/${hub}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

export function buildConnectionLabel(config: Pick<ExecutorConfig, "authMode" | "endpoint" | "hub">): string {
  if (config.hub) {
    return `${config.authMode}:${config.endpoint ?? "connection-string"}#${config.hub}`;
  }

  return config.authMode;
}

export function getTokenRoles(_executorId: string): string[] {
  return [
    "webpubsub.sendToGroup"
  ];
}

export function createClientAccessCredential(config: ExecutorConfig): string | WebPubSubClientCredential {
  if (config.authMode === "service-client-token") {
    const connectionString = config.connectionString;
    if (!connectionString) {
      throw new Error("Missing WEB_PUBSUB_CONNECTION_STRING for service-client-token mode.");
    }

    const serviceClient = new WebPubSubServiceClient(connectionString, config.hub!);
    const groups = getExecutorGroups(config.executorId);
    const roles = getTokenRoles(config.executorId);

    return {
      getClientAccessUrl: async () => {
        const token = await serviceClient.getClientAccessToken({
          userId: config.executorId,
          groups,
          roles,
          expirationTimeInMinutes: config.tokenExpirationTimeInMinutes
        });

        return token.url;
      }
    };
  }

  return config.webPubSubClientAccessUrl;
}

export function loadExecutorConfig(
  env: NodeJS.ProcessEnv = process.env,
  cliArgs: ExecutorCliArgs = {}
): ExecutorConfig {
  const parsed = rawConfigSchema.parse({
    executorId: cliArgs.executorId ?? env.EXECUTOR_ID,
    connectionString: env.WEB_PUBSUB_CONNECTION_STRING,
    endpoint: env.WEB_PUBSUB_ENDPOINT,
    hub: env.WEB_PUBSUB_HUB ?? DEFAULT_WEB_PUBSUB_HUB,
    clientAccessUrl: env.EXECUTOR_CLIENT_ACCESS_URL,
    heartbeatIntervalMs: parsePositiveInt(env.EXECUTOR_HEARTBEAT_INTERVAL_MS, 15_000),
    tokenExpirationTimeInMinutes: parsePositiveInt(env.EXECUTOR_TOKEN_EXPIRATION_MINUTES, 60),
    version: env.EXECUTOR_VERSION ?? readPackageVersion(),
    tags: parseTags(env.EXECUTOR_TAGS),
    hostname: env.EXECUTOR_HOSTNAME ?? os.hostname(),
    os: env.EXECUTOR_OS ?? os.platform(),
    arch: env.EXECUTOR_ARCH ?? os.arch()
  });

  if (parsed.connectionString) {
    return {
      ...parsed,
      authMode: "service-client-token",
      joinStrategy: "token-groups",
      connectionLabel: buildConnectionLabel({
        authMode: "service-client-token",
        endpoint: parsed.endpoint,
        hub: parsed.hub
      })
    };
  }

  if (parsed.clientAccessUrl) {
    return {
      ...parsed,
      authMode: "explicit-client-access-url",
      joinStrategy: "explicit",
      webPubSubClientAccessUrl: parsed.clientAccessUrl,
      connectionLabel: buildConnectionLabel({
        authMode: "explicit-client-access-url",
        endpoint: parsed.endpoint,
        hub: parsed.hub
      })
    };
  }

  return {
    ...parsed,
    authMode: "anonymous-endpoint",
    joinStrategy: "explicit",
    webPubSubClientAccessUrl: buildAnonymousClientAccessUrl(parsed.endpoint!, parsed.hub!),
    connectionLabel: buildConnectionLabel({
      authMode: "anonymous-endpoint",
      endpoint: parsed.endpoint,
      hub: parsed.hub
    })
  };
}

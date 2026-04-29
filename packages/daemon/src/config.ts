import os from "node:os";
import path from "node:path";

import { WebPubSubServiceClient } from "@azure/web-pubsub";
import type { WebPubSubClientCredential } from "@azure/web-pubsub-client";
import { z } from "zod";

const packageJsonPath = path.resolve(__dirname, "../package.json");
const DISCOVERY_GROUP = "discovery";
const DEFAULT_WEB_PUBSUB_HUB = "rexec";

const rawDaemonConfigSchema = z.object({
  daemonId: z.string().min(1),
  connectionString: z.string().min(1),
  hub: z.string().min(1),
  inventoryLogIntervalMs: z.number().int().positive().default(30_000),
  registryRefreshIntervalMs: z.number().int().positive().default(5_000),
  executorHeartbeatIntervalMs: z.number().int().positive().default(15_000),
  suspectAfterMs: z.number().int().positive().default(45_000),
  offlineAfterMs: z.number().int().positive().default(90_000),
  tokenExpirationTimeInMinutes: z.number().int().positive().default(60),
  version: z.string().min(1),
  hostname: z.string().min(1)
}).superRefine((value, ctx) => {
  if (value.suspectAfterMs <= value.executorHeartbeatIntervalMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "DAEMON_EXECUTOR_SUSPECT_AFTER_MS must be greater than DAEMON_EXECUTOR_HEARTBEAT_INTERVAL_MS.",
      path: ["suspectAfterMs"]
    });
  }

  if (value.offlineAfterMs <= value.suspectAfterMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "DAEMON_EXECUTOR_OFFLINE_AFTER_MS must be greater than DAEMON_EXECUTOR_SUSPECT_AFTER_MS.",
      path: ["offlineAfterMs"]
    });
  }
});

export type DaemonConfig = z.infer<typeof rawDaemonConfigSchema> & {
  connectionLabel: string;
};

const rawDaemonMcpHttpConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(0).max(65_535),
  path: z.string().min(1),
  allowedHosts: z.array(z.string().min(1)).optional()
});

export type DaemonMcpHttpConfig = z.infer<typeof rawDaemonMcpHttpConfigSchema>;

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

function parsePort(input: string | undefined, fallback: number): number {
  if (!input) {
    return fallback;
  }

  const parsed = Number(input);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
    throw new Error(`Expected a port between 0 and 65535 but received "${input}".`);
  }

  return parsed;
}

function parseCommaSeparatedList(input: string | undefined): string[] | undefined {
  if (!input) {
    return undefined;
  }

  const values = input
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  return values.length > 0 ? values : undefined;
}

function normalizeHttpPath(input: string | undefined, fallback: string): string {
  const value = input?.trim() || fallback;
  return value.startsWith("/") ? value : `/${value}`;
}

export function getDaemonGroups(daemonId: string): string[] {
  return [DISCOVERY_GROUP, `daemon:${daemonId}`];
}

export function buildConnectionLabel(config: Pick<DaemonConfig, "hub">): string {
  return `service-client-token:connection-string#${config.hub}`;
}

export function createDaemonClientCredential(config: DaemonConfig): WebPubSubClientCredential {
  const serviceClient = new WebPubSubServiceClient(config.connectionString, config.hub);
  const groups = getDaemonGroups(config.daemonId);

  return {
    getClientAccessUrl: async () => {
      const token = await serviceClient.getClientAccessToken({
        userId: config.daemonId,
        groups,
        expirationTimeInMinutes: config.tokenExpirationTimeInMinutes
      });

      return token.url;
    }
  };
}

export function createDaemonServiceClient(config: DaemonConfig): WebPubSubServiceClient {
  return new WebPubSubServiceClient(config.connectionString, config.hub);
}

export function loadDaemonConfig(env: NodeJS.ProcessEnv = process.env): DaemonConfig {
  const parsed = rawDaemonConfigSchema.parse({
    daemonId: env.DAEMON_ID ?? `daemon-${os.hostname()}`,
    connectionString: env.WEB_PUBSUB_CONNECTION_STRING,
    hub: env.WEB_PUBSUB_HUB ?? DEFAULT_WEB_PUBSUB_HUB,
    inventoryLogIntervalMs: parsePositiveInt(env.DAEMON_INVENTORY_LOG_INTERVAL_MS, 30_000),
    registryRefreshIntervalMs: parsePositiveInt(env.DAEMON_REGISTRY_REFRESH_INTERVAL_MS, 5_000),
    executorHeartbeatIntervalMs: parsePositiveInt(env.DAEMON_EXECUTOR_HEARTBEAT_INTERVAL_MS, 15_000),
    suspectAfterMs: parsePositiveInt(env.DAEMON_EXECUTOR_SUSPECT_AFTER_MS, 45_000),
    offlineAfterMs: parsePositiveInt(env.DAEMON_EXECUTOR_OFFLINE_AFTER_MS, 90_000),
    tokenExpirationTimeInMinutes: parsePositiveInt(env.DAEMON_TOKEN_EXPIRATION_MINUTES, 60),
    version: env.DAEMON_VERSION ?? readPackageVersion(),
    hostname: env.DAEMON_HOSTNAME ?? os.hostname()
  });

  return {
    ...parsed,
    connectionLabel: buildConnectionLabel(parsed)
  };
}

export function loadDaemonMcpHttpConfig(env: NodeJS.ProcessEnv = process.env): DaemonMcpHttpConfig {
  return rawDaemonMcpHttpConfigSchema.parse({
    host: env.DAEMON_MCP_HOST ?? "127.0.0.1",
    port: parsePort(env.DAEMON_MCP_PORT, 8765),
    path: normalizeHttpPath(env.DAEMON_MCP_PATH, "/mcp"),
    allowedHosts: parseCommaSeparatedList(env.DAEMON_MCP_ALLOWED_HOSTS)
  });
}

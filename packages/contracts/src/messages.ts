import { z } from "zod";

import {
  PROTOCOL_VERSION,
  actorRefSchema,
  artifactRefSchema,
  idSchema,
  isoDateTimeSchema,
  nonEmptyStringSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  replyTargetSchema,
  stringRecordSchema,
  tagMapSchema
} from "./common";
import { capabilityManifestSchema, toolNameSchema } from "./capabilities";

const commandEncodingSchema = z.enum(["utf-8", "base64"]);
const fileTypeSchema = z.enum(["file", "directory", "symlink", "other"]);
const streamNameSchema = z.enum(["stdout", "stderr", "system"]);

const hostInfoArgsSchema = z.object({});
const hostInfoResultSchema = z.object({
  hostname: nonEmptyStringSchema,
  os: nonEmptyStringSchema,
  arch: nonEmptyStringSchema,
  platform: nonEmptyStringSchema,
  release: nonEmptyStringSchema.optional(),
  shell: nonEmptyStringSchema.optional()
});

const taskRunArgsSchema = z.object({
  command: nonEmptyStringSchema,
  cwd: nonEmptyStringSchema.optional(),
  env: stringRecordSchema.optional(),
  timeoutMs: positiveIntSchema.optional(),
  pty: z.boolean().optional()
});

const taskRunResultSchema = z.object({
  ok: z.boolean(),
  exitCode: z.number().int().nullable(),
  durationMs: nonNegativeIntSchema,
  artifacts: z.array(artifactRefSchema)
});

const fsEntrySchema = z.object({
  path: nonEmptyStringSchema,
  kind: fileTypeSchema,
  sizeBytes: nonNegativeIntSchema,
  modifiedAt: isoDateTimeSchema.optional()
});

const fsStatArgsSchema = z.object({
  path: nonEmptyStringSchema
});

const fsStatResultSchema = fsEntrySchema.extend({
  createdAt: isoDateTimeSchema.optional(),
  permissions: nonEmptyStringSchema.optional()
});

const fsListArgsSchema = z.object({
  path: nonEmptyStringSchema
});

const fsListResultSchema = z.object({
  path: nonEmptyStringSchema,
  entries: z.array(fsEntrySchema)
});

const fsReadArgsSchema = z.object({
  path: nonEmptyStringSchema,
  encoding: commandEncodingSchema.default("utf-8"),
  offset: nonNegativeIntSchema.optional(),
  length: positiveIntSchema.optional()
});

const fsReadResultSchema = z.object({
  path: nonEmptyStringSchema,
  encoding: commandEncodingSchema,
  content: z.string(),
  bytesRead: nonNegativeIntSchema,
  truncated: z.boolean()
});

const fsWriteArgsSchema = z.object({
  path: nonEmptyStringSchema,
  content: z.string(),
  encoding: commandEncodingSchema.default("utf-8"),
  mode: z.enum(["overwrite", "append", "create"]).default("overwrite")
});

const fsWriteResultSchema = z.object({
  path: nonEmptyStringSchema,
  bytesWritten: nonNegativeIntSchema
});

const fsPatchArgsSchema = z.object({
  path: nonEmptyStringSchema,
  patch: nonEmptyStringSchema,
  dryRun: z.boolean().default(false)
});

const fsPatchResultSchema = z.object({
  path: nonEmptyStringSchema,
  applied: z.boolean(),
  hunks: nonNegativeIntSchema
});

const fsSearchArgsSchema = z.object({
  path: nonEmptyStringSchema,
  query: nonEmptyStringSchema,
  isRegex: z.boolean().default(false),
  caseSensitive: z.boolean().default(false),
  maxMatches: positiveIntSchema.default(100)
});

const fsSearchResultSchema = z.object({
  path: nonEmptyStringSchema,
  matches: z.array(z.object({
    line: positiveIntSchema,
    column: positiveIntSchema,
    preview: z.string()
  }))
});

const artifactPutArgsSchema = z.object({
  artifactId: idSchema,
  name: nonEmptyStringSchema.optional(),
  contentType: nonEmptyStringSchema.optional(),
  sizeBytes: nonNegativeIntSchema.optional()
});

const artifactPutResultSchema = z.object({
  artifact: artifactRefSchema,
  complete: z.boolean()
});

const artifactGetArgsSchema = z.object({
  artifactId: idSchema
});

const artifactGetResultSchema = z.object({
  artifact: artifactRefSchema
});

export const toolContractSchemas = {
  "host.info": {
    args: hostInfoArgsSchema,
    result: hostInfoResultSchema
  },
  "task.run": {
    args: taskRunArgsSchema,
    result: taskRunResultSchema
  },
  "task.cancel": {
    args: z.object({
      requestId: idSchema
    }),
    result: z.object({
      cancelled: z.boolean()
    })
  },
  "fs.stat": {
    args: fsStatArgsSchema,
    result: fsStatResultSchema
  },
  "fs.list": {
    args: fsListArgsSchema,
    result: fsListResultSchema
  },
  "fs.read": {
    args: fsReadArgsSchema,
    result: fsReadResultSchema
  },
  "fs.write": {
    args: fsWriteArgsSchema,
    result: fsWriteResultSchema
  },
  "fs.patch": {
    args: fsPatchArgsSchema,
    result: fsPatchResultSchema
  },
  "fs.search": {
    args: fsSearchArgsSchema,
    result: fsSearchResultSchema
  },
  "artifact.put": {
    args: artifactPutArgsSchema,
    result: artifactPutResultSchema
  },
  "artifact.get": {
    args: artifactGetArgsSchema,
    result: artifactGetResultSchema
  }
} as const;

const toolInvocationSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("host.info"), args: hostInfoArgsSchema }),
  z.object({ tool: z.literal("task.run"), args: taskRunArgsSchema }),
  z.object({ tool: z.literal("task.cancel"), args: toolContractSchemas["task.cancel"].args }),
  z.object({ tool: z.literal("fs.stat"), args: fsStatArgsSchema }),
  z.object({ tool: z.literal("fs.list"), args: fsListArgsSchema }),
  z.object({ tool: z.literal("fs.read"), args: fsReadArgsSchema }),
  z.object({ tool: z.literal("fs.write"), args: fsWriteArgsSchema }),
  z.object({ tool: z.literal("fs.patch"), args: fsPatchArgsSchema }),
  z.object({ tool: z.literal("fs.search"), args: fsSearchArgsSchema }),
  z.object({ tool: z.literal("artifact.put"), args: artifactPutArgsSchema }),
  z.object({ tool: z.literal("artifact.get"), args: artifactGetArgsSchema })
]);

const toolResultSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("host.info"), result: hostInfoResultSchema }),
  z.object({ tool: z.literal("task.run"), result: taskRunResultSchema }),
  z.object({ tool: z.literal("task.cancel"), result: toolContractSchemas["task.cancel"].result }),
  z.object({ tool: z.literal("fs.stat"), result: fsStatResultSchema }),
  z.object({ tool: z.literal("fs.list"), result: fsListResultSchema }),
  z.object({ tool: z.literal("fs.read"), result: fsReadResultSchema }),
  z.object({ tool: z.literal("fs.write"), result: fsWriteResultSchema }),
  z.object({ tool: z.literal("fs.patch"), result: fsPatchResultSchema }),
  z.object({ tool: z.literal("fs.search"), result: fsSearchResultSchema }),
  z.object({ tool: z.literal("artifact.put"), result: artifactPutResultSchema }),
  z.object({ tool: z.literal("artifact.get"), result: artifactGetResultSchema })
]);

const messageTypeSchema = z.enum([
  "discovery.probe",
  "executor.hello",
  "executor.heartbeat",
  "executor.goodbye",
  "executor.capabilities",
  "tool.invoke",
  "tool.cancel",
  "tool.ack",
  "stream.open",
  "stream.chunk",
  "stream.close",
  "tool.result",
  "tool.error",
  "artifact.meta",
  "artifact.chunk",
  "artifact.complete"
]);

const envelopeBaseSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  type: messageTypeSchema,
  messageId: idSchema,
  requestId: idSchema.optional(),
  sessionId: idSchema.optional(),
  traceId: idSchema.optional(),
  from: actorRefSchema,
  to: actorRefSchema.optional(),
  ts: isoDateTimeSchema,
  timeoutMs: positiveIntSchema.optional(),
  replyTo: replyTargetSchema.optional()
});

export const discoveryProbeMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("discovery.probe"),
  from: actorRefSchema.extend({
    kind: z.literal("daemon")
  }),
  body: z.object({})
});

export const executorHelloMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("executor.hello"),
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    executorId: idSchema,
    hostname: nonEmptyStringSchema,
    os: nonEmptyStringSchema,
    arch: nonEmptyStringSchema,
    version: nonEmptyStringSchema,
    tags: tagMapSchema,
    joinedGroups: z.array(nonEmptyStringSchema).min(1)
  })
});

export const executorHeartbeatMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("executor.heartbeat"),
  requestId: z.undefined().optional(),
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    executorId: idSchema,
    workload: z.enum(["idle", "busy"]),
    runningRequests: nonNegativeIntSchema
  })
});

export const executorGoodbyeMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("executor.goodbye"),
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    executorId: idSchema,
    reason: nonEmptyStringSchema.optional()
  })
});

export const executorCapabilitiesMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("executor.capabilities"),
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: capabilityManifestSchema
});

export const toolInvokeMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("tool.invoke"),
  requestId: idSchema,
  replyTo: replyTargetSchema,
  from: actorRefSchema.extend({
    kind: z.literal("daemon")
  }),
  to: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: toolInvocationSchema
});

export const toolCancelMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("tool.cancel"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("daemon")
  }),
  body: z.object({
    reason: nonEmptyStringSchema.optional()
  })
});

export const toolAckMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("tool.ack"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    tool: toolNameSchema,
    acceptedAt: isoDateTimeSchema,
    executorTaskId: idSchema.optional()
  })
});

export const streamOpenMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("stream.open"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    stream: streamNameSchema,
    encoding: commandEncodingSchema
  })
});

export const streamChunkMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("stream.chunk"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  seq: nonNegativeIntSchema,
  body: z.object({
    stream: streamNameSchema,
    encoding: commandEncodingSchema,
    data: z.string()
  })
});

export const streamCloseMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("stream.close"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  seq: nonNegativeIntSchema.optional(),
  body: z.object({
    stream: streamNameSchema
  })
});

export const toolResultMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("tool.result"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: toolResultSchema
});

export const toolErrorMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("tool.error"),
  requestId: idSchema,
  from: actorRefSchema.extend({
    kind: z.literal("executor")
  }),
  body: z.object({
    tool: toolNameSchema,
    code: nonEmptyStringSchema,
    message: nonEmptyStringSchema,
    retriable: z.boolean(),
    details: z.unknown().optional()
  })
});

export const artifactMetaMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("artifact.meta"),
  requestId: idSchema.optional(),
  body: z.object({
    artifact: artifactRefSchema,
    contentEncoding: z.enum(["base64"]).default("base64")
  })
});

export const artifactChunkMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("artifact.chunk"),
  requestId: idSchema.optional(),
  seq: nonNegativeIntSchema,
  body: z.object({
    artifactId: idSchema,
    contentEncoding: z.enum(["base64"]).default("base64"),
    data: z.string()
  })
});

export const artifactCompleteMessageSchema = envelopeBaseSchema.extend({
  type: z.literal("artifact.complete"),
  requestId: idSchema.optional(),
  body: z.object({
    artifactId: idSchema,
    sizeBytes: nonNegativeIntSchema,
    sha256: z.string().length(64).optional()
  })
});

export const protocolMessageSchema = z.discriminatedUnion("type", [
  discoveryProbeMessageSchema,
  executorHelloMessageSchema,
  executorHeartbeatMessageSchema,
  executorGoodbyeMessageSchema,
  executorCapabilitiesMessageSchema,
  toolInvokeMessageSchema,
  toolCancelMessageSchema,
  toolAckMessageSchema,
  streamOpenMessageSchema,
  streamChunkMessageSchema,
  streamCloseMessageSchema,
  toolResultMessageSchema,
  toolErrorMessageSchema,
  artifactMetaMessageSchema,
  artifactChunkMessageSchema,
  artifactCompleteMessageSchema
]);

export type CommandEncoding = z.infer<typeof commandEncodingSchema>;
export type FileType = z.infer<typeof fileTypeSchema>;
export type StreamName = z.infer<typeof streamNameSchema>;
export type ToolInvocation = z.infer<typeof toolInvocationSchema>;
export type ToolResult = z.infer<typeof toolResultSchema>;
export type ProtocolMessage = z.infer<typeof protocolMessageSchema>;

export function parseProtocolMessage(input: unknown): ProtocolMessage {
  return protocolMessageSchema.parse(input);
}

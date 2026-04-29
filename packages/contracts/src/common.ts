import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;

export const nonEmptyStringSchema = z.string().min(1);
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const positiveIntSchema = z.number().int().positive();
export const nonNegativeIntSchema = z.number().int().nonnegative();
export const idSchema = z.string().min(1).max(128);
export const stringRecordSchema = z.record(z.string());

export const actorKindSchema = z.enum(["daemon", "executor"]);

export const actorRefSchema = z.object({
  kind: actorKindSchema,
  id: idSchema
});

export const replyTargetSchema = z.object({
  group: nonEmptyStringSchema
});

export const tagMapSchema = z.record(nonEmptyStringSchema);

export const artifactRefSchema = z.object({
  artifactId: idSchema,
  name: nonEmptyStringSchema.optional(),
  contentType: nonEmptyStringSchema.optional(),
  sizeBytes: nonNegativeIntSchema.optional(),
  sha256: z.string().length(64).optional()
});

export type ActorKind = z.infer<typeof actorKindSchema>;
export type ActorRef = z.infer<typeof actorRefSchema>;
export type ReplyTarget = z.infer<typeof replyTargetSchema>;
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

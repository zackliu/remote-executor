import { z } from "zod";

import { PROTOCOL_VERSION, nonEmptyStringSchema, nonNegativeIntSchema } from "./common";

export const toolNameSchema = z.enum([
  "host.info",
  "task.run",
  "task.cancel",
  "fs.stat",
  "fs.list",
  "fs.read",
  "fs.write",
  "fs.patch",
  "fs.search",
  "artifact.put",
  "artifact.get"
]);

export const capabilityDescriptorSchema = z.object({
  name: toolNameSchema,
  enabled: z.boolean(),
  streaming: z.boolean(),
  cancellable: z.boolean(),
  requiresPty: z.boolean(),
  maxChunkBytes: nonNegativeIntSchema.optional(),
  notes: nonEmptyStringSchema.optional()
});

export const capabilityManifestSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  executorId: nonEmptyStringSchema,
  updatedAt: z.string().datetime({ offset: true }),
  tools: z.array(capabilityDescriptorSchema).min(1)
}).superRefine((value, ctx) => {
  const seen = new Set<string>();
  value.tools.forEach((tool, index) => {
    if (seen.has(tool.name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate capability entry for ${tool.name}`,
        path: ["tools", index, "name"]
      });
      return;
    }

    seen.add(tool.name);
  });
});

export const capabilityIndexSchema = z.record(toolNameSchema, capabilityDescriptorSchema);

export type ToolName = z.infer<typeof toolNameSchema>;
export type CapabilityDescriptor = z.infer<typeof capabilityDescriptorSchema>;
export type CapabilityManifest = z.infer<typeof capabilityManifestSchema>;
export type CapabilityIndex = z.infer<typeof capabilityIndexSchema>;

export function indexCapabilities(manifest: CapabilityManifest): CapabilityIndex {
  return manifest.tools.reduce<CapabilityIndex>((index, descriptor) => {
    index[descriptor.name] = descriptor;
    return index;
  }, {} as CapabilityIndex);
}

export function hasCapability(manifest: CapabilityManifest, tool: ToolName): boolean {
  return manifest.tools.some((descriptor) => descriptor.name === tool && descriptor.enabled);
}

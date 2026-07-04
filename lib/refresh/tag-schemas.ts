import { z } from "zod";

export const tagNameSchema = z
  .string()
  .min(1, "Name is required")
  .max(50, "Name must be 50 characters or fewer")
  .transform((v) => v.trim());

export const tagColorSchema = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, "Color must be a hex value like #3B82F6")
  .optional();

export const createTagSchema = z.object({
  name: tagNameSchema,
  color: tagColorSchema,
});

export const updateTagSchema = z
  .object({
    name: tagNameSchema.optional(),
    color: tagColorSchema.nullable().optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .refine((v) => v.name !== undefined || v.color !== undefined || v.sortOrder !== undefined, {
    message: "At least one field is required",
  });

export const assignTagTargetSchema = z
  .object({
    targetId: z.string().min(1).optional(),
    publicCreatorId: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.targetId || v.publicCreatorId), {
    message: "targetId or publicCreatorId is required",
  });

export type CreateTagInput = z.infer<typeof createTagSchema>;
export type UpdateTagInput = z.infer<typeof updateTagSchema>;
export type AssignTagTargetInput = z.infer<typeof assignTagTargetSchema>;

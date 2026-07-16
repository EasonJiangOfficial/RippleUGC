/**
 * Validation for roadmap step INPUT FIELDS + the required-field completion
 * gate. A leader attaches typed fields (TEXT/NUMBER/URL/PHONE/EMAIL) to a
 * TODO/MODULE roadmap step; a member fills them in to complete the step; an
 * optional `mapping` auto-fills the value onto the member's BrandMembership
 * row (community-scoped personal info) in the SAME transaction as completion.
 *
 * FORBIDDEN on LESSON steps (auto-completes via watch progress with zero
 * input — a required field would be unsatisfiable). Enforced at 3 layers:
 * builder UI, server validation (this module, used by the step CRUD routes),
 * and the completion choke point (lib/community/roadmap-completion.ts).
 *
 * Mapping targets are BrandMembership columns ONLY — NEVER User.email (the
 * next-auth login identity). EMAIL is a collectable field type but has no
 * mapping option at all (see ROADMAP_FIELD_MAPPINGS below); this is a
 * structural guarantee, not just a runtime check.
 */
import { z } from "zod";
import { httpUrlSchema } from "@/lib/portfolio/schema";

export const ROADMAP_FIELD_TYPES = ["TEXT", "NUMBER", "URL", "PHONE", "EMAIL"] as const;
export type RoadmapStepFieldType = (typeof ROADMAP_FIELD_TYPES)[number];

// NOTE: no "EMAIL" value here — by construction an EMAIL-typed field can never
// be assigned a mapping (see mappingCompatibleWithType below), so it can never
// auto-fill anything, let alone User.email.
export const ROADMAP_FIELD_MAPPINGS = ["NONE", "PORTFOLIO_URL", "PHONE"] as const;
export type RoadmapStepFieldMapping = (typeof ROADMAP_FIELD_MAPPINGS)[number];

/** Bounded-input house style (see recon: max fields per step). */
export const ROADMAP_STEP_FIELD_MAX = 10;

/** Kinds a field may be attached to — LESSON is forbidden (auto-completes with zero input). */
export const ROADMAP_FIELD_ALLOWED_KINDS = ["TODO", "MODULE"] as const;

/**
 * A mapping is only valid on a field of the matching type — PORTFOLIO_URL
 * requires a URL field, PHONE requires a PHONE field. NONE is always valid.
 */
export function mappingCompatibleWithType(
  type: RoadmapStepFieldType,
  mapping: RoadmapStepFieldMapping,
): boolean {
  if (mapping === "NONE") return true;
  if (mapping === "PORTFOLIO_URL") return type === "URL";
  if (mapping === "PHONE") return type === "PHONE";
  return false;
}

// ─── Field DEFINITION schema (leader CRUD) ────────────────────────────────

export const roadmapStepFieldDefSchema = z
  .object({
    // Present on an existing field being updated (PATCH full-replace
    // reconciliation); absent/undefined for a brand-new field.
    id: z.string().min(1).optional(),
    label: z.string().trim().min(1).max(200),
    type: z.enum(ROADMAP_FIELD_TYPES),
    required: z.boolean().optional().default(false),
    mapping: z.enum(ROADMAP_FIELD_MAPPINGS).optional().default("NONE"),
  })
  .refine((f) => mappingCompatibleWithType(f.type, f.mapping), {
    message: "This mapping isn't compatible with the field type",
    path: ["mapping"],
  });
export type RoadmapStepFieldDef = z.infer<typeof roadmapStepFieldDefSchema>;

export const roadmapStepFieldsArraySchema = z
  .array(roadmapStepFieldDefSchema)
  .max(ROADMAP_STEP_FIELD_MAX, `A step can have at most ${ROADMAP_STEP_FIELD_MAX} fields`);

// ─── Field RESPONSE schema (member submission) ────────────────────────────

export const fieldResponseSubmitSchema = z.object({
  fieldId: z.string().min(1),
  // Raw, un-typed-validated at the transport boundary — validated against the
  // field's OWN type inside gateFieldResponses (the field's type lives in the
  // DB, not in the request).
  value: z.string().max(2000),
});
export const fieldResponsesArraySchema = z
  .array(fieldResponseSubmitSchema)
  .max(ROADMAP_STEP_FIELD_MAX);
export type FieldResponseInput = z.infer<typeof fieldResponseSubmitSchema>;

// ─── Per-type VALUE validators ─────────────────────────────────────────────
// A submitted value must be non-empty (emptiness = "no answer", handled by the
// required-field gate, not here) and shape-valid for its field's type.

// NUMBER: explicit min/max caps — z.coerce.number().min(0) alone still admits
// Infinity (JSON "1e999" → Infinity survives .min()/.max() with no upper
// bound); .finite() plus an explicit ceiling closes that (lib/pay-validation.ts
// documents the same hazard).
const numberValueSchema = z.coerce
  .number()
  .finite("Enter a valid number")
  .min(-1_000_000_000, "Number is out of range")
  .max(1_000_000_000, "Number is out of range");

// No PHONE precedent elsewhere in the repo — this permissive pattern is
// invented, not battle-tested; intl numbers with unusual formatting may
// false-reject (recon CONCERN, carried forward).
const phoneValueSchema = z
  .string()
  .trim()
  .min(7, "Enter a valid phone number")
  .max(20, "Enter a valid phone number")
  .regex(/^[+0-9()\-.\s]+$/, "Enter a valid phone number");

const emailValueSchema = z.string().trim().email("Enter a valid email").max(254);

const textValueSchema = z.string().trim().min(1, "Enter a value").max(2000);

const urlValueSchema = httpUrlSchema(512);

export type FieldValueResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/** Validate a single submitted (non-empty) raw value against its field's type. */
export function validateFieldValue(type: RoadmapStepFieldType, raw: string): FieldValueResult {
  switch (type) {
    case "TEXT": {
      const r = textValueSchema.safeParse(raw);
      return r.success ? { ok: true, value: r.data } : { ok: false, error: "Enter a value" };
    }
    case "NUMBER": {
      const r = numberValueSchema.safeParse(raw.trim());
      return r.success
        ? { ok: true, value: String(r.data) }
        : { ok: false, error: r.error.issues[0]?.message ?? "Enter a valid number" };
    }
    case "URL": {
      const r = urlValueSchema.safeParse(raw);
      return r.success
        ? { ok: true, value: r.data }
        : { ok: false, error: r.error.issues[0]?.message ?? "Enter a valid URL" };
    }
    case "PHONE": {
      const r = phoneValueSchema.safeParse(raw);
      return r.success
        ? { ok: true, value: r.data }
        : { ok: false, error: r.error.issues[0]?.message ?? "Enter a valid phone number" };
    }
    case "EMAIL": {
      const r = emailValueSchema.safeParse(raw);
      return r.success
        ? { ok: true, value: r.data }
        : { ok: false, error: r.error.issues[0]?.message ?? "Enter a valid email" };
    }
  }
}

// ─── The required-field GATE (used by recordRoadmapCompletion) ───────────

export interface StepFieldForGate {
  id: string;
  type: RoadmapStepFieldType;
  required: boolean;
}

export type FieldGateResult =
  | { ok: true; validated: { fieldId: string; value: string }[] }
  | { ok: false; fieldErrors: Record<string, string> };

/**
 * Validate a member's submitted field responses against a step's field
 * definitions:
 *  - any responseId that doesn't belong to THIS step's fields is rejected
 *    outright (cross-tenant / cross-step IDOR defense-in-depth — the route
 *    layer should already scope fieldIds to the step, but this is the last
 *    line of defense inside the atomic completion transaction);
 *  - a required field with no (or a blank) response is rejected;
 *  - a present value must pass its field's type-specific validator;
 *  - an optional field left blank is simply skipped (not an error, not
 *    written).
 */
export function gateFieldResponses(
  fields: StepFieldForGate[],
  responses: FieldResponseInput[],
): FieldGateResult {
  const fieldIds = new Set(fields.map((f) => f.id));
  const fieldErrors: Record<string, string> = {};

  for (const r of responses) {
    if (!fieldIds.has(r.fieldId)) {
      fieldErrors[r.fieldId] = "Field does not belong to this step";
    }
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  const byId = new Map(responses.map((r) => [r.fieldId, r.value]));
  const validated: { fieldId: string; value: string }[] = [];
  for (const f of fields) {
    const raw = byId.get(f.id);
    if (raw === undefined || raw.trim() === "") {
      if (f.required) fieldErrors[f.id] = "This field is required";
      continue;
    }
    const result = validateFieldValue(f.type, raw);
    if (!result.ok) {
      fieldErrors[f.id] = result.error;
      continue;
    }
    validated.push({ fieldId: f.id, value: result.value });
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  return { ok: true, validated };
}

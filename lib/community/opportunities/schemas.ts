/**
 * lib/community/opportunities/schemas.ts — zod request schemas for every
 * Community Opportunities body + query (plan §2.7, F11 / CR-17).
 *
 * Caps mirror the DB column limits exactly. All string fields TRIM before the
 * length check. Enum query filters (`status`, `kind`) are STRICT — an unknown
 * value (e.g. `kind=DROP`) fails `safeParse` → the route returns 400
 * `invalid_query`, never silently ignored and never a 500. `externalLink` uses
 * `httpUrlSchema(2048)` explicitly (the bare default is 512). Deadlines are
 * validated as strict future calendar dates (see ./deadline.ts).
 *
 * Object schemas use zod's DEFAULT strip behaviour (NOT `.strict()`): a member
 * referral body that carries a client `kind`/`status` is simply ignored — the
 * server hard-sets them — so there is never a "403 vs ignored" contradiction
 * (plan §3.3¹).
 */
import { z } from "zod";
import { httpUrlSchema } from "@/lib/portfolio/schema";
import { isValidFutureDeadline } from "./deadline";

/* -------------------------------------------------------------------------- */
/* Enums                                                                       */
/* -------------------------------------------------------------------------- */

export const opportunityKindSchema = z.enum(["OPPORTUNITY", "REFERRAL"]);
export const opportunityStatusSchema = z.enum([
  "OPEN",
  "PENDING",
  "CLOSED",
  "REJECTED",
]);
export const applicationDecisionStatusSchema = z.enum(["ACCEPTED", "DECLINED"]);
export const applicationStatusSchema = z.enum([
  "PENDING",
  "ACCEPTED",
  "DECLINED",
]);

/* -------------------------------------------------------------------------- */
/* Field caps (== DB column limits)                                            */
/* -------------------------------------------------------------------------- */

const titleField = z.string().trim().min(1).max(200);
const descriptionField = z.string().trim().max(2000);
const nichesField = z.array(z.string().trim().min(1).max(40)).max(10);
const videoTypeField = z.string().trim().max(100);
const bonusesField = z.string().trim().max(500);
const payRangeField = z.string().trim().max(120);
const slotsField = z.number().int().min(1).max(1000);
const externalLinkField = httpUrlSchema(2048);
const noteField = z.string().trim().max(1000);
const deadlineField = z
  .string()
  .refine((d) => isValidFutureDeadline(d), { message: "invalid_deadline" });

/* -------------------------------------------------------------------------- */
/* Create (leader post + member referral share the FULL field set, Q3)         */
/* -------------------------------------------------------------------------- */

export const createOpportunitySchema = z.object({
  title: titleField,
  description: descriptionField.optional(),
  niches: nichesField.optional(),
  videoType: videoTypeField.optional(),
  bonuses: bonusesField.optional(),
  payRange: payRangeField.optional(),
  deadline: deadlineField.optional(),
  slots: slotsField.optional(),
  externalLink: externalLinkField.optional(),
  // Leader may choose the kind (defaults OPPORTUNITY server-side); member
  // referral IGNORES this and is hard-set to REFERRAL.
  kind: opportunityKindSchema.optional(),
});
export type CreateOpportunityInput = z.infer<typeof createOpportunitySchema>;

/* -------------------------------------------------------------------------- */
/* Patch (leader transitions + editable fields, §8)                            */
/* -------------------------------------------------------------------------- */

export const patchOpportunitySchema = z.object({
  status: opportunityStatusSchema.optional(),
  title: titleField.optional(),
  description: descriptionField.optional(),
  niches: nichesField.optional(),
  videoType: videoTypeField.optional(),
  bonuses: bonusesField.optional(),
  payRange: payRangeField.optional(),
  deadline: deadlineField.optional(),
  slots: slotsField.optional(),
  externalLink: externalLinkField.optional(),
});
export type PatchOpportunityInput = z.infer<typeof patchOpportunitySchema>;

/* -------------------------------------------------------------------------- */
/* Apply + decision                                                            */
/* -------------------------------------------------------------------------- */

export const applyOpportunitySchema = z.object({
  note: noteField.optional(),
});
export type ApplyOpportunityInput = z.infer<typeof applyOpportunitySchema>;

export const applicationDecisionSchema = z.object({
  status: applicationDecisionStatusSchema,
});
export type ApplicationDecisionInput = z.infer<typeof applicationDecisionSchema>;

/* -------------------------------------------------------------------------- */
/* Query filters (strict enums → 400 invalid_query)                            */
/* -------------------------------------------------------------------------- */

const nicheFilter = z.string().trim().min(1).max(40);
const qFilter = z.string().trim().max(100);
const cursorFilter = z.string().max(200);

/** Leader moderation board query. `status` narrows to a single tab. */
export const leaderListQuerySchema = z.object({
  status: opportunityStatusSchema.optional(),
  kind: opportunityKindSchema.optional(),
  niche: nicheFilter.optional(),
  videoType: videoTypeField.optional(),
  q: qFilter.optional(),
  sort: z.literal("newest").optional(),
  cursor: cursorFilter.optional(),
});
export type LeaderListQuery = z.infer<typeof leaderListQuerySchema>;

/** Member browse query (no `status` — server fixes OPEN + own referral). */
export const memberListQuerySchema = z.object({
  kind: opportunityKindSchema.optional(),
  niche: nicheFilter.optional(),
  videoType: videoTypeField.optional(),
  q: qFilter.optional(),
  sort: z.literal("newest").optional(),
  cursor: cursorFilter.optional(),
});
export type MemberListQuery = z.infer<typeof memberListQuerySchema>;

/** Leader per-opportunity application queue query. */
export const applicationsListQuerySchema = z.object({
  status: applicationStatusSchema.optional(),
  cursor: cursorFilter.optional(),
});
export type ApplicationsListQuery = z.infer<typeof applicationsListQuerySchema>;

/** Member "my applications" query. */
export const mineQuerySchema = z.object({
  status: applicationStatusSchema.optional(),
  cursor: cursorFilter.optional(),
});
export type MineQuery = z.infer<typeof mineQuerySchema>;

/**
 * Parse a `URLSearchParams` into a plain record for `safeParse`. Only the FIRST
 * value of a repeated key is kept (a repeated `?status=` is not a multi-select).
 */
export function searchParamsToObject(
  params: URLSearchParams,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    if (!(k in out)) out[k] = v;
  }
  return out;
}

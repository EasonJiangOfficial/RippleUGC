/**
 * lib/community/opportunities/write-data.ts — build the persisted column values
 * for an opportunity create / field-edit from parsed zod input.
 *
 * Central so leader-create, member-referral-create, and leader-edit all
 * normalize identically (niches lower-cased/deduped, blank optional text → null,
 * deadline string → UTC end-of-day instant). Every builder returns a BRAND-NEW
 * object and a BRAND-NEW niches array (immutability rail / verifier C7) — the
 * returned value never aliases the caller's parsed input.
 */
import { deadlineDateToInstant } from "./deadline";
import { normalizeNiches } from "./niches";
import type {
  CreateOpportunityInput,
  PatchOpportunityInput,
} from "./schemas";

/** Trim + coerce an empty optional string to `null` (never persist `""`). */
export function blankToNull(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The shared display columns common to leader posts and member referrals. */
export interface OpportunityCreateFields {
  title: string;
  description: string | null;
  niches: string[];
  videoType: string | null;
  bonuses: string | null;
  payRange: string | null;
  deadline: Date | null;
  slots: number | null;
  externalLink: string | null;
}

export function buildCreateFields(
  input: CreateOpportunityInput,
): OpportunityCreateFields {
  return {
    title: input.title.trim(),
    description: blankToNull(input.description),
    niches: normalizeNiches(input.niches),
    videoType: blankToNull(input.videoType),
    bonuses: blankToNull(input.bonuses),
    payRange: blankToNull(input.payRange),
    deadline: input.deadline ? deadlineDateToInstant(input.deadline) : null,
    slots: input.slots ?? null,
    externalLink: blankToNull(input.externalLink),
  };
}

/**
 * Editable-field updates from a PATCH body. ONLY includes keys the caller
 * actually supplied (an absent field is left unchanged) — `status`/`slots` are
 * handled by the state machine, NOT here. Returns a fresh object; niches is a
 * fresh normalized array.
 */
export function buildEditFields(
  input: PatchOpportunityInput,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = input.title.trim();
  if (input.description !== undefined) {
    data.description = blankToNull(input.description);
  }
  if (input.niches !== undefined) data.niches = normalizeNiches(input.niches);
  if (input.videoType !== undefined) {
    data.videoType = blankToNull(input.videoType);
  }
  if (input.bonuses !== undefined) data.bonuses = blankToNull(input.bonuses);
  if (input.payRange !== undefined) data.payRange = blankToNull(input.payRange);
  if (input.deadline !== undefined) {
    data.deadline = input.deadline ? deadlineDateToInstant(input.deadline) : null;
  }
  if (input.externalLink !== undefined) {
    data.externalLink = blankToNull(input.externalLink);
  }
  return data;
}

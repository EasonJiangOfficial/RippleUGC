/**
 * Pure diff helper for the planner slideout's server-side draft autosave.
 *
 * Given the last set of values known to be on the server (`last`) and the
 * current form values (`next`), return ONLY the fields whose value changed —
 * so a PATCH carries the minimal set and a no-op edit produces an empty object
 * (→ no request). Callers pass the FULL current field set as `next`, so the
 * returned diff is the complete pending set (reverting an edit yields `{}`).
 *
 * Immutable + dependency-free → trivially unit-testable without React.
 *
 * Field nullability mirrors PATCH /api/posts/[id] (patchSchema): description is
 * a plain string ("" clears it); script / hashtags / campaignId are nullable
 * (send `null` to clear — note campaignId rejects "" via .min(1)).
 */
export interface DraftServerFields {
  description?: string;
  script?: string | null;
  hashtags?: string | null;
  campaignId?: string | null;
}

const DRAFT_FIELD_KEYS: ReadonlyArray<keyof DraftServerFields> = [
  "description",
  "script",
  "hashtags",
  "campaignId",
];

export function diffDraftFields(
  last: DraftServerFields,
  next: DraftServerFields,
): DraftServerFields {
  const out: DraftServerFields = {};
  for (const key of DRAFT_FIELD_KEYS) {
    if (!(key in next)) continue;
    if (next[key] !== last[key]) {
      // Assign preserving the per-key type.
      Object.assign(out, { [key]: next[key] });
    }
  }
  return out;
}

export function hasChanges(fields: DraftServerFields): boolean {
  return Object.keys(fields).length > 0;
}

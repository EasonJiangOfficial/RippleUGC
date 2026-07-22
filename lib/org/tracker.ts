/**
 * Shared validation for the org-custom creator progress tracker — the phases a
 * brand/community team defines in settings (TrackerPhase) and the per-membership
 * tracker fields (traffic light, start date, next milestone, bottleneck notes,
 * current phase) they set from the tracker table. Used by the
 * /api/org/tracker-phases routes and /api/org/members/[creatorId]/tracker so
 * create/rename and the per-field PATCH enforce IDENTICAL rules.
 *
 * Deliberately mirrors lib/org/member-statuses.ts (the house pattern): the
 * REQUIRED `?orgKind=brand|community` parser and the case-insensitive duplicate
 * check are REUSED from there (re-exported), never duplicated, so both features
 * fail closed on tenant selection the exact same way.
 */
import type { TrackerLight } from "@prisma/client";
// Reuse — do NOT duplicate — the shared orgKind parser and the case-insensitive
// duplicate-label check that member statuses already established.
import { parseOrgKindParam, isDuplicateLabel } from "@/lib/org/member-statuses";

export { parseOrgKindParam, isDuplicateLabel };
export type { TrackerLight };

/** Hard cap on tracker phases per org (keeps the phase dropdown sane). */
export const MAX_TRACKER_PHASES = 20;

/** Phase label length bound (trimmed). */
export const TRACKER_PHASE_LABEL_MAX = 40;

/** Next-milestone free-text bound (trimmed). */
export const TRACKER_MILESTONE_MAX = 200;

/** Bottleneck-notes free-text bound (trimmed). */
export const TRACKER_NOTES_MAX = 2000;

/** The three traffic-light values (GREEN = on track, YELLOW = at risk, RED = blocked). */
export const TRACKER_LIGHTS = ["GREEN", "YELLOW", "RED"] as const;

/** The wire shape of one tracker phase (list/create/update responses). */
export interface TrackerPhasePayload {
  id: string;
  label: string;
  sortOrder: number;
}

/**
 * The per-membership tracker fields as they ride the roster responses and the
 * PATCH result. `startDate` is an ISO string (JSON-serialized DateTime) or null;
 * `phase` is one of the org's own TrackerPhase rows or null.
 */
export interface TrackerFieldsPayload {
  light: TrackerLight | null;
  startDate: string | null;
  milestone: string | null;
  notes: string | null;
  phase: TrackerPhasePayload | null;
}

/**
 * The tracker* columns (+ resolved phase relation) as a membership row carries
 * them. The shared shape the roster reads and the PATCH route selects back, so
 * both project to {@link TrackerFieldsPayload} through ONE mapper.
 */
export interface TrackerRowFields {
  trackerLight: TrackerLight | null;
  trackerStartDate: Date | null;
  trackerMilestone: string | null;
  trackerNotes: string | null;
  trackerPhase: TrackerPhasePayload | null;
}

/**
 * Project a membership's tracker columns to the wire payload. `startDate` is
 * emitted as an ISO string (or null) so the roster and the PATCH result agree
 * byte-for-byte regardless of how the caller serializes the rest of the row.
 */
export function trackerFieldsFromRow(row: TrackerRowFields): TrackerFieldsPayload {
  return {
    light: row.trackerLight,
    startDate: row.trackerStartDate
      ? row.trackerStartDate.toISOString()
      : null,
    milestone: row.trackerMilestone,
    notes: row.trackerNotes,
    phase: row.trackerPhase,
  };
}

/**
 * The Prisma SELECT fragment for a membership's tracker columns + phase
 * relation. Spread into a roster `select`, or used as the update `select`, so
 * the tracker fields ride the EXISTING membership read (no N+1).
 *
 * SELECT-only: it names scalar columns (trackerLight, …). Prisma's `include`
 * accepts ONLY relations, so spreading this into an `include` throws a
 * PrismaClientValidationError at runtime — use {@link TRACKER_PHASE_INCLUDE}
 * there instead (include returns every scalar automatically).
 */
export const TRACKER_MEMBERSHIP_SELECT = {
  trackerLight: true,
  trackerStartDate: true,
  trackerMilestone: true,
  trackerNotes: true,
  trackerPhase: { select: { id: true, label: true, sortOrder: true } },
} as const;

/**
 * The Prisma INCLUDE fragment for a membership's tracker — the phase RELATION
 * only. Spread into an `include` block (where scalar columns come back
 * automatically, so {@link trackerFieldsFromRow} still receives trackerLight
 * etc.). This is the include-safe counterpart to {@link TRACKER_MEMBERSHIP_SELECT}.
 */
export const TRACKER_PHASE_INCLUDE = {
  trackerPhase: { select: { id: true, label: true, sortOrder: true } },
} as const;

/**
 * Validate + normalize a phase label. Returns the trimmed label, or an error
 * string suitable for a 400 body. (Clone of parseStatusLabel — phases have no
 * color, only a label.)
 */
export function parsePhaseLabel(
  value: unknown,
): { label: string; error: null } | { label: null; error: string } {
  if (typeof value !== "string") {
    return { label: null, error: "Label is required" };
  }
  const label = value.trim();
  if (label.length === 0) {
    return { label: null, error: "Label is required" };
  }
  if (label.length > TRACKER_PHASE_LABEL_MAX) {
    return {
      label: null,
      error: `Label must be at most ${TRACKER_PHASE_LABEL_MAX} characters`,
    };
  }
  return { label, error: null };
}

/**
 * Validate a traffic-light value from a tracker PATCH. `null` clears the light;
 * otherwise it must be exactly one of GREEN/YELLOW/RED. Returns the light (or
 * null) or an error string.
 */
export function parseTrackerLight(
  value: unknown,
): { light: TrackerLight | null; error: null } | { light: null; error: string } {
  if (value === null) return { light: null, error: null };
  if (
    typeof value === "string" &&
    (TRACKER_LIGHTS as readonly string[]).includes(value)
  ) {
    return { light: value as TrackerLight, error: null };
  }
  return { light: null, error: "light must be GREEN, YELLOW, RED, or null" };
}

/**
 * Validate a start-date value from a tracker PATCH. `null` clears the date;
 * otherwise it must be a string parseable to a valid Date (an ISO date/datetime
 * — the date input sends "YYYY-MM-DD"). Returns the Date (or null) or an error.
 */
export function parseTrackerStartDate(
  value: unknown,
): { startDate: Date | null; error: null } | { startDate: null; error: string } {
  if (value === null) return { startDate: null, error: null };
  if (typeof value === "string" && value.trim().length > 0) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) {
      return { startDate: d, error: null };
    }
  }
  return { startDate: null, error: "startDate must be an ISO date string or null" };
}

/**
 * Validate a free-text field (milestone/notes) from a tracker PATCH against a
 * max length. `null` or an empty/blank string clears the field; otherwise the
 * trimmed value must be within `max`. Returns the trimmed value (or null) or an
 * error string carrying the field's name.
 */
function parseTrackerText(
  value: unknown,
  max: number,
  field: string,
): { text: string | null; error: null } | { text: null; error: string } {
  if (value === null) return { text: null, error: null };
  if (typeof value !== "string") {
    return { text: null, error: `${field} must be a string or null` };
  }
  const text = value.trim();
  if (text.length === 0) return { text: null, error: null };
  if (text.length > max) {
    return { text: null, error: `${field} must be at most ${max} characters` };
  }
  return { text, error: null };
}

/** Validate the next-milestone free text (≤200, trimmed; blank → null). */
export function parseTrackerMilestone(
  value: unknown,
): { milestone: string | null; error: null } | { milestone: null; error: string } {
  const r = parseTrackerText(value, TRACKER_MILESTONE_MAX, "milestone");
  return r.error !== null
    ? { milestone: null, error: r.error }
    : { milestone: r.text, error: null };
}

/** Validate the bottleneck notes free text (≤2000, trimmed; blank → null). */
export function parseTrackerNotes(
  value: unknown,
): { notes: string | null; error: null } | { notes: null; error: string } {
  const r = parseTrackerText(value, TRACKER_NOTES_MAX, "notes");
  return r.error !== null
    ? { notes: null, error: r.error }
    : { notes: r.text, error: null };
}

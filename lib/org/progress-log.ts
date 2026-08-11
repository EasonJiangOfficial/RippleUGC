/**
 * Shared validation + payload helpers for the daily progress logger
 * (ProgressLogEntry) — an append-only, dated journal on a member's profile,
 * primarily self-reported by the member, that a leader/manager can also post
 * to. Used by BOTH the leader routes (/api/org/members/[creatorId]/progress-
 * log*) and the member routes (/api/community/member/progress-log*) so
 * validation and the wire payload shape are IDENTICAL on both surfaces.
 *
 * Distinct from BrandMembership.tracker* (mutable "current pipeline state",
 * PR #938) and MemberStatusDefinition (a single current-status pill) — this
 * is a TIMELINE, never overwritten in place. See prisma/schema.prisma's
 * ProgressLogEntry doc comment for the full data-model rationale.
 *
 * Deliberately mirrors lib/org/tracker.ts's own precedent: the REQUIRED
 * `?orgKind=brand|community` parser is REUSED — never duplicated — from
 * lib/org/member-statuses.ts, so every org-scoped feature fails closed on
 * tenant selection the exact same way.
 */
import type {
  ProgressLogAuthorRole,
  ProgressLogVisibility,
} from "@prisma/client";
// Reuse — do NOT duplicate — the shared orgKind parser.
import { parseOrgKindParam } from "@/lib/org/member-statuses";

export { parseOrgKindParam };
export type { ProgressLogAuthorRole, ProgressLogVisibility };

/**
 * ═══ THE CREATOR-FACING READ SCOPE — THE LOAD-BEARING LINE OF THIS FEATURE ══
 *
 * Spread into the `where` of EVERY query whose results can reach the creator
 * the entries are about. TWO owner rulings stack here:
 *   · 2026-08-09: "it should be private, it only pushes to the website,
 *     students shouldnt be able to see" — the `visibility` half; and
 *   · 2026-08-10: "notes on brand or community side should not be visible to
 *     the creator" — the `authorRole` half. EVERY leader-authored entry is an
 *     org-staff note now, not just the ones Discord's `/note` marked PRIVATE.
 *     The web composer on the brand/community profile was writing SHARED (the
 *     column default), so its notes came straight back out of the creator's own
 *     progress view with the manager's name on them.
 *
 * The authorRole half is what makes the fix RETROACTIVE: every leader note
 * already stored as SHARED stops reaching the creator on deploy, without a
 * data backfill. The write path was fixed too (the composer now writes
 * PRIVATE), but a write-path fix alone leaves the existing rows exposed.
 *
 * It exists as ONE exported constant rather than inline literals at each call
 * site for two reasons:
 *   · a new creator-facing reader has an obvious thing to reuse, and the
 *     structure test can pin its presence BY NAME at every such call site
 *     (lib/org/__tests__/progress-log-visibility.structure.test.ts), which an
 *     inline literal makes far harder to assert; and
 *   · it FAILS CLOSED. BOTH halves are allow-lists — "SHARED, and only SHARED",
 *     "MEMBER, and only MEMBER" — never deny-lists. If a third visibility
 *     (TEAM_ONLY, ARCHIVED, …) or a third author role (SYSTEM, …) is ever
 *     added, every creator-facing reader hides it by default until someone
 *     deliberately widens this constant. `NOT: { visibility: PRIVATE }` would
 *     have leaked each new value on the day it was introduced.
 *
 * The authorRole clause is nested under `AND` rather than sitting at the top
 * level so the constant can be spread into a predicate that ALREADY pins
 * `authorRole` itself — lib/community/member-progress-log.ts's `ownWhere` does
 * — without the two colliding (TS2783). Prisma's `AND` takes a single object
 * as happily as an array, so this stays one flat extra clause.
 *
 * LEADER surfaces deliberately do NOT apply it: a manager sees the whole
 * timeline, private entries included and badged, which is the entire point of
 * writing one.
 */
export const CREATOR_VISIBLE_ENTRY_SCOPE = {
  visibility: "SHARED",
  AND: { authorRole: "MEMBER" },
} as const satisfies {
  visibility: ProgressLogVisibility;
  AND: { authorRole: ProgressLogAuthorRole };
};

/**
 * PRIVATE is legal only on a LEADER entry.
 *
 * A MEMBER's own self-report marked private would be invisible to the very
 * person who wrote it — the creator-facing read excludes private rows, and a
 * member's only view of their journal IS that read. So the combination is not
 * "unusual", it is incoherent, and it is refused at the one place both writers
 * pass through rather than being left to each call site to remember.
 *
 * Returns an error string suitable for a 400 body, or null when the pairing is
 * fine.
 */
export function assertVisibilityForAuthorRole(
  authorRole: ProgressLogAuthorRole,
  visibility: ProgressLogVisibility,
): string | null {
  if (visibility === "PRIVATE" && authorRole !== "LEADER") {
    return "Only a leader note can be private";
  }
  return null;
}

/** Body free-text bound (trimmed). Matches TRACKER_NOTES_MAX. */
export const PROGRESS_LOG_BODY_MAX = 2000;

/** Roster-card "latest entry" preview truncation length (characters). */
export const PROGRESS_LOG_PREVIEW_MAX = 120;

/**
 * Days since the latest entry before the card freshness indicator flips to
 * the "stale" (amber) tone. NOT arbitrary — mirrors the exact threshold
 * BrandMembership.roadmapInactiveAlertedAt already uses for "no roadmap
 * progress ≥3d", reused here for consistency rather than invented fresh.
 */
export const PROGRESS_LOG_STALE_DAYS = 3;

/** The wire shape of one journal entry (leader + member GET responses). */
export interface ProgressLogEntryPayload {
  id: string;
  authorRole: "MEMBER" | "LEADER";
  /**
   * Who may read this entry. On a MEMBER surface this is always "SHARED" — a
   * private row never reaches that payload at all (CREATOR_VISIBLE_ENTRY_SCOPE)
   * — so it is carried mainly for the LEADER timeline, which renders a
   * "Private" badge from it. Emitting it on both keeps ONE payload shape.
   */
  visibility: ProgressLogVisibility;
  authorName: string | null;
  /** ISO date (UTC midnight) — the calendar day this entry is FOR. */
  entryDate: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Computed per-viewer by the ROUTE (never stored): true iff the caller is
   * the author AND (authorRole === LEADER OR entryDate === today). Drives
   * the member composer's "edit today's entry inline" affordance; the leader
   * timeline ignores it (leaders moderate via delete, never edit-in-place).
   */
  editable: boolean;
}

/** The roster-card embed — just enough for the freshness indicator + a peek. */
export interface LatestProgressLogEntryPayload {
  authorRole: "MEMBER" | "LEADER";
  entryDate: string;
  bodyPreview: string;
}

/**
 * The Prisma query args for "latest progress-log entry PER creator" (the
 * roster-card embed, §3). Uses Prisma's `distinct` + `orderBy` "latest per
 * group" recipe — a single DB round trip that returns exactly one row per
 * creator, never the whole (append-only, uncapped) history. Exported so a
 * query-shape test can validate it against the REAL generated Prisma client
 * (mirrors TRACKER_MEMBERSHIP_SELECT / BRAND_ROSTER_MEMBERSHIP_INCLUDE's own
 * precedent) and so both roster routes share ONE definition instead of two
 * hand-copied literals drifting apart.
 */
export function latestEntryPerCreatorQuery(
  brandId: string,
  creatorIds: readonly string[],
) {
  return {
    where: { brandId, creatorId: { in: creatorIds as string[] } },
    orderBy: [
      { creatorId: "asc" as const },
      { entryDate: "desc" as const },
      { createdAt: "desc" as const },
    ],
    distinct: ["creatorId"] as Array<"creatorId">,
    select: {
      creatorId: true,
      authorRole: true,
      entryDate: true,
      body: true,
    } as const,
  };
}

/** The minimal row shape {@link toEntryPayload} and {@link computeEditable} need. */
export interface ProgressLogEntryRowLike {
  authorRole: "MEMBER" | "LEADER";
  authorUserId: string;
  entryDate: Date;
}

/**
 * Validate + normalize an entry body. Trims; 1..PROGRESS_LOG_BODY_MAX;
 * whitespace-only collapses to the same "can't be empty" error as a truly
 * empty string (a student who submits only spaces gets the same guardrail).
 */
export function parseLogBody(
  value: unknown,
): { body: string; error: null } | { body: null; error: string } {
  if (typeof value !== "string") {
    return { body: null, error: "Entry can't be empty" };
  }
  const body = value.trim();
  if (body.length === 0) {
    return { body: null, error: "Entry can't be empty" };
  }
  if (body.length > PROGRESS_LOG_BODY_MAX) {
    return {
      body: null,
      error: `Entry must be at most ${PROGRESS_LOG_BODY_MAX} characters`,
    };
  }
  return { body, error: null };
}

/** UTC-midnight timestamp (ms) for a given Date — the calendar-day key. */
function utcMidnightMs(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** True iff two Dates fall on the same UTC calendar day. */
export function isSameUtcDay(a: Date, b: Date): boolean {
  return utcMidnightMs(a) === utcMidnightMs(b);
}

const ENTRY_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validate + normalize an entryDate. `undefined`/`null` → today (UTC
 * midnight, relative to `now`) — the MEMBER-route default. A "YYYY-MM-DD"
 * string is parsed and UTC-midnight-normalized (leader backdating); anything
 * else, an invalid calendar date, or a date after `now`'s UTC day is a 400.
 * No past-date cap in v1 (flagged in the spec's open items).
 */
export function parseEntryDate(
  value: unknown,
  now: Date = new Date(),
): { entryDate: Date; error: null } | { entryDate: null; error: string } {
  const todayMs = utcMidnightMs(now);

  if (value === undefined || value === null) {
    return { entryDate: new Date(todayMs), error: null };
  }
  if (typeof value !== "string") {
    return { entryDate: null, error: "entryDate must be a YYYY-MM-DD string" };
  }
  const m = ENTRY_DATE_RE.exec(value.trim());
  if (!m) {
    return { entryDate: null, error: "entryDate must be a YYYY-MM-DD string" };
  }
  const [, yStr, moStr, dStr] = m;
  const year = Number(yStr);
  const month = Number(moStr);
  const day = Number(dStr);
  const ts = Date.UTC(year, month - 1, day);
  const parsed = new Date(ts);
  // Reject out-of-range components (e.g. "2026-02-30") — Date.UTC silently
  // rolls those into the NEXT month rather than throwing.
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return { entryDate: null, error: "entryDate must be a valid date" };
  }
  if (ts > todayMs) {
    return { entryDate: null, error: "entryDate can't be in the future" };
  }
  return { entryDate: parsed, error: null };
}

/**
 * Per-viewer editability (§1's edit-window rule, computed identically on
 * both the leader and member surfaces): false unless the viewer IS the
 * entry's author; a LEADER-authored entry is then always editable (leaders
 * already freely edit tracker.notes); a MEMBER-authored entry is editable
 * only while its entryDate is still "today" (UTC) — same-day typo fixes,
 * never a silent retroactive rewrite of history.
 */
export function computeEditable(
  entry: ProgressLogEntryRowLike,
  viewerUserId: string,
  now: Date = new Date(),
): boolean {
  if (entry.authorUserId !== viewerUserId) return false;
  if (entry.authorRole === "LEADER") return true;
  return isSameUtcDay(entry.entryDate, now);
}

/** The DB row shape {@link toEntryPayload} projects to the wire payload. */
export interface ProgressLogEntryRow extends ProgressLogEntryRowLike {
  id: string;
  body: string;
  visibility: ProgressLogVisibility;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Project a stored entry + its resolved author display name to the wire
 * payload, computing `editable` for `viewerUserId`. ONE mapper shared by
 * both the leader GET and the member GET routes, so the shape can never
 * drift between the two surfaces.
 */
export function toEntryPayload(
  row: ProgressLogEntryRow,
  authorName: string | null,
  viewerUserId: string,
  now: Date = new Date(),
): ProgressLogEntryPayload {
  return {
    id: row.id,
    authorRole: row.authorRole,
    visibility: row.visibility,
    authorName,
    entryDate: row.entryDate.toISOString(),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editable: computeEditable(row, viewerUserId, now),
  };
}

/**
 * Truncate a body for the roster-card "latest entry" preview. Trims first
 * (a trailing-whitespace body shouldn't count against the limit), then caps
 * at {@link PROGRESS_LOG_PREVIEW_MAX} characters with an ellipsis.
 */
export function truncateBodyPreview(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length <= PROGRESS_LOG_PREVIEW_MAX) return trimmed;
  return `${trimmed.slice(0, PROGRESS_LOG_PREVIEW_MAX).trimEnd()}…`;
}

/** The card freshness indicator's computed state (§4). */
export type ProgressLogFreshness =
  | { kind: "never" }
  | { kind: "today" }
  | { kind: "recent"; daysAgo: number }
  | { kind: "stale"; daysAgo: number };

/**
 * Compute the roster-card freshness state from the member's latest entry
 * date (or null when they have never posted). `daysAgo` is measured in whole
 * UTC calendar days — matches how BrandMembership.roadmapInactiveAlertedAt's
 * own "≥3d" threshold is reasoned about elsewhere in this codebase.
 */
export function computeProgressLogFreshness(
  latestEntryDate: string | null,
  now: Date = new Date(),
): ProgressLogFreshness {
  if (!latestEntryDate) return { kind: "never" };
  const entry = new Date(latestEntryDate);
  const daysAgo = Math.round(
    (utcMidnightMs(now) - utcMidnightMs(entry)) / 86_400_000,
  );
  if (daysAgo <= 0) return { kind: "today" };
  if (daysAgo >= PROGRESS_LOG_STALE_DAYS) return { kind: "stale", daysAgo };
  return { kind: "recent", daysAgo };
}

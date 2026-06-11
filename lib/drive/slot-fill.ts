/**
 * "Drive fills your plan" — slot-fill decisions for the Drive watch-folder
 * ingest (worker/index.ts, processDriveWatchFolder).
 *
 * When a new video lands in a watched Drive folder, the worker first tries to
 * FILL the open planned slot whose CAPTION MATCHES the file's title — a real,
 * videoless ScheduledPost the creator made in the planner (+ New / placeholder
 * click) — instead of always creating a brand-new row. Matching (owner rule):
 *
 *   - Normalize both sides: strip the file extension, trim, collapse
 *     whitespace, compare case-insensitively.
 *   - Fill when the normalized filename EQUALS a slot's normalized caption;
 *     else when EXACTLY ONE open slot's caption STARTS WITH the normalized
 *     filename (covers long captions with hashtags).
 *   - Ambiguous (multiple prefix candidates) or no match: do NOT fill — the
 *     ingest creates a new row exactly as before. Never guess.
 *
 * Only when no slot matches does the ingest fall back to creating a new row
 * exactly as before.
 *
 * Everything here is pure (no prisma import, no queue, no Redis) so the worker
 * can import it AND it can be unit-tested directly — same pattern as
 * lib/drive/schedule-time.ts. The worker supplies a tiny prisma-backed
 * {@link SlotFillStore}; tests supply an in-memory one.
 *
 * Plannable statuses — investigated, not guessed:
 *   - Videoless rows are ONLY created via POST /api/posts/draft, which always
 *     writes status SCHEDULED (PostStatus has no DRAFT member; "draft-ness" is
 *     `videoId: null`).
 *   - PATCH /api/posts/[id] restricts user status writes to SCHEDULED |
 *     CANCELLED, and PENDING_APPROVAL is never user-settable — so a videoless
 *     row can only ever sit at SCHEDULED (open) or CANCELLED (decided).
 *   - Every other status (PUBLISHING/PUBLISHED/PARTIALLY_PUBLISHED/FAILED/
 *     REJECTED/PENDING_APPROVAL) implies the row was decided or already has a
 *     video — never a fill target.
 */

import { VIDEO_EXTENSIONS } from "./video-file";

// ─── Constants ───────────────────────────────────────────────────────────────

/** The only status an open (videoless, undecided) planned row can hold. */
export const PLANNABLE_FILL_STATUSES = ["SCHEDULED"] as const;

export type PlannableFillStatus = (typeof PLANNABLE_FILL_STATUSES)[number];

/**
 * Grace window for "just passed" slots: a planned row whose scheduledFor is up
 * to 6 hours in the past is still fillable (its time is then moved forward to
 * the Drive scheduler's next slot). Anything older is stale planning debris
 * and is left alone.
 */
export const FILL_GRACE_MS = 6 * 60 * 60 * 1000;

/** Upper bound on open-slot candidates fetched per claim attempt. */
export const FILL_CANDIDATE_TAKE = 50;

// ─── Query / claim argument builders (pure, shape-pinned by tests) ──────────

export interface OpenSlotQueryInput {
  readonly campaignId: string;
  readonly userId: string;
  /** Injectable clock for deterministic tests. */
  readonly now: Date;
  readonly graceMs?: number;
  readonly take?: number;
}

export interface OpenSlotWhere {
  readonly campaignId: string;
  readonly userId: string;
  readonly videoId: null;
  readonly status: { readonly in: PlannableFillStatus[] };
  readonly scheduledAt: { readonly gte: Date };
}

export interface OpenSlotQueryArgs {
  readonly where: OpenSlotWhere;
  // Mutable array type (not ReadonlyArray) so the args object is directly
  // assignable to prisma.scheduledPost.findMany's input types.
  readonly orderBy: Array<{ scheduledAt: "asc" } | { createdAt: "asc" }>;
  readonly select: {
    readonly id: true;
    readonly description: true;
    readonly hashtags: true;
    readonly scheduledAt: true;
    readonly targets: { readonly select: { readonly id: true } };
  };
  readonly take: number;
}

/**
 * findMany args for "the open planned slots of this campaign+user", earliest
 * scheduledFor first (createdAt breaks ties deterministically). Scope is
 * always same-campaign AND same-user; videoId null + plannable status are the
 * "open" definition; the gte floor implements the grace window. The matcher
 * then picks the slot whose caption matches the Drive file's title.
 */
export function openSlotQueryArgs(input: OpenSlotQueryInput): OpenSlotQueryArgs {
  const graceMs = input.graceMs ?? FILL_GRACE_MS;
  return {
    where: {
      campaignId: input.campaignId,
      userId: input.userId,
      videoId: null,
      status: { in: [...PLANNABLE_FILL_STATUSES] },
      scheduledAt: { gte: new Date(input.now.getTime() - graceMs) },
    },
    orderBy: [{ scheduledAt: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      description: true,
      hashtags: true,
      scheduledAt: true,
      targets: { select: { id: true } },
    },
    take: input.take ?? FILL_CANDIDATE_TAKE,
  };
}

export interface ClaimSlotInput {
  readonly slotId: string;
  readonly videoId: string;
  readonly claimedAt: Date;
}

export interface ClaimSlotArgs {
  readonly where: {
    readonly id: string;
    /** Atomic guard: a slot that gained a video since the read is NOT ours. */
    readonly videoId: null;
    readonly status: { readonly in: PlannableFillStatus[] };
  };
  readonly data: {
    readonly videoId: string;
    readonly filledFromDriveAt: Date;
  };
}

/**
 * updateMany args that CLAIM one open slot atomically. The `videoId: null` +
 * plannable-status guards in the where clause make two concurrent ingest ticks
 * race-safe: exactly one updateMany returns count 1; the loser sees count 0
 * and falls back per the matching rules. The claim writes videoId AND the
 * filledFromDriveAt provenance marker in the same atomic statement.
 */
export function claimSlotUpdateArgs(input: ClaimSlotInput): ClaimSlotArgs {
  return {
    where: {
      id: input.slotId,
      videoId: null,
      status: { in: [...PLANNABLE_FILL_STATUSES] },
    },
    data: {
      videoId: input.videoId,
      filledFromDriveAt: input.claimedAt,
    },
  };
}

// ─── Title-to-caption matching ───────────────────────────────────────────────

/**
 * Normalization shared by BOTH sides of the match (the Drive file's title and
 * a slot's caption): strip one trailing video-file extension, trim, collapse
 * whitespace runs to single spaces, lowercase.
 *
 * The extension strip uses the known video-extension list
 * (lib/drive/video-file.ts) rather than "anything after the last dot" so a
 * dotted caption like "Launching 6.10" is never corrupted into "Launching 6",
 * while a caption that literally pasted a filename ("demo.mp4") still matches
 * its file. Exactly one trailing extension is stripped.
 */
export function normalizeForSlotMatch(value: string): string {
  return value
    .trim()
    .replace(VIDEO_EXTENSIONS, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export interface SlotCandidate {
  readonly id: string;
  readonly description: string;
  readonly hashtags: string | null;
  readonly scheduledAt: Date;
  readonly targets: ReadonlyArray<{ readonly id: string }>;
}

/**
 * The matching decision for one Drive file against the open slots:
 *   - "exact"     — one or more slots whose normalized caption EQUALS the
 *                   normalized file title. Duplicate captions are
 *                   interchangeable content-wise, so the claim walks them in
 *                   chronological order (the candidates' query order).
 *   - "prefix"    — no exact match, and EXACTLY ONE slot's caption starts
 *                   with the file title (long captions with hashtags).
 *   - "ambiguous" — no exact match and MULTIPLE prefix candidates: never
 *                   guess; the ingest creates a new row.
 *   - "none"      — nothing matches (or the normalized title is empty).
 */
export type SlotMatch =
  | { readonly kind: "exact"; readonly slots: ReadonlyArray<SlotCandidate> }
  | { readonly kind: "prefix"; readonly slot: SlotCandidate }
  | { readonly kind: "ambiguous"; readonly prefixCount: number }
  | { readonly kind: "none" };

/**
 * Pure matching: pick which open slot(s) a Drive file may fill, by
 * TITLE-to-CAPTION. `candidates` must be the openSlotQueryArgs result
 * (chronological order), so exact duplicates keep earliest-first semantics.
 */
export function matchSlotsToFileTitle(
  candidates: ReadonlyArray<SlotCandidate>,
  fileName: string,
): SlotMatch {
  const title = normalizeForSlotMatch(fileName);
  if (title.length === 0) return { kind: "none" };

  const exact = candidates.filter(
    (c) => normalizeForSlotMatch(c.description) === title,
  );
  if (exact.length > 0) return { kind: "exact", slots: exact };

  const prefixed = candidates.filter((c) => {
    const caption = normalizeForSlotMatch(c.description);
    return caption.length > 0 && caption.startsWith(title);
  });
  if (prefixed.length === 1) return { kind: "prefix", slot: prefixed[0] };
  if (prefixed.length > 1) {
    return { kind: "ambiguous", prefixCount: prefixed.length };
  }
  return { kind: "none" };
}

// ─── Claim orchestration ─────────────────────────────────────────────────────

/**
 * The two DB operations the claim needs. The worker backs these with
 * prisma.scheduledPost.findMany / updateMany; tests back them with an
 * in-memory store that honors the same arg shapes.
 */
export interface SlotFillStore {
  findOpenSlots(args: OpenSlotQueryArgs): Promise<SlotCandidate[]>;
  claimSlot(args: ClaimSlotArgs): Promise<{ count: number }>;
}

export interface ClaimMatchingOpenSlotInput {
  readonly campaignId: string;
  readonly userId: string;
  readonly videoId: string;
  /** Raw Drive file name (extension included; normalization strips it). */
  readonly fileName: string;
  readonly now: Date;
  readonly graceMs?: number;
}

/**
 * Find and atomically claim the open planned slot whose caption matches the
 * Drive file's title for this campaign+user. Returns the claimed slot, or
 * null when no slot matches, the match is ambiguous, or a concurrent tick won
 * the race (caller then creates a new row exactly as before).
 *
 *   - Exact matches: duplicate captions are interchangeable, so the claim
 *     walks them in chronological order; a candidate lost to a concurrent
 *     tick falls to the next exact duplicate.
 *   - Prefix match: there is exactly ONE candidate by definition. If the
 *     race is lost, do NOT fall back to a different slot — never guess.
 *
 * Each Drive file claims at most one slot and each slot is claimed by at most
 * one file (the updateMany videoId:null guard).
 */
export async function claimMatchingOpenSlot(
  store: SlotFillStore,
  input: ClaimMatchingOpenSlotInput,
): Promise<SlotCandidate | null> {
  const candidates = await store.findOpenSlots(
    openSlotQueryArgs({
      campaignId: input.campaignId,
      userId: input.userId,
      now: input.now,
      graceMs: input.graceMs,
    }),
  );
  const match = matchSlotsToFileTitle(candidates, input.fileName);

  if (match.kind === "exact") {
    for (const slot of match.slots) {
      const { count } = await store.claimSlot(
        claimSlotUpdateArgs({
          slotId: slot.id,
          videoId: input.videoId,
          claimedAt: input.now,
        }),
      );
      if (count === 1) return slot;
      // Lost the race for this duplicate — try the next exact match.
    }
    return null;
  }

  if (match.kind === "prefix") {
    const { count } = await store.claimSlot(
      claimSlotUpdateArgs({
        slotId: match.slot.id,
        videoId: input.videoId,
        claimedAt: input.now,
      }),
    );
    return count === 1 ? match.slot : null;
  }

  // Ambiguous or no match: never guess — the ingest creates a new row.
  return null;
}

// ─── Fill decisions (caption / hashtags / schedule) ─────────────────────────

/**
 * Caption precedence: the planned row's own caption wins when present; the
 * Drive filename (without extension) is only the fallback for rows that have
 * no caption yet. Whitespace-only counts as "no caption". Under title
 * matching a matched slot always has a caption, so this keeps the row's
 * caption verbatim (original casing/spacing); the fallback arm is defensive.
 */
export function resolveFillCaption(
  rowDescription: string | null | undefined,
  filenameCaption: string,
): string {
  const trimmed = (rowDescription ?? "").trim();
  return trimmed.length > 0 ? rowDescription!.toString() : filenameCaption;
}

/**
 * Hashtag precedence mirrors the caption rule: keep the row's hashtags when
 * present, else fall back to the campaign's defaults (what the new-row ingest
 * stamps), else null.
 */
export function resolveFillHashtags(
  rowHashtags: string | null | undefined,
  campaignDefaultHashtags: string | null | undefined,
): string | null {
  const trimmed = (rowHashtags ?? "").trim();
  if (trimmed.length > 0) return rowHashtags!.toString();
  const fallback = (campaignDefaultHashtags ?? "").trim();
  return fallback.length > 0 ? campaignDefaultHashtags!.toString() : null;
}

/**
 * Schedule decision for a filled slot:
 *   - "keep" — the row's planned time is still in the future; honor it.
 *   - "move" — the row's time already passed (it is inside the grace window,
 *     or it would not have been a candidate); the worker moves it to the
 *     Drive scheduler's next slot time (getNextScheduleTime).
 */
export function resolveFillSchedule(
  rowScheduledAt: Date,
  now: Date,
): "keep" | "move" {
  return rowScheduledAt.getTime() > now.getTime() ? "keep" : "move";
}

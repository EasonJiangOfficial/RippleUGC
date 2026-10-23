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
import { scheduleLeadTime } from "@/lib/scheduling/lead-time";

// ─── Constants ───────────────────────────────────────────────────────────────

/** The only status an open (videoless, undecided) planned row can hold. */
export const PLANNABLE_FILL_STATUSES = ["SCHEDULED"] as const;

export type PlannableFillStatus = (typeof PLANNABLE_FILL_STATUSES)[number];

/**
 * Statuses the FILL machinery itself sets on a claimed row (SCHEDULED before
 * the row write, the fill's target status after) — the only statuses a
 * rollback may restore. A creator's mid-fill CANCEL is outside this set, so
 * the rollback's where-guard leaves it standing (Bugbot, PR #338 round 4).
 */
export const FILL_OWNED_STATUSES = ["SCHEDULED", "PENDING_APPROVAL"] as const;

export type FillOwnedStatus = (typeof FILL_OWNED_STATUSES)[number];

/**
 * Optional past-grace window, in ms. NO LONGER applied by default — the slot
 * matcher is now time-agnostic (a Drive file fills any open SCHEDULED
 * awaiting-video row whose caption matches, whenever it's uploaded; the fill
 * reschedules a past row forward). Retained only for callers that explicitly
 * pass `graceMs` to bound candidates to a recent window.
 */
export const FILL_GRACE_MS = 6 * 60 * 60 * 1000;

/** Open-slot candidates fetched PER PAGE of the claim scan. */
export const FILL_CANDIDATE_TAKE = 50;

/**
 * Hard upper bound on TOTAL open-slot candidates considered per claim
 * attempt (pages of {@link FILL_CANDIDATE_TAKE} until exhausted or this cap).
 * Keeps a pathological backlog of open planned rows from unbounding the
 * 2-minute sweep; hitting the cap is logged and slots scheduled beyond it
 * simply fall through to the new-row path (the pre-pagination behavior).
 */
export const FILL_CANDIDATE_MAX = 1000;

// ─── Query / claim argument builders (pure, shape-pinned by tests) ──────────

export interface OpenSlotQueryInput {
  readonly campaignId: string;
  readonly userId: string;
  /** Injectable clock for deterministic tests. */
  readonly now: Date;
  readonly graceMs?: number;
  readonly take?: number;
  /** Offset for paging through the open-slot candidates (default 0). */
  readonly skip?: number;
}

export interface OpenSlotWhere {
  readonly campaignId: string;
  readonly userId: string;
  readonly videoId: null;
  readonly status: { readonly in: PlannableFillStatus[] };
  // Optional time floor. OMITTED by default so a Drive file fills any open
  // SCHEDULED awaiting-video row whose CAPTION matches, regardless of when the
  // row was scheduled — caption match is the real guard, and a filled past row
  // is rescheduled forward (resolveFillSchedule). Only present when a caller
  // explicitly passes `graceMs` (kept for callers that still want a window).
  readonly scheduledAt?: { readonly gte: Date };
}

export interface OpenSlotQueryArgs {
  readonly where: OpenSlotWhere;
  // Mutable array type (not ReadonlyArray) so the args object is directly
  // assignable to prisma.scheduledPost.findMany's input types.
  readonly orderBy: Array<{ scheduledAt: "asc" } | { createdAt: "asc" }>;
  readonly select: {
    readonly id: true;
    readonly driveWatchFolderId: true;
    readonly description: true;
    readonly hashtags: true;
    readonly scheduledAt: true;
    /**
     * ⛳ THE CREATOR'S OWN PRE-PUBLISH HOLD. Selected because the FILL path is
     * the one Drive path that acts on a row a human already made: the poller's
     * folder-level `postNeedsApproval(folder.campaign)` answer is right for a
     * row the poller CREATES and wrong for one it FILLS. Without this column
     * the fill cannot ask the question at all.
     */
    readonly creatorRequireApproval: true;
    readonly targets: { readonly select: { readonly id: true; readonly swelloUseAccountDefaults: true; readonly igFacebookCrosspost: true; readonly tiktokSoundUrl: true } };
  };
  readonly take: number;
  readonly skip: number;
}

/**
 * findMany args for "the open planned slots of this campaign+user", earliest
 * scheduledFor first (createdAt breaks ties deterministically). Scope is
 * always same-campaign AND same-user; videoId null + plannable status are the
 * "open" definition. No time floor by default — the matcher then picks the slot
 * whose caption matches the Drive file's title, regardless of schedule (pass
 * `graceMs` to additionally bound candidates to a recent window).
 */
export function openSlotQueryArgs(input: OpenSlotQueryInput): OpenSlotQueryArgs {
  return {
    where: {
      campaignId: input.campaignId,
      userId: input.userId,
      videoId: null,
      status: { in: [...PLANNABLE_FILL_STATUSES] },
      // Time-agnostic by default: caption match decides, not the schedule. Only
      // apply a past-floor when a caller explicitly opts in via `graceMs` (the
      // Drive watch sweep passes none → an awaiting-video row is fillable by a
      // matching filename whenever the creator uploads, even if its planned
      // time already passed; the fill then moves the row forward).
      ...(input.graceMs !== undefined
        ? { scheduledAt: { gte: new Date(input.now.getTime() - input.graceMs) } }
        : {}),
    },
    orderBy: [{ scheduledAt: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      driveWatchFolderId: true,
      description: true,
      hashtags: true,
      scheduledAt: true,
      creatorRequireApproval: true,
      targets: { select: { id: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true, tiktokSoundUrl: true } },
    },
    take: input.take ?? FILL_CANDIDATE_TAKE,
    skip: input.skip ?? 0,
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

export interface RollbackSlotClaimInput {
  /** The claimed candidate, AS READ BEFORE the fill mutated anything. */
  readonly slot: SlotCandidate;
  /** The video the failed fill attached — the rollback's ownership guard. */
  readonly videoId: string;
}

export interface RollbackSlotClaimArgs {
  readonly where: {
    readonly id: string;
    /**
     * Ownership guard: only the claim that attached THIS video may be rolled
     * back. If the row was mutated underneath us (it no longer holds our
     * video), updateMany matches nothing (count 0) and the caller must leave
     * the row alone — a rollback never clobbers someone else's state.
     */
    readonly videoId: string;
    /**
     * Status guard: only a row still in a status the FILL machinery itself
     * set (SCHEDULED pre-write, or the fill's target status post-write) may
     * be restored. A creator who CANCELLED the row mid-fill keeps their
     * cancel — restoring it to SCHEDULED would resurrect it (Bugbot,
     * PR #338 round 4) — and the count-0 path also skips the video
     * deletion, so the cascade can never take the cancelled row down.
     */
    readonly status: { readonly in: FillOwnedStatus[] };
  };
  readonly data: {
    readonly driveWatchFolderId: string | null;
    readonly videoId: null;
    readonly filledFromDriveAt: null;
    readonly description: string;
    readonly hashtags: string | null;
    readonly status: PlannableFillStatus;
    readonly scheduledAt: Date;
    readonly publishJobId: null;
  };
}

/**
 * updateMany args that COMPENSATE a failed fill: restore the planned row to
 * its pre-claim, claimable state (videoId/filledFromDriveAt cleared; caption,
 * hashtags, status and scheduledFor put back to the candidate snapshot).
 *
 *   - status is always restored to SCHEDULED — the claim guard only ever
 *     admits SCHEDULED rows, so that IS the pre-claim status.
 *   - publishJobId is nulled: a videoless row cannot publish, and nulling it
 *     turns any publish job the failed dispatch may have enqueued into a
 *     no-op (the publish worker refuses rows whose publishJobId does not
 *     match the job — see the stale-job guard in worker/index.ts).
 *   - Writing snapshot values for fields a partial failure never reached is
 *     a harmless idempotent write — one atomic statement beats reconstructing
 *     which step failed.
 */
export function rollbackSlotClaimArgs(
  input: RollbackSlotClaimInput,
): RollbackSlotClaimArgs {
  return {
    where: {
      id: input.slot.id,
      videoId: input.videoId,
      status: { in: [...FILL_OWNED_STATUSES] },
    },
    data: {
      videoId: null,
      driveWatchFolderId: input.slot.driveWatchFolderId ?? null,
      filledFromDriveAt: null,
      description: input.slot.description,
      hashtags: input.slot.hashtags,
      status: "SCHEDULED",
      scheduledAt: input.slot.scheduledAt,
      publishJobId: null,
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
  readonly driveWatchFolderId?: string | null;
  readonly id: string;
  readonly description: string;
  readonly hashtags: string | null;
  readonly scheduledAt: Date;
  /**
   * The creator's explicit per-post hold, as persisted on the row. Nullable
   * and with NO DB default — only a literal `true` arms the gate's creator
   * branch (`lib/approval/gate.ts`). `POST /api/posts/draft` and
   * `POST /api/posts/batch-plan` both write `true` on the videoless rows this
   * matcher selects, so it is the COMMON case here, not an edge one.
   */
  readonly creatorRequireApproval: boolean | null;
  readonly targets: ReadonlyArray<{ readonly id: string; readonly swelloUseAccountDefaults: boolean | null; readonly igFacebookCrosspost: boolean | null; readonly tiktokSoundUrl: string | null }>;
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
  /** Page size for the candidate scan (default {@link FILL_CANDIDATE_TAKE}). */
  readonly batchSize?: number;
  /** Total candidate cap (default {@link FILL_CANDIDATE_MAX}). */
  readonly maxCandidates?: number;
}

/**
 * Page through ALL open candidate rows (scheduledAt order) and collect them
 * into one list, bounded by `maxCandidates`.
 *
 * Collect-then-match (rather than match-per-page) is load-bearing for the
 * ambiguity semantics: the prefix tier of {@link matchSlotsToFileTitle}
 * requires EXACTLY ONE candidate across ALL open slots. Matching page by page
 * would see "exactly one prefix candidate" inside an early page and wrongly
 * fill it even though a second candidate exists in a later page — the
 * documented behavior (never guess) demands uniqueness be evaluated over the
 * full candidate set, so we gather every page first and run the matcher once.
 *
 * Pages are deduplicated by id: rows claimed by a concurrent tick mid-scan
 * can shift the offset window, and a double-counted slot would fake an
 * "ambiguous" verdict against itself. (The claim itself stays race-safe
 * regardless — the atomic videoId:null guard decides the winner.)
 */
async function collectOpenSlotCandidates(
  store: SlotFillStore,
  input: ClaimMatchingOpenSlotInput,
): Promise<{
  readonly candidates: ReadonlyArray<SlotCandidate>;
  /**
   * True when the scan stopped at `maxCandidates` with more rows unseen —
   * the prefix tier's global-uniqueness rule cannot be trusted on a partial
   * view (Bugbot, PR #338 round 5).
   */
  readonly truncated: boolean;
}> {
  const batchSize = Math.max(1, input.batchSize ?? FILL_CANDIDATE_TAKE);
  const maxCandidates = Math.max(1, input.maxCandidates ?? FILL_CANDIDATE_MAX);
  const collected = new Map<string, SlotCandidate>();
  let skip = 0;
  let truncated = false;

  for (;;) {
    const page = await store.findOpenSlots(
      openSlotQueryArgs({
        campaignId: input.campaignId,
        userId: input.userId,
        now: input.now,
        graceMs: input.graceMs,
        take: batchSize,
        skip,
      }),
    );
    for (const slot of page) {
      if (!collected.has(slot.id)) collected.set(slot.id, slot);
    }
    if (page.length < batchSize) break; // candidates exhausted
    if (collected.size >= maxCandidates) {
      truncated = true;
      console.warn(
        `[slot-fill] Open-slot scan hit the ${maxCandidates}-candidate bound for campaign ${input.campaignId} / user ${input.userId} — open slots scheduled beyond the bound are not considered for "${input.fileName}" (exact matches still fill; prefix matching is disabled on the partial view).`,
      );
      break;
    }
    skip += batchSize;
  }

  // Map preserves page (= chronological) order, so the exact tier's
  // earliest-first claim walk is unchanged.
  return { candidates: [...collected.values()], truncated };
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
 *
 * Candidates are paged in scheduledAt order until exhausted (bounded by
 * `maxCandidates`, default {@link FILL_CANDIDATE_MAX}) and matched in ONE
 * pass — see {@link collectOpenSlotCandidates} for why per-page matching
 * would corrupt the prefix tier's global-uniqueness rule.
 */
export async function claimMatchingOpenSlot(
  store: SlotFillStore,
  input: ClaimMatchingOpenSlotInput,
): Promise<SlotCandidate | null> {
  const { candidates, truncated } = await collectOpenSlotCandidates(
    store,
    input,
  );
  const match = matchSlotsToFileTitle(candidates, input.fileName);

  if (truncated && match.kind === "prefix") {
    // A truncated scan cannot prove the prefix candidate is globally unique
    // (its twin may sit beyond the bound) — never guess on a partial view;
    // the ingest falls through to a new row. Exact matches stay valid:
    // duplicate captions are interchangeable by definition, so an unseen
    // exact twin cannot make an in-bound exact claim wrong (Bugbot, PR #338
    // round 5).
    console.warn(
      `[slot-fill] Prefix match for "${input.fileName}" ignored — the candidate scan was truncated, so uniqueness cannot be verified.`,
    );
    return null;
  }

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
 * A BOOSTED folder keeps a time only when it is at least the 3-hour boosted
 * floor ahead (BOOSTED_MIN_LEAD_MS); a nearer time could never reach Swello,
 * so it moves to the next valid slot, as the new-row import does. A HELD
 * Boosted row needs the 4-hour held floor (HELD_BOOSTED_MIN_LEAD_MS), so its
 * approval window is still open when it is filled.
 */
export function resolveFillSchedule(
  rowScheduledAt: Date,
  now: Date,
  opts: { boosted?: boolean; held?: boolean } = {},
): "keep" | "move" {
  const lead = rowScheduledAt.getTime() - now.getTime();
  if (lead <= 0) return "move";
  return opts.boosted && lead < scheduleLeadTime({ boosted: true, needsApproval: opts.held }).ms ? "move" : "keep";
}

/**
 * "Drive fills your plan" — slot-filling decisions for the Drive watch-folder
 * ingest (worker/index.ts, processDriveWatchFolder).
 *
 * When a new video lands in a watched Drive folder, the worker first tries to
 * FILL the earliest open planned slot — a real, videoless ScheduledPost the
 * creator made in the planner (+ New / placeholder click) — instead of always
 * creating a brand-new row. Only when no open slot exists does the ingest fall
 * back to creating a new row exactly as before.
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
 * "open" definition; the gte floor implements the grace window.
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
 * and moves on to the next candidate. The claim writes videoId AND the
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

// ─── Claim orchestration ─────────────────────────────────────────────────────

export interface SlotCandidate {
  readonly id: string;
  readonly description: string;
  readonly hashtags: string | null;
  readonly scheduledAt: Date;
  readonly targets: ReadonlyArray<{ readonly id: string }>;
}

/**
 * The two DB operations the claim needs. The worker backs these with
 * prisma.scheduledPost.findMany / updateMany; tests back them with an
 * in-memory store that honors the same arg shapes.
 */
export interface SlotFillStore {
  findOpenSlots(args: OpenSlotQueryArgs): Promise<SlotCandidate[]>;
  claimSlot(args: ClaimSlotArgs): Promise<{ count: number }>;
}

export interface ClaimEarliestOpenSlotInput {
  readonly campaignId: string;
  readonly userId: string;
  readonly videoId: string;
  readonly now: Date;
  readonly graceMs?: number;
}

/**
 * Find and atomically claim the earliest open planned slot for this
 * campaign+user. Walks candidates in chronological scheduledFor order and
 * returns the first one whose atomic claim succeeded, or null when no open
 * slot exists (caller then creates a new row exactly as before). A candidate
 * lost to a concurrent tick is simply skipped — each Drive file claims at
 * most one slot and each slot is claimed by at most one file.
 */
export async function claimEarliestOpenSlot(
  store: SlotFillStore,
  input: ClaimEarliestOpenSlotInput,
): Promise<SlotCandidate | null> {
  const candidates = await store.findOpenSlots(
    openSlotQueryArgs({
      campaignId: input.campaignId,
      userId: input.userId,
      now: input.now,
      graceMs: input.graceMs,
    }),
  );
  for (const candidate of candidates) {
    const { count } = await store.claimSlot(
      claimSlotUpdateArgs({
        slotId: candidate.id,
        videoId: input.videoId,
        claimedAt: input.now,
      }),
    );
    if (count === 1) return candidate;
    // Lost the race for this slot — try the next-earliest one.
  }
  return null;
}

// ─── Fill decisions (caption / hashtags / schedule) ─────────────────────────

/**
 * Caption precedence: the planned row's own caption wins when present; the
 * Drive filename (without extension) is only the fallback for rows that have
 * no caption yet. Whitespace-only counts as "no caption" — drafts are created
 * with description "".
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

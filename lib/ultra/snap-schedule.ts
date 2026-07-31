/**
 * lib/ultra/snap-schedule.ts — CREATE-time VA-grid snap for ULTRA (Inc 5b).
 *
 * VAs never choose posting times (plan §7). So when an ULTRA creator (or an
 * admin acting for them) creates a post into a VA-managed brand campaign, the
 * requested time is SNAPPED FORWARD to the first free qualifying VA-grid slot
 * at/after it. If the grid horizon is exhausted (genuinely occupied + no free
 * adjacent slot), the caller surfaces a 409.
 *
 * NON-ULTRA (FREE/PRO/MAX) and ULTRA own/community campaigns are NOT managed —
 * `isVaGridManaged` returns false for them and the caller keeps the raw client
 * time byte-for-byte. This is the load-bearing rail.
 *
 * Reuses the SAME pure grid the dispatch path uses (`buildDayGrids` +
 * `onBrandApproval`). The result is always a VA-grid slot at/after the request —
 * NEVER the raw requested instant: `onBrandApproval` enforces the warmup lead
 * (a slot the request is already AT cannot fit the pre-post warmup, so it
 * advances to the next qualifying one) and applies the deterministic ±3-min
 * anti-fingerprint jitter. So a managed request is "snapped to the grid," not
 * "honored to the minute" — the byte-for-byte rail is the NON-managed path only.
 *
 * CONCURRENCY (Inc 9 fix): slot selection + row write is a non-atomic
 * read→pick→write. `createManagedUltraPost` runs the whole snap+create as ONE
 * `$transaction` under a per-VA advisory lock, so two overlapping creates for
 * the same VA serialize and the second re-snaps around the first's now-committed
 * row (never onto the SAME slot). A partial-unique index on
 * (campaignId, scheduledAt) + a bounded P2002 re-snap retry is the DB backstop.
 * `snapUltraScheduledAt` stays as the pure/standalone snap (unit-tested directly).
 */

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  isVaManagedFulfilmentActive,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";
import { type BrandSponsoredCampaignInput } from "@/lib/posts/warmup-gate";
import {
  buildDayGrids,
  onBrandApproval,
  NoQualifyingSlotError,
  instantToLocal,
} from "@/lib/va/schedule";
import {
  loadUltraSnapContext,
  acquireVaSlotLockForCreator,
  type UltraSnapContext,
} from "@/lib/ultra/schedule-context";

/**
 * Is this row VA-grid managed (so its time must be snapped, not client-chosen)?
 *
 * PRODUCT MODEL (owner): a staff-fulfilled creator only films; the VA + editors
 * handle scheduling. So EVERY post of a ROSTERED creator is grid-managed,
 * brand-sponsored or not (the old brand-campaign requirement is retired).
 * Managed iff the creator holds a VaAssignment AND still holds the entitlement
 * that pays for it, via the shared `isVaManagedFulfilmentActive` predicate.
 * Mirrors `loadVaRosterCampaignSlots`' roster filter + `dispatchUltraPost`'s
 * guard. See lib/va/managed-creator.ts.
 *
 * ⚠️ `creator` MUST be loaded with `MANAGED_FULFILMENT_SELECT`. A payload
 * carrying only `managedByVa` fails closed here, which sends a genuinely managed
 * row down the self-serve path (client-chosen time, no grid snap) rather than
 * crashing — safe, but wrong, so widen the caller's `select`, don't paper over it.
 *
 * `campaign` is retained in the signature (call sites pass it) but no longer
 * consulted — the decision is membership × entitlement only.
 */
export function isVaGridManaged(
  creator: ManagedFulfilmentUser | null | undefined,
  campaign?: BrandSponsoredCampaignInput | null | undefined,
): boolean {
  void campaign;
  return isVaManagedFulfilmentActive(creator);
}

export interface SnapUltraArgs {
  readonly campaignId: string;
  readonly creatorUserId: string;
  /** The client-requested time to snap forward from. */
  readonly requestedAt: Date;
  /** Injectable clock (defaults to now). */
  readonly now?: Date;
}

/**
 * `{ slot }`     = the assigned grid instant;
 * `{ conflict }` = 409 (grid horizon exhausted, no free slot);
 * `{ paused }`   = the campaign is paused (dailyVideos = 0) so it has no grid —
 *                 a clean hold, never a raw-time success (E3).
 */
export type SnapUltraResult =
  | { readonly slot: Date }
  | { readonly conflict: true }
  | { readonly paused: true };

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** "YYYY-MM-DD" for `instant` in `timezone` (grid anchor day). */
function toDateISO(instant: Date, timezone: string): string {
  const { cal } = instantToLocal(instant, timezone);
  return `${cal.year}-${pad2(cal.month)}-${pad2(cal.day)}`;
}

/**
 * Snap a requested time to the VA grid. Anchors selection at
 * `max(now, requestedAt)` so it never snaps into the past and honors a requested
 * future time that already lands on a free grid slot.
 *
 * Returns `{ conflict: true }` ONLY when the grid horizon is exhausted
 * (NoQualifyingSlotError). Any other failure (misconfigured VA/profile, a
 * campaign with no grid) falls back to the requested time so post creation is
 * never blocked — a brand-held post gets its real slot re-assigned at VA
 * approval by `dispatchUltraPost` anyway.
 */
export async function snapUltraScheduledAt(
  args: SnapUltraArgs,
  client: typeof prisma | Prisma.TransactionClient = prisma,
): Promise<SnapUltraResult> {
  const core = await snapCore(args, client);
  if (core.kind === "conflict") return { conflict: true };
  if (core.kind === "paused") return { paused: true };
  return { slot: core.slot };
}

/**
 * The shared snap core: load the VA context (via `client` so it can run under an
 * advisory lock in a tx), materialize the grid, and pick the slot.
 *   - `slot`     → a real grid slot + the resolved `ctx` (vaUserId + warmup mins).
 *   - `conflict` → the horizon is genuinely exhausted (NoQualifyingSlotError).
 *   - `paused`   → the campaign is paused (dailyVideos = 0) so it is absent from
 *                  the VA roster and has no grid; a clean hold, never a raw-time
 *                  success and never an admin capacity alert (E3).
 *   - `fallback` → a genuine VA/profile misconfig (no VA / no VaProfile); keep the
 *                  requested time so post creation is never blocked (no `ctx`, so
 *                  no warmup mint).
 */
type SnapCoreResult =
  | { readonly kind: "slot"; readonly slot: Date; readonly ctx: UltraSnapContext }
  | { readonly kind: "fallback"; readonly slot: Date }
  | { readonly kind: "conflict" }
  | { readonly kind: "paused" };

async function snapCore(
  args: SnapUltraArgs,
  client: typeof prisma | Prisma.TransactionClient,
): Promise<SnapCoreResult> {
  const now = args.now ?? new Date();
  const anchor = new Date(Math.max(now.getTime(), args.requestedAt.getTime()));
  let ctx: UltraSnapContext;
  try {
    ctx = await loadUltraSnapContext(args.creatorUserId, args.campaignId, now, client);
  } catch (err) {
    // No VA / no VaProfile — don't block creation; keep the requested time.
    console.warn(
      `[ultra/snap] falling back to requested time (no VA context) for campaign ${args.campaignId}:`,
      err instanceof Error ? err.message : err,
    );
    return { kind: "fallback", slot: args.requestedAt };
  }
  // E3: the VA context loaded (VA + VaProfile exist), but this campaign is ABSENT
  // from the roster. `loadVaRosterCampaignSlots` only drops a managed brand
  // campaign (the caller already gated on `isVaGridManaged` + non-archived) when
  // `dailyVideos = 0` — i.e. it is PAUSED. With no grid to snap onto, the old code
  // let `onBrandApproval` throw a plain error → `fallback` → the create routes
  // persisted AND enqueued the RAW creator-chosen time. Surface an explicit
  // `paused` result instead so the caller holds the post (409) with an actionable
  // message — never a raw-time success, never an admin capacity alert. The genuine
  // no-VA / no-VaProfile misconfig above still falls back, unchanged.
  if (!ctx.campaigns.some((c) => c.campaignId === args.campaignId)) {
    return { kind: "paused" };
  }
  try {
    const slot = onBrandApproval({
      campaignId: args.campaignId,
      videoId: `snap-${args.campaignId}-${anchor.getTime()}`,
      grids: buildDayGrids(ctx.profile, ctx.campaigns, toDateISO(anchor, ctx.profile.timezone)),
      placedTimesUtc: ctx.placedTimesUtc,
      lastPostOnAccountUtc: ctx.lastPostOnAccountUtc,
      nowUtc: anchor,
      profile: ctx.profile,
    });
    return { kind: "slot", slot, ctx };
  } catch (err) {
    if (err instanceof NoQualifyingSlotError) return { kind: "conflict" };
    // Misconfiguration / no grid — don't block creation; keep the requested time.
    console.warn(
      `[ultra/snap] falling back to requested time for campaign ${args.campaignId}:`,
      err instanceof Error ? err.message : err,
    );
    return { kind: "fallback", slot: args.requestedAt };
  }
}

/**
 * The raw partial-unique index name (see 20260708180000_scope_va_grid_slot_unique).
 * Renamed from the original GLOBAL `..._active_key` when the invariant was scoped
 * to `vaGridManaged` rows — the `scheduledAt`+`campaignId` meta.target fallbacks
 * below keep matching either name, so an in-flight P2002 during deploy is caught
 * regardless of which index it came from.
 */
const SLOT_UNIQUE_INDEX = "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key";

/**
 * Is `err` the (campaignId, scheduledAt) occupying-slot unique violation? Used
 * to trigger the defense-in-depth re-snap retry — every OTHER P2002 (e.g. the
 * Video drive-dedupe) must propagate untouched.
 */
export function isSlotConflictError(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (err.code !== "P2002") return false;
  const target = err.meta?.target;
  if (typeof target === "string") {
    return target === SLOT_UNIQUE_INDEX || target.includes("scheduledAt");
  }
  if (Array.isArray(target)) {
    return target.includes("scheduledAt") && target.includes("campaignId");
  }
  // Some drivers omit meta.target for a raw partial-index violation — fall back
  // to matching the constraint name in the message.
  return typeof err.message === "string" && err.message.includes(SLOT_UNIQUE_INDEX);
}

/** Injectable clock + the create callback for {@link createManagedUltraPost}. */
export interface ManagedCreateArgs<T> {
  readonly campaignId: string;
  readonly creatorUserId: string;
  /** The client-requested time to snap forward from. */
  readonly requestedAt: Date;
  /** Injectable clock (defaults to now). */
  readonly now?: Date;
  /**
   * Create the ScheduledPost (+ targets) at the assigned `scheduledAt`, INSIDE
   * the same transaction that holds the per-VA advisory lock. Kept as a callback
   * so each route persists its own row shape while sharing the serialization.
   */
  readonly createPost: (
    tx: Prisma.TransactionClient,
    scheduledAt: Date,
  ) => Promise<T>;
}

export type ManagedCreateResult<T> =
  | {
      readonly ok: true;
      readonly post: T;
      readonly slot: Date;
      /**
       * Present only when the VA context resolved (real grid slot) — the caller
       * mints the PRE/POST warmup tasks with these. `null` on a misconfig
       * fallback (no VA/profile), where there is nothing to mint.
       */
      readonly vaUserId: string | null;
      readonly warmupPreMin: number | null;
      readonly warmupPostMin: number | null;
    }
  | { readonly conflict: true }
  /** The campaign is paused (dailyVideos = 0) — a clean hold (E3). Nothing was
   *  persisted or enqueued; the caller returns a 409 with an actionable message. */
  | { readonly paused: true };

const MAX_SLOT_CONFLICT_RETRIES = 4;

/**
 * Serialize a VA-grid-managed post's snap + create as ONE atomic unit so two
 * concurrent creates for the SAME VA can never land on the same slot (Inc 9
 * fix). Runs `acquireVaSlotLockForCreator` → `snapCore` (placed-pool read) →
 * `createPost` inside a single `$transaction`; the second waiter re-snaps around
 * the first's now-committed row. A P2002 on the partial-unique slot index (a
 * duplicate the lock somehow missed) triggers a bounded re-snap retry.
 *
 * Any slow work (Drive download/upload) MUST run BEFORE this so the lock is held
 * only for the fast snap+insert, never for network I/O.
 */
export async function createManagedUltraPost<T>(
  args: ManagedCreateArgs<T>,
): Promise<ManagedCreateResult<T>> {
  for (let attempt = 1; attempt <= MAX_SLOT_CONFLICT_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        // (1) Per-VA lock FIRST so the placed-pool read below reflects any sibling
        //     that committed just before us (best-effort on raw-less unit mocks).
        await acquireVaSlotLockForCreator(tx, args.creatorUserId);
        // (2) Snap UNDER the lock — reads the placed pool via `tx`.
        const core = await snapCore(
          {
            campaignId: args.campaignId,
            creatorUserId: args.creatorUserId,
            requestedAt: args.requestedAt,
            now: args.now,
          },
          tx,
        );
        if (core.kind === "conflict") {
          return { conflict: true } as const;
        }
        if (core.kind === "paused") {
          // Paused campaign (dailyVideos = 0) — no grid to snap onto. Return
          // WITHOUT creating/updating anything (E3): the caller surfaces a clean
          // 409 hold, never a raw-time success. The tx only took the advisory
          // lock + reads, so committing here is a harmless no-op.
          return { paused: true } as const;
        }
        const slot = core.slot;
        const post = await args.createPost(tx, slot);
        if (core.kind === "slot") {
          return {
            ok: true as const,
            post,
            slot,
            vaUserId: core.ctx.vaUserId,
            warmupPreMin: core.ctx.profile.warmupPreMin,
            warmupPostMin: core.ctx.profile.warmupPostMin,
          };
        }
        return {
          ok: true as const,
          post,
          slot,
          vaUserId: null,
          warmupPreMin: null,
          warmupPostMin: null,
        };
      });
    } catch (err) {
      // Defense-in-depth: the partial-unique index caught an exact-instant
      // duplicate the advisory lock missed. Re-run the whole locked snap+create
      // so the re-snap sees the now-committed sibling and picks a fresh slot.
      // Bounded so a genuine persistent conflict still surfaces to the caller.
      if (isSlotConflictError(err) && attempt < MAX_SLOT_CONFLICT_RETRIES) {
        continue;
      }
      throw err;
    }
  }
  // Unreachable: the loop returns or throws on the final attempt.
  throw new Error("createManagedUltraPost: exhausted slot-conflict retries");
}

/** Injectable clock + the UPDATE callback for {@link rescheduleManagedUltraPost}. */
export interface ManagedRescheduleArgs<T> {
  readonly campaignId: string;
  readonly creatorUserId: string;
  /** The client-requested time to snap forward from. */
  readonly requestedAt: Date;
  /** Injectable clock (defaults to now). */
  readonly now?: Date;
  /**
   * Persist the ScheduledPost patch AT the assigned `scheduledAt`, INSIDE the
   * same transaction that holds the per-VA advisory lock. Kept as a callback so
   * the route applies its full edit payload (description/status/campaign/…) while
   * sharing the exact snap + serialization + re-snap the CREATE path uses.
   */
  readonly updatePost: (
    tx: Prisma.TransactionClient,
    scheduledAt: Date,
  ) => Promise<T>;
}

/** Same result shape as {@link createManagedUltraPost}. */
export type ManagedRescheduleResult<T> = ManagedCreateResult<T>;

/**
 * The EDIT-path sibling of {@link createManagedUltraPost} (Inc 5b/9 — D1).
 *
 * The CREATE route already snaps + advisory-locks a VA-grid-managed ULTRA brand
 * post (PR #719); the PATCH reschedule / campaign-move path never did, so a
 * managed post could be moved to ANY time off the VA grid. This runs the same
 * `acquireVaSlotLockForCreator` → `snapCore` (placed-pool read under the lock) →
 * caller UPDATE at the SNAPPED slot as ONE `$transaction`, with the identical
 * bounded P2002 re-snap retry, so a concurrent create/reschedule for the SAME VA
 * serializes and re-snaps around the committed sibling instead of colliding.
 *
 * DELIBERATELY standalone (not factored through `createManagedUltraPost`) so it
 * stays decoupled from that export — a concurrent round also edits this file's
 * create path. It only reuses the stable in-module `snapCore` /
 * `acquireVaSlotLockForCreator` / `isSlotConflictError` / retry-bound primitives.
 */
export async function rescheduleManagedUltraPost<T>(
  args: ManagedRescheduleArgs<T>,
): Promise<ManagedRescheduleResult<T>> {
  for (let attempt = 1; attempt <= MAX_SLOT_CONFLICT_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        // (1) Per-VA lock FIRST so the placed-pool read reflects any sibling that
        //     committed just before us (best-effort on raw-less unit mocks).
        await acquireVaSlotLockForCreator(tx, args.creatorUserId);
        // (2) Snap UNDER the lock — reads the placed pool via `tx`.
        const core = await snapCore(
          {
            campaignId: args.campaignId,
            creatorUserId: args.creatorUserId,
            requestedAt: args.requestedAt,
            now: args.now,
          },
          tx,
        );
        if (core.kind === "conflict") {
          return { conflict: true } as const;
        }
        if (core.kind === "paused") {
          // Paused campaign (dailyVideos = 0) — no grid to snap onto. Return
          // WITHOUT creating/updating anything (E3): the caller surfaces a clean
          // 409 hold, never a raw-time success. The tx only took the advisory
          // lock + reads, so committing here is a harmless no-op.
          return { paused: true } as const;
        }
        const slot = core.slot;
        const post = await args.updatePost(tx, slot);
        if (core.kind === "slot") {
          return {
            ok: true as const,
            post,
            slot,
            vaUserId: core.ctx.vaUserId,
            warmupPreMin: core.ctx.profile.warmupPreMin,
            warmupPostMin: core.ctx.profile.warmupPostMin,
          };
        }
        return {
          ok: true as const,
          post,
          slot,
          vaUserId: null,
          warmupPreMin: null,
          warmupPostMin: null,
        };
      });
    } catch (err) {
      // Defense-in-depth: a P2002 on the partial-unique slot index the advisory
      // lock somehow missed → re-run the whole locked snap+update so the re-snap
      // sees the now-committed sibling. Bounded so a genuine conflict surfaces.
      if (isSlotConflictError(err) && attempt < MAX_SLOT_CONFLICT_RETRIES) {
        continue;
      }
      throw err;
    }
  }
  // Unreachable: the loop returns or throws on the final attempt.
  throw new Error("rescheduleManagedUltraPost: exhausted slot-conflict retries");
}

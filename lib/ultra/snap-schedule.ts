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
 * Prisma READS only — safe in the Next.js app; never imports worker code.
 */

import {
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan";
import {
  isBrandSponsoredCampaign,
  type BrandSponsoredCampaignInput,
} from "@/lib/posts/warmup-gate";
import {
  buildDayGrids,
  onBrandApproval,
  NoQualifyingSlotError,
  instantToLocal,
} from "@/lib/va/schedule";
import { loadUltraSnapContext } from "@/lib/ultra/schedule-context";

/**
 * Is this row VA-grid managed (so its time must be snapped, not client-chosen)?
 * Managed iff the creator's effective plan is ULTRA AND the campaign is a
 * VA-occupying brand campaign (brandId set + non-COMMUNITY brand). Mirrors
 * `loadVaRosterCampaignSlots`' filter + `dispatchUltraPost`'s guard.
 */
export function isVaGridManaged(
  planUser: EffectivePlanUser | null | undefined,
  campaign: BrandSponsoredCampaignInput | null | undefined,
): boolean {
  if (!planUser) return false;
  if (effectivePlan(planUser) !== "ULTRA") return false;
  return isBrandSponsoredCampaign(campaign);
}

export interface SnapUltraArgs {
  readonly campaignId: string;
  readonly creatorUserId: string;
  /** The client-requested time to snap forward from. */
  readonly requestedAt: Date;
  /** Injectable clock (defaults to now). */
  readonly now?: Date;
}

/** `{ slot }` = the assigned grid instant; `{ conflict: true }` = 409 (no slot). */
export type SnapUltraResult = { readonly slot: Date } | { readonly conflict: true };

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
): Promise<SnapUltraResult> {
  const now = args.now ?? new Date();
  const anchor = new Date(Math.max(now.getTime(), args.requestedAt.getTime()));
  try {
    const ctx = await loadUltraSnapContext(args.creatorUserId, args.campaignId, now);
    const grids = buildDayGrids(
      ctx.profile,
      ctx.campaigns,
      toDateISO(anchor, ctx.profile.timezone),
    );
    const slot = onBrandApproval({
      campaignId: args.campaignId,
      videoId: `snap-${args.campaignId}-${anchor.getTime()}`,
      grids,
      placedTimesUtc: ctx.placedTimesUtc,
      lastPostOnAccountUtc: ctx.lastPostOnAccountUtc,
      nowUtc: anchor,
      profile: ctx.profile,
    });
    return { slot };
  } catch (err) {
    if (err instanceof NoQualifyingSlotError) return { conflict: true };
    // Misconfiguration / no grid — don't block creation; keep the requested time.
    console.warn(
      `[ultra/snap] falling back to requested time for campaign ${args.campaignId}:`,
      err instanceof Error ? err.message : err,
    );
    return { slot: args.requestedAt };
  }
}

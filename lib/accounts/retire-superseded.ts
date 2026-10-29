/**
 * RETIRE THE ROW A RECONNECT SUPERSEDED.
 *
 * WHY THIS EXISTS (2026-08-20, production defect)
 * ───────────────────────────────────────────────
 * The Outstand OAuth callback (since deleted in PR #1509) upserted on
 * `@@unique([userId, platform, platformUserId])`. That key is only stable
 * WITHIN one provider: `platformUserId` comes from the provider's callback,
 * and Post for Me and Outstand hand back DIFFERENT ids for the same social
 * account (production: INSTAGRAM @ftc.develops was `17841426004801` under
 * POST_FOR_ME and `28233288879639` under OUTSTAND). So a cross-provider
 * reconnect never matches the existing row and always INSERTS a second one.
 *
 * The creator then sees the same handle twice — one card green, one card
 * "Needs Reconnect" — and the dead row keeps being swept by the view/follower
 * syncs (every sweep filters `disconnectedAt: null`, and nothing had set it).
 * Worse, every scheduled `PostTarget` still points at the DEAD row, whose
 * provider credential is gone, so those posts are guaranteed to fail or be
 * cancelled at publish time.
 *
 * WHAT "SAME ACCOUNT" MEANS HERE, AND WHAT IT GETS WRONG
 * ─────────────────────────────────────────────────────
 * EXCEPTION: YouTube uses canonical channel ids across providers and never
 * enters handle retirement; same-channel connects update the unique row.
 *
 * For the other platforms there is no cross-provider identifier. `platformUserId` and
 * `providerAccountId` are both provider-scoped, so the ONLY signal shared by a
 * Post-for-Me row and an Outstand row for one social account is the @handle.
 * The rule is therefore:
 *
 *     same userId
 *   + same platform
 *   + same normalized @handle (trimmed, leading @ stripped, lowercased)
 *   + a DIFFERENT `provider` from the surviving row
 *   + still live (`disconnectedAt: null`)
 *
 * The provider clause is the safety rail. Two GENUINELY different accounts on
 * one platform (production holds 119 user+platform pairs with more than one
 * account) were connected through the SAME provider, where `platformUserId` is
 * comparable and a difference really does mean a different account — so they
 * can never match each other. Nothing here ever merges two rows that share a
 * provider.
 *
 * KNOWN MIS-HANDLING, stated plainly:
 *   1. HANDLE RENAME. A creator who renames @old → @new before reconnecting
 *      gets no match, so the stale row survives as a duplicate. This under-
 *      matches, which is the safe direction: a leftover card is a cosmetic
 *      bug, a wrongly-merged account is data loss.
 *   2. RECYCLED HANDLE. If a platform frees a handle and the same creator
 *      later connects a DIFFERENT account that took it, the old row is retired
 *      as if it were the same account. It is soft-retired, not deleted, and
 *      its published history stays attached to it, so this is recoverable.
 *   3. HANDLE-LESS CALLBACK. Outstand may omit `username`, in which case the
 *      callback falls back to `platformUserId`. Matching a raw provider id
 *      against a handle would be meaningless, so {@link findSupersededAccounts}
 *      refuses to match at all when the survivor's username IS its
 *      platformUserId.
 *
 * WHAT HAPPENS TO THE OLD ROW: soft retirement only. `disconnectedAt` is
 * stamped — the concept the whole codebase already filters on — and NOTHING
 * ELSE is written. `PostTarget` rows, `PlatformPost` history, the campaign
 * link and earnings attribution all still point at it, which is exactly why a
 * hard delete would be worse than the duplicate it fixes.
 *
 * That last sentence used to be false, and the gap was a money bug: the write
 * below ALSO nulled `campaignId`, which is half of what both pay paths scope
 * the earnings basis by (`lib/pay-cycle-service.ts` — see
 * PAY_BASIS_INCLUDES_RETIRED_ACCOUNTS there). Retiring a row therefore erased
 * its published work from the open cycle. Fixed 2026-08-20: the campaign link
 * stays, and the pay paths no longer filter `disconnectedAt` either, so the
 * two properties this module has to hold both hold —
 *   1. a retired row's already-published posts still count toward the cycle;
 *   2. a retired row is not a selectable live account anywhere, because every
 *      live-account read (including the campaign-slot 409 in
 *      app/api/accounts/[id]/route.ts PATCH) filters `disconnectedAt: null`.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isRetiredProvider } from "@/lib/providers/types";
import { sameRailWhere } from "@/lib/connected-account/rails";
import {
  CAMPAIGN_CONNECT_MODE_SELECT,
  isAdminControlledConnect,
} from "@/lib/connected-account/admin-connect-policy";

/** Prisma client or an open interactive transaction — either works here. */
type Db = Prisma.TransactionClient | typeof prisma;

/** The surviving (just-connected) row, as much of it as the match needs. */
export type SurvivingAccount = {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  platformUserId: string;
  campaignId: string | null;
};

export type RetireSupersededResult = {
  /** Rows stamped `disconnectedAt`. */
  retiredAccountIds: string[];
  /** Pending targets moved onto the surviving account. */
  repointedTargetIds: string[];
  /**
   * Pending targets left on the retired row because the SAME scheduled post
   * already has a target on the survivor (`@@unique([scheduledPostId,
   * connectedAccountId])`). The post still publishes — through the survivor's
   * own target — and the publish path cancels the leftover rather than
   * failing it (worker/index.ts, lib/posting/batch-publish.ts both skip an
   * account with `disconnectedAt` set and mark the target CANCELLED).
   */
  duplicateTargetIds: string[];
  /** Campaign link inherited from a retired row, when the survivor had none. */
  adoptedCampaignId: string | null;
};

const EMPTY: RetireSupersededResult = {
  retiredAccountIds: [],
  repointedTargetIds: [],
  duplicateTargetIds: [],
  adoptedCampaignId: null,
};

/**
 * Normalize an @handle for cross-provider comparison: trim, strip leading
 * `@`s, lowercase. Every platform we support treats handles case-insensitively.
 */
export function normalizeHandle(username: string | null | undefined): string {
  return (username ?? "").trim().replace(/^@+/, "").toLowerCase();
}

/**
 * The live rows this reconnect supersedes. See the module doc for the rule and
 * its known blind spots. Returns `[]` — never a guess — when the survivor has
 * no usable handle.
 */
export async function findSupersededAccounts(
  survivor: SurvivingAccount,
  db: Db = prisma,
): Promise<
  Array<{ id: string; username: string; provider: string; campaignId: string | null }>
> {
  // YouTube titles are not handles or identities. Both PFM and Google use
  // the canonical UC channel id in our unique key, so a same-channel connect
  // updates that row in place. A second row is never evidence of a provider
  // move, even with the same title. Return before reads or writes so stale
  // cleanup selections cannot disconnect a concurrent direct reconnect.
  if (survivor.platform.toUpperCase() === "YOUTUBE") return [];

  // A row on a RETIRED provider can never be the survivor. This rule keeps
  // the survivor and retires everything that matches it, so accepting a dead
  // row here would soft-retire the creator's WORKING account — the exact
  // inversion. Production 2026-08-24, INSTAGRAM @quadtradewayz: the OUTSTAND
  // row (created 08-21) is newer than the POST_FOR_ME row (created 07-23) that
  // holds 62 published posts and the campaign link, so every "newest wins"
  // caller would have picked the dead one. Under-matching is the safe
  // direction; a leftover duplicate card is cosmetic, retiring a live earning
  // account is not.
  if (isRetiredProvider(survivor.provider)) return [];
  // A provider MOVE only ever happens on the API rail. A boosted deal's
  // admin-set PARTNER account (token-less, Swello-mapped) shares the creator's
  // @handle by design — the deal holds one account per platform PER RAIL
  // (lib/connected-account/rails.ts) — so it is never superseded and never
  // supersedes. Production 2026-10-06T01:41:52Z, Folk: a passive
  // sync-from-pfm retired PARTNER Instagram @lockinwithragz this way and moved
  // its scheduled boosted target onto the Post-for-Me account.
  if (survivor.provider === "PARTNER") return [];

  const handle = normalizeHandle(survivor.username);
  // No handle, or a handle that is really the provider's own id (the
  // callback's `username || platformUserId` fallback) — no honest match
  // is possible, so make none.
  if (!handle) return [];
  if (handle === normalizeHandle(survivor.platformUserId)) return [];

  const siblings = await db.connectedAccount.findMany({
    where: {
      userId: survivor.userId,
      platform: survivor.platform as never,
      disconnectedAt: null,
      id: { not: survivor.id },
      // THE SAFETY RAIL — never merge two rows from the same provider.
      provider: { not: survivor.provider },
      // API rail only — see the PARTNER clause above.
      ...sameRailWhere(true),
    },
    select: { id: true, username: true, provider: true, campaignId: true },
  });

  return siblings.filter((a) => normalizeHandle(a.username) === handle);
}

/**
 * Retire every live row from another provider that this reconnect superseded,
 * and move its still-publishable work onto the surviving row.
 *
 * Order inside the transaction matters: targets are re-pointed BEFORE the old
 * row is stamped, so a publish worker reading mid-flight either sees the old
 * (live) row with its targets or the new one with them — never a retired
 * account still holding scheduled work.
 *
 * WHAT IS MOVED, and what is deliberately not:
 *   MOVED  — targets that are `SCHEDULED`, never published (`publishedAt` and
 *            `platformPostId` both null) and whose parent `ScheduledPost` is
 *            itself still `SCHEDULED`. Nothing about these exists on the
 *            platform yet, so re-pointing them changes only where they WILL
 *            publish.
 *   LEFT   — everything else, without exception: PUBLISHED, PUBLISHING,
 *            FAILED, CANCELLED, PENDING_APPROVAL, and any target under a post
 *            that is no longer SCHEDULED. A published target is history; its
 *            `PlatformPost`, its views and its earnings attribution all hang
 *            off the account that actually published it, and re-pointing it
 *            would silently re-attribute someone's earnings.
 *
 * Best-effort by contract: callers `.catch()` this so a failure here can never
 * fail the OAuth connect itself. The creator ends up with the duplicate they
 * had before, not a broken reconnect.
 */
export async function retireSupersededAccounts(
  survivor: SurvivingAccount,
  db: Db = prisma,
): Promise<RetireSupersededResult> {
  const superseded = await findSupersededAccounts(survivor, db);
  if (superseded.length === 0) return EMPTY;

  const staleIds = superseded.map((a) => a.id);

  const movable = await db.postTarget.findMany({
    where: {
      connectedAccountId: { in: staleIds },
      status: "SCHEDULED",
      publishedAt: null,
      platformPostId: null,
      scheduledPost: { status: "SCHEDULED" },
    },
    select: { id: true, scheduledPostId: true },
  });

  // `@@unique([scheduledPostId, connectedAccountId])` — a post that already
  // targets the survivor cannot take a second target for it.
  const alreadyOnSurvivor = movable.length
    ? await db.postTarget.findMany({
        where: {
          connectedAccountId: survivor.id,
          scheduledPostId: { in: movable.map((t) => t.scheduledPostId) },
        },
        select: { scheduledPostId: true },
      })
    : [];
  const taken = new Set(alreadyOnSurvivor.map((t) => t.scheduledPostId));

  const repointedTargetIds = movable
    .filter((t) => !taken.has(t.scheduledPostId))
    .map((t) => t.id);
  const duplicateTargetIds = movable
    .filter((t) => taken.has(t.scheduledPostId))
    .map((t) => t.id);

  if (repointedTargetIds.length) {
    await db.postTarget.updateMany({
      where: { id: { in: repointedTargetIds } },
      data: { connectedAccountId: survivor.id },
    });
  }

  // Carry the campaign link across, but only when the survivor has none —
  // a campaign the creator picked during THIS connect always wins.
  //
  // THE BOOSTED QUESTION (owner: the boosted rail is per-campaign, with
  // ADMIN-SET handles and no crossover). This is a creator-reachable write —
  // it runs off an OAuth reconnect — so it may not bind an account onto an
  // ADMIN-CONTROLLED (boosted) campaign just because a superseded row happened
  // to hold that link. Adoption is skipped in that case; the retired row keeps
  // its own link (it is never cleared, see below), so no history is lost and
  // the admin rail stays admin-set. Fails OPEN to "adopt" on a read error,
  // matching campaignConnectMode's own fail-closed-to-CREATOR_CONNECTED rule —
  // the new power is the admin's, and a bad read must not strand a creator.
  const candidateCampaignId =
    survivor.campaignId ?? superseded.find((a) => a.campaignId)?.campaignId ?? null;
  let adoptedCampaignId = candidateCampaignId;
  if (!survivor.campaignId && candidateCampaignId) {
    let adminControlled = false;
    try {
      const campaign = await db.campaign.findUnique({
        where: { id: candidateCampaignId },
        select: CAMPAIGN_CONNECT_MODE_SELECT,
      });
      adminControlled = isAdminControlledConnect(campaign);
    } catch {
      adminControlled = false;
    }
    if (adminControlled) {
      adoptedCampaignId = null;
    } else {
      await db.connectedAccount.update({
        where: { id: survivor.id },
        data: { campaignId: candidateCampaignId },
      });
    }
  }

  // Soft retirement — `disconnectedAt` ONLY.
  //
  // `campaignId` is deliberately LEFT IN PLACE. It was cleared until
  // 2026-08-20 and that cost creators money: both pay paths scope the earnings
  // basis with `connectedAccount.campaign.brandId`, so nulling the link made
  // every video this row ever published invisible to the cycle. A creator who
  // followed the reconnect banner mid-cycle could be paid $0 for real,
  // published, viewed work. The retired row's history IS that campaign's work
  // and the link is what says so.
  //
  // The reason originally given for clearing it — the "one campaign holds one
  // account per platform" 409 in app/api/accounts/[id]/route.ts PATCH — does
  // not apply: that guard already scopes its conflict query to
  // `disconnectedAt: null`, so a retired row has never occupied a slot. Every
  // other live-account read filters the same way. `disconnectedAt` is the one
  // switch that hides the row; `campaignId` is what keeps its history attached.
  await db.connectedAccount.updateMany({
    where: { id: { in: staleIds } },
    data: { disconnectedAt: new Date() },
  });

  return {
    retiredAccountIds: staleIds,
    repointedTargetIds,
    duplicateTargetIds,
    adoptedCampaignId: survivor.campaignId ? null : adoptedCampaignId,
  };
}

/**
 * Connected-account → popular-creators corpus reconciler.
 *
 * Owner ruling (2026-07-23): "Does the popular creators include all the
 * accounts connected from creators on the platform? It should." Every
 * social account a platform creator connects (IG/TikTok/YouTube — see
 * RECONCILABLE_PLATFORMS) now upserts a PublicCreator row, keyed by the
 * SAME (platform, username) identity the admin-curated corpus already uses
 * (PublicCreator.@@unique([platform, username])) and lower-cased exactly
 * like publicCreatorDedupKeyFor (lib/brand-inspiration.ts) so an auto row
 * and an admin-curated row for the same handle always collide onto ONE row
 * rather than silently duplicating.
 *
 * Two call sites, one function:
 *   - Scoped (`connectedAccountId` passed) — the "immediate hook" fired
 *     right after a creator finishes connecting an account (OAuth
 *     callbacks). Upserts ONLY that one account; no churn scan (too
 *     expensive to run per request).
 *   - Full tick (no id) — the periodic reconciler run (worker, reusing the
 *     popular-creator-daily-sync cadence/pattern). Upserts every currently
 *     active ConnectedAccount AND runs the churn pass, so this single
 *     idempotent function is ALSO the one-time backfill for every
 *     pre-existing ConnectedAccount — see the module's first production
 *     tick, no separate script needed.
 *
 * What this does NOT do: decide `isPopular` for an auto row. A freshly
 * reconciled PLATFORM row always starts `isPopular: false` (0 videos, can't
 * qualify yet) — the auto view-threshold PROMOTION happens later, driven by
 * the video scrape itself (lib/popular-creator-sync.ts::syncCreator, via
 * POPULAR_VIEW_THRESHOLD in popular-view-threshold.ts). This module's job
 * ends at "the row exists, is niched if possible, and is in the scrape
 * target set" (POPULAR_OR_LINKED_SELECTION_WHERE also matches
 * `source: PLATFORM, autoActive: true` — see lib/popular-creator-sync.ts).
 *
 * Admin precedence: a (platform, username) that's already ADMIN-curated is
 * NEVER touched by this reconciler, in either direction — no field on that
 * row is written, full stop. An admin who explicitly removes an auto row
 * (excludedByAdmin) is likewise never overridden — see upsertOne.
 */
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";
import { resolveCampaignNicheId } from "@/lib/campaign/niche-stamp";

/**
 * Platforms this reconciler will ever create a PublicCreator row for.
 * FACEBOOK is excluded on purpose — the scrape/inspiration pipeline never
 * creates FACEBOOK PublicCreator rows (see the `platform` cast comment in
 * lib/inspiration/popular-creators.ts::listPopularCreators); a Facebook
 * ConnectedAccount has no popular-creators analog to join.
 */
const RECONCILABLE_PLATFORMS: readonly Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
];

export interface ReconcileConnectedAccountsResult {
  /** Active, reconcilable ConnectedAccount rows examined this run. */
  scannedAccounts: number;
  /** Brand-new PublicCreator rows created (net new scrape-volume delta). */
  created: number;
  /** Existing PLATFORM rows whose provenance/niche was refreshed. */
  updated: number;
  /** (platform, username) already ADMIN-curated — left completely untouched. */
  skippedAdminOwned: number;
  /**
   * PLATFORM rows marked `autoActive: false` (and forced `isPopular: false`)
   * this run because their backing account is no longer live — covers BOTH
   * an explicit disconnect (disconnectedAt set) and a deleted creator (their
   * ConnectedAccount rows cascade-delete) via the same set-difference check.
   * Only computed on a full (unscoped) tick.
   */
  churned: number;
  /** Rows touched this run (created or updated) that still have no niche. */
  nicheless: number;
}

interface ActiveAccountRow {
  id: string;
  userId: string;
  platform: Platform;
  username: string;
  campaignId: string | null;
  createdAt: Date;
}

const EMPTY_RESULT: ReconcileConnectedAccountsResult = {
  scannedAccounts: 0,
  created: 0,
  updated: 0,
  skippedAdminOwned: 0,
  churned: 0,
  nicheless: 0,
};

/** Same dedup identity as PublicCreator's own unique key, case-folded. */
function dedupKey(platform: Platform, username: string): string {
  return `${platform}:${username.toLowerCase()}`;
}

/**
 * Resolve the niche to stamp on a freshly-reconciled row for `account`.
 *
 * Documented choice ("a creator in multiple campaigns/niches → pick primary
 * campaign's niche or first-with-niche"): the account's OWN campaign wins
 * when it resolves to a niche (most specific link for THIS handle). Only
 * when the account has no campaign (or its campaign has no niche) do we
 * fall back to the same creator's OTHER active connected accounts, oldest-
 * connected first, taking the first whose campaign resolves to a niche —
 * i.e. the creator's longest-standing campaign relationship stands in as
 * "primary". Returns null (nicheless) when nothing resolves; the popular-
 * creators UI already tolerates that (an unfiltered "All" niche view
 * includes nicheless rows — see components/inspiration/PopularCreatorsSection.tsx).
 */
async function resolveNicheForAccount(
  account: ActiveAccountRow,
  siblingsByUser: ReadonlyMap<string, readonly ActiveAccountRow[]>,
  nicheCache: Map<string, string | null>,
): Promise<string | null> {
  const resolve = async (campaignId: string | null): Promise<string | null> => {
    if (!campaignId) return null;
    const cached = nicheCache.get(campaignId);
    if (cached !== undefined) return cached;
    const niche = await resolveCampaignNicheId(campaignId);
    nicheCache.set(campaignId, niche);
    return niche;
  };

  const own = await resolve(account.campaignId);
  if (own) return own;

  const siblings = (siblingsByUser.get(account.userId) ?? [])
    .filter((a) => a.id !== account.id && a.campaignId)
    .slice()
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const sib of siblings) {
    const niche = await resolve(sib.campaignId);
    if (niche) return niche;
  }
  return null;
}

/**
 * Upsert the PublicCreator row backing `account`. Never touches an
 * ADMIN-sourced row on a (platform, username) collision — admin curation
 * always wins outright. Never writes `isPopular` on an existing row (that's
 * exclusively derived at video-sync time — see the module doc comment);
 * only a brand-new row gets an explicit `isPopular: false` (0 videos, can't
 * qualify yet).
 */
async function upsertOne(
  account: ActiveAccountRow,
  nicheId: string | null,
): Promise<{
  status: "created" | "updated" | "skippedAdminOwned";
  nicheless: boolean;
}> {
  const username = account.username.toLowerCase();
  const existing = await prisma.publicCreator.findUnique({
    where: {
      platform_username: { platform: account.platform, username },
    },
    select: { id: true, source: true, popularNicheId: true },
  });

  if (!existing) {
    await prisma.publicCreator.create({
      data: {
        platform: account.platform,
        username,
        source: "PLATFORM",
        sourcedFromConnectedAccountId: account.id,
        autoActive: true,
        excludedByAdmin: false,
        isPopular: false,
        popularNicheId: nicheId,
      },
    });
    return { status: "created", nicheless: nicheId === null };
  }

  if (existing.source === "ADMIN") {
    return { status: "skippedAdminOwned", nicheless: false };
  }

  // Fill-if-null — never overwrite a niche the row already has (whether set
  // by a previous reconcile tick or, defensively, by an admin edit).
  const fillNiche =
    existing.popularNicheId === null && nicheId ? nicheId : undefined;
  await prisma.publicCreator.update({
    where: { id: existing.id },
    data: {
      sourcedFromConnectedAccountId: account.id,
      autoActive: true,
      ...(fillNiche ? { popularNicheId: fillNiche } : {}),
    },
  });
  const finalNiche = existing.popularNicheId ?? fillNiche ?? null;
  return { status: "updated", nicheless: finalNiche === null };
}

/**
 * Reconcile ConnectedAccount rows into the popular-creators corpus.
 *
 * `options.connectedAccountId` set → scoped "immediate hook" mode (single
 * account, no churn scan). Omitted → full periodic tick (every active
 * account + churn pass) — this is what the worker calls, and what performs
 * the one-time backfill on its very first run (idempotent: re-running over
 * the same set is a pure no-op after the first tick).
 */
export async function reconcileConnectedAccountsIntoPopularCreators(
  options: { connectedAccountId?: string } = {},
): Promise<ReconcileConnectedAccountsResult> {
  if (options.connectedAccountId) {
    const account = await prisma.connectedAccount.findUnique({
      where: { id: options.connectedAccountId },
      select: {
        id: true,
        userId: true,
        platform: true,
        username: true,
        campaignId: true,
        createdAt: true,
        disconnectedAt: true,
      },
    });
    if (
      !account ||
      account.disconnectedAt ||
      !RECONCILABLE_PLATFORMS.includes(account.platform)
    ) {
      return { ...EMPTY_RESULT };
    }

    const siblings = await prisma.connectedAccount.findMany({
      where: {
        userId: account.userId,
        disconnectedAt: null,
        id: { not: account.id },
        campaignId: { not: null },
      },
      select: {
        id: true,
        userId: true,
        platform: true,
        username: true,
        campaignId: true,
        createdAt: true,
      },
    });
    const siblingsByUser = new Map<string, ActiveAccountRow[]>([
      [account.userId, siblings],
    ]);
    const nicheCache = new Map<string, string | null>();
    const nicheId = await resolveNicheForAccount(
      account,
      siblingsByUser,
      nicheCache,
    );
    const outcome = await upsertOne(account, nicheId);

    return {
      scannedAccounts: 1,
      created: outcome.status === "created" ? 1 : 0,
      updated: outcome.status === "updated" ? 1 : 0,
      skippedAdminOwned: outcome.status === "skippedAdminOwned" ? 1 : 0,
      churned: 0,
      nicheless: outcome.nicheless ? 1 : 0,
    };
  }

  // ─── Full tick ──────────────────────────────────────────────────────────
  const activeAccounts = await prisma.connectedAccount.findMany({
    where: {
      disconnectedAt: null,
      platform: { in: [...RECONCILABLE_PLATFORMS] },
    },
    select: {
      id: true,
      userId: true,
      platform: true,
      username: true,
      campaignId: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const siblingsByUser = new Map<string, ActiveAccountRow[]>();
  for (const a of activeAccounts) {
    const list = siblingsByUser.get(a.userId);
    if (list) list.push(a);
    else siblingsByUser.set(a.userId, [a]);
  }

  // Dedup by (platform, username) — the earliest-connected active account
  // for a shared handle is the canonical backing account (rare: two
  // different RippleUGC users both connecting the same public handle).
  const canonical = new Map<string, ActiveAccountRow>();
  for (const a of activeAccounts) {
    const key = dedupKey(a.platform, a.username);
    if (!canonical.has(key)) canonical.set(key, a);
  }

  const result: ReconcileConnectedAccountsResult = {
    ...EMPTY_RESULT,
    scannedAccounts: activeAccounts.length,
  };

  const nicheCache = new Map<string, string | null>();
  for (const account of canonical.values()) {
    const nicheId = await resolveNicheForAccount(
      account,
      siblingsByUser,
      nicheCache,
    );
    const outcome = await upsertOne(account, nicheId);
    if (outcome.status === "created") result.created++;
    else if (outcome.status === "updated") result.updated++;
    else result.skippedAdminOwned++;
    if (outcome.nicheless) result.nicheless++;
  }

  // Churn pass — see ReconcileConnectedAccountsResult.churned doc comment.
  const autoActiveRows = await prisma.publicCreator.findMany({
    where: { source: "PLATFORM", autoActive: true },
    select: { id: true, platform: true, username: true },
  });
  const activeKeys = new Set(canonical.keys());
  const toChurn = autoActiveRows.filter(
    (r) => !activeKeys.has(dedupKey(r.platform, r.username)),
  );
  if (toChurn.length > 0) {
    await prisma.publicCreator.updateMany({
      where: { id: { in: toChurn.map((r) => r.id) } },
      data: { autoActive: false, isPopular: false },
    });
    result.churned = toChurn.length;
  }

  return result;
}

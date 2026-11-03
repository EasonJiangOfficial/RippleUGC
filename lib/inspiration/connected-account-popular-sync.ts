/**
 * Connected-account → popular-creators corpus reconciler.
 *
 * Owner ruling (2026-07-23): "Does the popular creators include all the
 * accounts connected from creators on the platform? It should." Every
 * social account a platform creator connects (IG/TikTok/YouTube — see
 * RECONCILABLE_PLATFORMS) now upserts a PublicCreator row, keyed by the
 * SAME (platform, username) identity the admin-curated corpus already uses
 * (PublicCreator.@@unique([platform, username])) and CANONICALIZED exactly
 * like every other producer (lib/inspiration/creator-identity.ts) so an auto
 * row and an admin-curated row for the same handle always collide onto ONE
 * row rather than silently duplicating.
 *
 * ─── 2026-07-26: this module WAS the duplicate producer ────────────────────
 *
 * The original `upsertOne` looked its row up with
 * `findUnique({ platform_username: { platform, username: raw.toLowerCase() } })`
 * — an EXACT-CASE lookup against a CASE-SENSITIVE Postgres unique index. Its
 * two sibling identity resolvers (`lib/refresh/targets.ts::resolvePublicCreator
 * Identity` and `lib/brand-inspiration.ts::resolvePublicCreators`) both do a
 * case-INSENSITIVE `findFirst` for precisely this reason; this one did not, so
 * it could not see the pre-existing Title-Case row a legacy producer had left
 * behind and minted a parallel lowercase row beside it. Its first full
 * production backfill tick forked **74 duplicate creators in a 22-second
 * window** (2026-07-25T00:00:00.935Z → 00:00:15.170Z).
 *
 * Three changes close it, all of them here:
 *
 *   1. LOOKUP folds on `lower(btrim(username))` — the same expression the
 *      database's case-insensitive unique index folds on, so a lookup can
 *      never disagree with the constraint (a weaker fold would just turn
 *      silent duplication into a P2002 at write time). Raw SQL because Prisma
 *      cannot express `btrim` in a `where`, and `mode: "insensitive"` alone
 *      would still miss the trailing-space collisions that actually exist in
 *      production (`"Lokiemployed "`, `"Jiro "`).
 *   2. WRITES are canonical (`lower(btrim(strip-@))`), never `toLowerCase()`
 *      of an untrimmed string.
 *   3. NON-HANDLES ARE SKIPPED rather than fabricated. `ConnectedAccount
 *      .username` is not a handle — it holds the YouTube channel TITLE and
 *      the Post-for-Me TikTok `display_name` (or a bare `spc_…` provider id).
 *      Writing those as usernames is what created 62 `spc_*` "handles" and
 *      dozens of channel-title "handles" that can never be scraped and can
 *      never render a working profile link. The human-readable string is now
 *      preserved in `displayName` instead of being laundered into `username`.
 *      See lib/inspiration/creator-identity.ts for the full rationale.
 *
 * The CHURN pass deliberately did NOT get the shape guard: it keys on every
 * active account's canonical fold regardless of whether that account would be
 * creatable today, so tightening the create path can never mass-deactivate
 * rows a previous, looser tick had legitimately created.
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
import { Prisma, type Platform } from "@prisma/client";
import { resolveCampaignNicheId } from "@/lib/campaign/niche-stamp";
import {
  creatorIdentityKey,
  resolveCreatorIdentityFromConnectedAccount,
  type ResolvedCreatorIdentity,
} from "@/lib/inspiration/creator-identity";
import {
  PUBLIC_HANDLE_PROVIDER,
  sameRailWhere,
} from "@/lib/connected-account/rails";

/**
 * Only accounts Ripple holds a login for (the API rail) ever create or update
 * a pool row. A token-less row — a tracking-only handle a coach typed, a
 * partner handle, a deauthorised Instagram — was never proven by an OAuth
 * step, so it must not join the pool or the paid daily scrape.
 */
const API_RAIL = sameRailWhere(true);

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
  /**
   * Active accounts whose `username` is not a usable public handle (a YouTube
   * channel title, a TikTok display name, a `spc_…`/`sa_…` Post-for-Me
   * placeholder id) and so minted NO creator row this run. Reported rather
   * than silently dropped: a persistently high number here is the signal that
   * a provider's real handle needs capturing at the OAuth callback (YouTube's
   * `snippet.customUrl` is fetched today and discarded — see
   * app/api/oauth/youtube/callback/route.ts).
   */
  skippedUnresolvableHandle: number;
}

interface ActiveAccountRow {
  id: string;
  userId: string;
  platform: Platform;
  username: string;
  displayName: string | null;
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
  skippedUnresolvableHandle: 0,
};

/** Columns every ActiveAccountRow needs — shared by both query shapes. */
const ACTIVE_ACCOUNT_SELECT = {
  id: true,
  userId: true,
  platform: true,
  username: true,
  displayName: true,
  campaignId: true,
  createdAt: true,
} as const;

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

/** The subset of a PublicCreator row the reconciler reads before writing. */
interface ExistingCreatorRow {
  id: string;
  source: string;
  popularNicheId: string | null;
  displayName: string | null;
}

/**
 * Find the creator row that already represents `username` on `platform`,
 * folding on `lower(btrim(username))`.
 *
 * THIS IS THE FIX for the 74-duplicate fork. The fold is expression-identical
 * to the database's `PublicCreator_platform_username_ci_key` index, so this
 * lookup and that constraint can never disagree — anything this returns null
 * for is genuinely insertable, and anything insertable is genuinely absent.
 *
 * Raw SQL, deliberately: Prisma's `where` cannot express `btrim`, and
 * `{ equals, mode: "insensitive" }` — what the two sibling resolvers use —
 * folds case but NOT whitespace, which would still miss the trailing-space
 * rows that actually exist in production (`"Lokiemployed "`, `"Jiro "`,
 * `"Autonomotion Joshua "`). Parameterized via `Prisma.sql`, matching the
 * repo's existing raw-SQL idiom (lib/creator-lifecycle-lock.ts).
 *
 * `ORDER BY "createdAt" ASC LIMIT 1` mirrors `resolvePublicCreatorIdentity`'s
 * #SEC-7 rule: while legacy case-duplicates still exist, always adopt the
 * OLDEST row so repeated calls can never bounce between two rows.
 */
async function findCreatorByCanonicalUsername(
  platform: Platform,
  username: string,
): Promise<ExistingCreatorRow | null> {
  const rows = await prisma.$queryRaw<ExistingCreatorRow[]>(
    Prisma.sql`
      SELECT id, source::text AS source, "popularNicheId", "displayName"
        FROM "PublicCreator"
       WHERE platform = CAST(${platform} AS "Platform")
         AND lower(btrim(username)) = ${username}
       ORDER BY "createdAt" ASC
       LIMIT 1`,
  );
  return rows[0] ?? null;
}

/**
 * Upsert the PublicCreator row backing `account`. Never touches an
 * ADMIN-sourced row on a (platform, username) collision — admin curation
 * always wins outright. Never writes `isPopular` on an existing row (that's
 * exclusively derived at video-sync time — see the module doc comment);
 * only a brand-new row gets an explicit `isPopular: false` (0 videos, can't
 * qualify yet).
 *
 * Returns `skippedUnresolvableHandle` when the account carries no usable
 * public handle — see resolveCreatorIdentityFromConnectedAccount. We would
 * rather have no creator row than one keyed by a display name.
 */
async function upsertOne(
  account: ActiveAccountRow,
  nicheId: string | null,
): Promise<{
  status:
    | "created"
    | "updated"
    | "skippedAdminOwned"
    | "skippedUnresolvableHandle";
  nicheless: boolean;
}> {
  const identity: ResolvedCreatorIdentity | null =
    resolveCreatorIdentityFromConnectedAccount(account);
  if (!identity) {
    return { status: "skippedUnresolvableHandle", nicheless: false };
  }
  const { username, displayName } = identity;

  const existing = await findCreatorByCanonicalUsername(
    account.platform,
    username,
  );

  if (!existing) {
    await prisma.publicCreator.create({
      data: {
        platform: account.platform,
        username,
        // The human-readable name the raw ConnectedAccount.username was
        // carrying — recorded here instead of being written into `username`,
        // which is what made display names look like handles in the first
        // place. Null when the account gave us nothing beyond the handle;
        // lib/scrape/public-creator-profile-sync.ts fills those from the
        // provider's profile endpoint on the next scrape.
        ...(displayName ? { displayName } : {}),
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
  // Same fill-if-null contract for displayName: a name already on the row
  // (admin-entered, or fetched from the provider's own profile endpoint,
  // which is a better source than a ConnectedAccount username) always wins.
  const fillDisplayName =
    existing.displayName === null && displayName ? displayName : undefined;
  await prisma.publicCreator.update({
    where: { id: existing.id },
    data: {
      sourcedFromConnectedAccountId: account.id,
      autoActive: true,
      ...(fillNiche ? { popularNicheId: fillNiche } : {}),
      ...(fillDisplayName ? { displayName: fillDisplayName } : {}),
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
    const account = await prisma.connectedAccount.findFirst({
      where: { id: options.connectedAccountId, ...API_RAIL },
      select: { ...ACTIVE_ACCOUNT_SELECT, disconnectedAt: true },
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
      select: ACTIVE_ACCOUNT_SELECT,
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
      skippedUnresolvableHandle:
        outcome.status === "skippedUnresolvableHandle" ? 1 : 0,
    };
  }

  // ─── Full tick ──────────────────────────────────────────────────────────
  const activeAccounts = await prisma.connectedAccount.findMany({
    where: {
      disconnectedAt: null,
      platform: { in: [...RECONCILABLE_PLATFORMS] },
      ...API_RAIL,
    },
    select: ACTIVE_ACCOUNT_SELECT,
    orderBy: { createdAt: "asc" },
  });

  const siblingsByUser = new Map<string, ActiveAccountRow[]>();
  for (const a of activeAccounts) {
    const list = siblingsByUser.get(a.userId);
    if (list) list.push(a);
    else siblingsByUser.set(a.userId, [a]);
  }

  // Dedup by (platform, canonical username) — the earliest-connected active
  // account for a shared handle is the canonical backing account (rare: two
  // different RippleUGC users both connecting the same public handle).
  const canonical = new Map<string, ActiveAccountRow>();
  for (const a of activeAccounts) {
    const key = creatorIdentityKey(a.platform, a.username);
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
    else if (outcome.status === "skippedUnresolvableHandle")
      result.skippedUnresolvableHandle++;
    else result.skippedAdminOwned++;
    if (outcome.nicheless) result.nicheless++;
  }

  // Churn pass — see ReconcileConnectedAccountsResult.churned doc comment.
  //
  // The active-key set is built from EVERY active account's canonical fold,
  // including accounts whose username is not a usable handle and which
  // therefore minted no row above. That asymmetry is deliberate: churn asks
  // "is the backing account still live?", never "would we create this row
  // today?". Folding the create path's new shape guard into churn would
  // instead read as "every `spc_*` and channel-title row a previous, looser
  // tick created is now unbacked" and deactivate all of them (and force
  // `isPopular: false`) on the very first tick after deploy — a silent mass
  // demotion that has nothing to do with anyone disconnecting anything.
  //
  // The same asymmetry applies to the rail. Token-less rows never CREATE a
  // row above, but a live legacy one (a partner handle) still keeps an
  // existing row active — excluding it here would demote every row such a
  // handle backs on the first tick after deploy. Tracking-only rows
  // (PUBLIC_HANDLE) are left out of BOTH halves: they never touch the pool.
  const [autoActiveRows, liveTokenless] = await Promise.all([
    prisma.publicCreator.findMany({
      where: { source: "PLATFORM", autoActive: true },
      select: { id: true, platform: true, username: true },
    }),
    prisma.connectedAccount.findMany({
      where: {
        disconnectedAt: null,
        platform: { in: [...RECONCILABLE_PLATFORMS] },
        provider: { not: PUBLIC_HANDLE_PROVIDER },
        ...sameRailWhere(false),
      },
      select: { platform: true, username: true },
    }),
  ]);
  const activeKeys = new Set(canonical.keys());
  for (const a of liveTokenless) {
    activeKeys.add(creatorIdentityKey(a.platform, a.username));
  }
  const toChurn = autoActiveRows.filter(
    (r) => !activeKeys.has(creatorIdentityKey(r.platform, r.username)),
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

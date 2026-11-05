import { upsertPfmAccount } from "@/lib/providers/pfm-account-write";
/**
 * Shared Post for Me account reconciliation.
 *
 * Pulls EVERY PFM social account for a user (by external_id = userId) and
 * upserts a ConnectedAccount row for each, keyed by the platform's user_id.
 *
 * This is the single source of truth for PFM account binding. Both the
 * sync-from-pfm route and the OAuth callback call it — previously the
 * callback used `findRecentSocialAccount`, which picked "the newest"
 * account by sorting `spc_*` ids lexicographically. That assumption is
 * false (PFM ids are random), so connecting a 2nd account could bind the
 * WRONG one — hijacking an existing account's campaign + username. Pulling
 * ALL accounts and upserting by user_id removes the guess entirely.
 *
 * Guarantees:
 *  - Keyed by `userId_platform_platformUserId` — each PFM account maps to
 *    exactly one row; re-running is idempotent.
 *  - Adopt-only campaignId: a campaign is attached only to a NEW row or an
 *    ORPHANED existing row (campaignId == null) — never moves an account
 *    already on a campaign.
 *  - One-per-platform-per-campaign PER RAIL: if the target campaign already has
 *    an active API-RAIL account on that platform, the new account stays
 *    orphaned. A boosted deal's admin-set PARTNER handle holds a separate slot
 *    and never blocks the creator's own account (owner 2026-08-29).
 *  - TikTok `username` is updated only from handle-shaped PFM data; PFM's
 *    display_name is stored separately and manual @handle overrides survive
 *    when PFM does not provide a real handle.
 */
import { after } from "next/server";
import axios, { isAxiosError } from "axios";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { matchQueue, matchJobId } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { claimFirstFeedDrain, releaseFirstFeedDrain } from "@/lib/sync/first-feed-drain";
import { postForMeProvider } from "@/lib/providers/post-for-me";
import { assignedProvider } from "@/lib/providers/platform-support";
import { pfmMayOverwriteRow } from "@/lib/providers/youtube-rollout";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { withSyncHealth } from "@/lib/sync/sync-health";
import { retireSupersededAccounts } from "@/lib/accounts/retire-superseded";
import { retireMatchingPublicHandleAfterConnect } from "@/lib/connected-account/public-handle-upgrade";
import {
  isPfm429,
  isRetryablePfmError,
  parseRetryAfterMs,
} from "@/lib/providers/pfm-backoff";
import type { ConnectedAccount, Platform, PostStatus, Prisma } from "@prisma/client";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import { isProviderPlaceholderUsername } from "@/lib/platform-display";

interface PfmSocialAccount {
  id: string;
  platform: string;
  username?: string | null;
  user_id?: string | null;
  profile_photo_url?: string | null;
  external_id?: string | null;
  status?: "connected" | "disconnected";
  access_token_expires_at?: string | null;
  metadata?: unknown;
}

// BOTH TikTok connection slugs map onto the SAME Platform enum value — one
// platform, two connection methods (lib/providers/pfm-tiktok-business.ts).
// Without the `tiktok_business` row here a freshly-connected Business account
// would be silently skipped as "unsupported platform" and never bind.
const PLATFORM_SLUG_TO_ENUM: Record<string, Platform> = {
  instagram: "INSTAGRAM",
  tiktok: "TIKTOK",
  tiktok_business: "TIKTOK",
  youtube: "YOUTUBE",
  facebook: "FACEBOOK",
};


export interface PfmAccountProfile {
  id: string;
  username?: string | null;
  metadata?: unknown;
}

const TIKTOK_HANDLE_RE = /^[A-Za-z0-9._]{2,24}$/;
const TIKTOK_HANDLE_KEYS = new Set([
  "handle",
  "username",
  "uniqueid",
  "unique_id",
  "displayid",
  "display_id",
]);

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function normalizeTikTokHandleCandidate(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  const handle = raw.replace(/^@+/, "").trim();
  return TIKTOK_HANDLE_RE.test(handle) ? handle : null;
}

function findTikTokHandleInMetadata(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (TIKTOK_HANDLE_KEYS.has(normalizedKey)) {
      const handle = normalizeTikTokHandleCandidate(nested);
      if (handle) return handle;
    }
    const handle = findTikTokHandleInMetadata(nested, depth + 1);
    if (handle) return handle;
  }
  return null;
}

function extractTikTokHandle(sa: PfmAccountProfile): string | null {
  const metadataHandle = findTikTokHandleInMetadata(sa.metadata);
  if (metadataHandle) return metadataHandle;

  const username = nonEmptyString(sa.username);
  return username?.startsWith("@")
    ? normalizeTikTokHandleCandidate(username)
    : null;
}

function fallbackUsername(sa: PfmAccountProfile): string {
  return sa.id.slice(0, 16);
}

/** Resolve the @handle to store for a PFM account row. */
export function resolvePfmStoredUsername(
  sa: PfmAccountProfile,
  platform: Platform,
  existingUsername?: string | null,
): string {
  if (platform !== "TIKTOK") {
    return nonEmptyString(sa.username) ?? fallbackUsername(sa);
  }

  const handle = extractTikTokHandle(sa);
  if (handle) return handle;

  const existingHandle = normalizeTikTokHandleCandidate(existingUsername);
  return existingHandle ?? fallbackUsername(sa);
}

/** TikTok display name from PFM (distinct from the @handle). */
export function resolvePfmStoredDisplayName(
  sa: PfmAccountProfile,
  platform: Platform,
): string | null {
  return platform === "TIKTOK" ? nonEmptyString(sa.username) : null;
}

export interface ReconciledRow {
  id: string;
  platform: Platform;
  username: string;
}

/**
 * A reconnect target that could NOT be attached because it is actively bound
 * to a DIFFERENT campaign. Surfaced all the way to the client (via
 * sync-from-pfm) so a "connect" of an in-use account renders an explicit
 * "already connected to <campaign>" state instead of a silent no-op — the
 * symptom that stranded users in the wizard connect loop.
 */
export interface BoundElsewhereOutcome {
  platform: Platform;
  campaignId: string;
  campaignName: string | null;
  /**
   * Distinguishes WHY the connect was refused. Optional + backward
   * compatible: omitted (or `"bound_elsewhere"`) means the original
   * case (c) semantics — the account is ACTIVELY bound to `campaignId`
   * (a DIFFERENT campaign than the one requested), never move it.
   *
   * `"slot_occupied"` is the R3 orphan case: the account itself is NOT
   * bound to anything (it was just reactivated orphaned), but the
   * REQUESTED campaign (`campaignId`/`campaignName` here name the
   * REQUESTED campaign, not a campaign the account is bound to) already
   * has a different account occupying this platform's slot. The two
   * cases need distinct copy — "already connected to X" is true for
   * bound_elsewhere but false/misleading for slot_occupied, where the
   * account isn't connected to X at all, X's slot is just full.
   */
  reason?: "bound_elsewhere" | "slot_occupied";
}

export interface ReconcileResult {
  created: ReconciledRow[];
  updated: ReconciledRow[];
  pfmCount: number;
  /**
   * For a typed connect (connectedPlatform set): did PFM actually return an
   * account on the platform the user clicked? false means the connect linked
   * a DIFFERENT platform (e.g. clicked TikTok but only a YouTube channel came
   * back because a Google account was signed into the browser) — the caller
   * should surface a "wrong account / no <platform> linked" message instead of
   * a false success. Always false for passive reconcile (connectedPlatform
   * null), where no specific platform was requested.
   */
  requestedPlatformPresent: boolean;
  /**
   * Rows the user tried to campaign-scope-connect but that are actively bound
   * to another campaign (case (c) of decideCampaignAttach). Empty on passive
   * reconcile and whenever every requested attach either succeeded or no-op'd.
   *
   * SCOPE: the case-(c) outcome is emitted ONLY on a scoped reconcile (caller
   * supplied providerAccountIds, so this is the just-connected identity). An
   * UNSCOPED client poll (sync-from-pfm) suppresses case-(c) — it would
   * otherwise mis-report an unrelated OLD account still on another campaign as
   * "already connected" while the user connects a DIFFERENT account elsewhere.
   * The `slot_occupied` R3 outcome is NOT scope-gated (it fires in both modes).
   */
  boundElsewhere: BoundElsewhereOutcome[];
  /**
   * A campaign-scoped FACEBOOK connect brought more than one Page for the
   * deal, so NO Page was attached and the deal page must ask which one.
   * See {@link facebookAttachPlan}.
   */
  facebookPagePick: boolean;
  /**
   * Any other platform: an unscoped connect came back to a deal with none on
   * that platform, the creator has several free accounts there, and nothing
   * says which one was picked — so none was attached. The deal page says so
   * instead of going quiet. See {@link unscopedConnectPick}.
   */
  accountPick: boolean;
}

/**
 * Post targets that have not gone out yet. A Page holding any on a deal is
 * never moved off that deal — not by the picker's switch, not by a connect.
 */
export const PENDING_TARGET_STATUSES: PostStatus[] = [
  "SCHEDULED",
  "PUBLISHING",
  "PENDING_APPROVAL",
];

/** Posts on `campaignId` still waiting to go out on `accountId`. */
export function countPendingDealTargets(
  db: Pick<Prisma.TransactionClient, "postTarget">,
  accountId: string,
  campaignId: string,
): Promise<number> {
  return db.postTarget.count({
    where: {
      connectedAccountId: accountId,
      status: { in: PENDING_TARGET_STATUSES },
      scheduledPost: { campaignId },
    },
  });
}

/**
 * How long a Facebook Page row still counts as NEW from the approval that is
 * in flight: one OAuth round-trip (the pending-attach intent's TTL). Rows the
 * PFM webhook mints during that approval fall inside it; a Page left
 * unassigned by an earlier connect does not.
 */
export const FACEBOOK_FRESH_PAGE_MS = 15 * 60_000;

type FacebookPageRow = {
  campaignId: string | null;
  disconnectedAt: Date | null;
  createdAt?: Date | null;
};

/** A Page the in-flight approval added: no row yet, a soft-disconnected row
 *  coming back, or a row minted inside {@link FACEBOOK_FRESH_PAGE_MS}. */
export function isFreshFacebookPage(row: FacebookPageRow | null, now = Date.now()): boolean {
  if (!row || row.disconnectedAt != null) return true;
  return row.createdAt != null && now - row.createdAt.getTime() < FACEBOOK_FRESH_PAGE_MS;
}

/**
 * FACEBOOK ONLY: what a campaign-scoped Facebook connect may do to this deal.
 *
 * Meta's login grants SEVERAL Pages in one approval and PFM mints one account
 * per Page, so "attach the account that just connected" has no single answer
 * on Facebook (owner 2026-10-22: "it just auto assigns it"). The NEW Pages of
 * the approval decide (a Page left unassigned by an earlier connect is still
 * in the picker, but does not make this connect ask):
 *
 *   - one new free Page  → `attach` names it; it takes the deal as before.
 *   - several            → `pick`; nothing attaches, the deal page asks.
 *   - no Page from this approval at all (free or on the deal) → the free
 *     Pages decide the same way.
 *
 * A Page this same approval already put on the deal counts as one of the new
 * Pages, so a later look (the client poll after the callback) never swaps it
 * for the next Page PFM surfaces — it asks instead.
 *
 * Counted from PFM's list AND from rows the webhook minted inside the window:
 * PFM's list lags its own webhooks for Facebook Pages (see the poll comment in
 * app/campaigns/[id]/page.tsx), so the list alone can miss a Page.
 * `attach` / the ids are platformUserIds.
 */
export async function facebookAttachPlan(
  userId: string,
  campaignId: string,
  pfmAccounts: ReadonlyArray<{ id: string; platform: string; user_id?: string | null }>,
): Promise<{ attach: string | null; pick: boolean }> {
  const listed = [
    ...new Set(
      pfmAccounts
        .filter((sa) => PLATFORM_SLUG_TO_ENUM[sa.platform] === "FACEBOOK")
        .map((sa) => sa.user_id ?? sa.id),
    ),
  ];
  const now = Date.now();
  const rows = await prisma.connectedAccount.findMany({
    where: {
      userId,
      platform: "FACEBOOK",
      OR: [
        { platformUserId: { in: listed } },
        {
          provider: "POST_FOR_ME",
          disconnectedAt: null,
          createdAt: { gte: new Date(now - FACEBOOK_FRESH_PAGE_MS) },
        },
      ],
    },
    select: { platformUserId: true, campaignId: true, disconnectedAt: true, createdAt: true },
  });
  const byId = new Map(rows.map((r) => [r.platformUserId, r]));
  const ids = [...new Set([...listed, ...byId.keys()])];
  const row = (id: string) => byId.get(id) ?? null;

  const free = ids.filter((id) => decideCampaignAttach(row(id), campaignId).action === "attach");
  const freshFree = free.filter((id) => isFreshFacebookPage(row(id), now));
  const freshOnDeal = ids.filter((id) => {
    const r = row(id);
    return r?.campaignId === campaignId && r.disconnectedAt == null && isFreshFacebookPage(r, now);
  }).length;
  // This approval's Pages decide whenever it has any — free or already on the
  // deal. So the deal page's later looks (it keeps asking for late Pages) never
  // turn a one-Page connect into a pick over Pages an earlier connect left.
  const approval = freshFree.length + freshOnDeal;
  const pool = approval > 0 ? freshFree : free;
  const pick = (approval > 0 ? approval : pool.length) > 1;
  return { attach: !pick && pool.length === 1 ? pool[0] : null, pick };
}

/**
 * ONE CONNECT ADDS ONE ACCOUNT (owner 2026-10-23: "When I connect to a specific
 * YouTube account, it connects to all of them for the same campaign").
 *
 * The one account (platformUserId) an UNSCOPED attach reconcile may put on the
 * deal, or null. Unscoped = no PFM account id came with the connect: the deal
 * page's connect poll (sync-from-pfm), and the OAuth callback when neither
 * PFM's redirect nor the webhook's Redis marker names one. Such a run sees
 * EVERY account of the creator's Post for Me user; #1849 dropped the slot
 * check that kept it from adopting all the free ones. Not for Facebook
 * ({@link facebookAttachPlan}).
 *
 *   1. An account THIS connect minted wins: no row yet, or a live row created
 *      inside the connect window (the webhook got there first). One with no
 *      row yet beats a fresh row. Several of a kind is no answer, so list
 *      order never picks. It joins the deal beside older accounts (#1849).
 *      Not once a connect has LANDED: a fresh row of this creator already
 *      sits on a deal. The other rows that connect left behind (this run's
 *      own upserts included) are fresh too, and are not a pick — so the
 *      polls after a landed connect add nothing, and a second connect within
 *      the window does not take a channel the first one left.
 *   2. Else an EMPTY deal takes the free account only when there is exactly
 *      one. With several, nothing says which one the creator picked, and a
 *      wrong channel is worse than none: `ask` tells the deal page to say so.
 */
async function unscopedConnectPick(
  userId: string,
  campaignId: string,
  platform: Platform,
  pfmAccounts: readonly PfmSocialAccount[],
): Promise<{ pick: string | null; ask: boolean }> {
  // The direct callback already chose and attached the channel. Its old PFM
  // list is not evidence of another choice, even if it contains fresh rows
  // or omits the direct channel. Do this before the fresh-PFM shortcut below.
  if (platform === "YOUTUBE" && !pfmMayOverwriteRow({ platform, provider: "YOUTUBE_DIRECT" })) {
    const directOnDeal = await prisma.connectedAccount.findFirst({
      where: { userId, campaignId, platform, provider: "YOUTUBE_DIRECT", disconnectedAt: null, ...sameRailWhere(true) },
      select: { id: true },
    });
    if (directOnDeal) return { pick: null, ask: false };
  }
  const now = Date.now();
  const fresh = (at: Date | null | undefined) => at != null && now - at.getTime() < FACEBOOK_FRESH_PAGE_MS;
  const ids = [
    ...new Set(
      pfmAccounts
        .filter((sa) => PLATFORM_SLUG_TO_ENUM[sa.platform] === platform)
        .map((sa) => sa.user_id ?? sa.id),
    ),
  ];
  // born: when this connect minted the account (Infinity = no row yet; 0 =
  // not minted by it, incl. a soft-disconnected row coming back).
  const free: { id: string; born: number }[] = [];
  let landed = false;
  for (const platformUserId of ids) {
    const row = await prisma.connectedAccount.findUnique({
      where: { userId_platform_platformUserId: { userId, platform, platformUserId } },
    });
    if (!pfmMayOverwriteRow(row)) continue;
    if (row && row.disconnectedAt == null && row.campaignId != null && fresh(row.createdAt)) landed = true;
    if (decideCampaignAttach(row, campaignId).action !== "attach") continue;
    const born = !row ? Infinity : row.disconnectedAt == null && row.createdAt ? row.createdAt.getTime() : 0;
    free.push({ id: platformUserId, born });
  }
  if (free.length === 0) return { pick: null, ask: false };
  // Same window as a fresh Facebook Page: one OAuth round-trip.
  const minted = landed ? [] : free.filter((c) => now - c.born < FACEBOOK_FRESH_PAGE_MS);
  // One with no row yet beats a fresh row; between fresh rows there is no
  // order (this very reconcile mints them one after another), so it takes
  // exactly one.
  const unseen = minted.filter((c) => c.born === Infinity);
  const pool = unseen.length > 0 ? unseen : minted;
  if (pool.length === 1) return { pick: pool[0].id, ask: false };
  const onDeal = await prisma.connectedAccount.findFirst({
    where: { campaignId, platform, disconnectedAt: null, ...sameRailWhere(true) },
    select: { id: true },
  });
  if (onDeal) return { pick: null, ask: false };
  return free.length === 1 ? { pick: free[0].id, ask: false } : { pick: null, ask: true };
}

/**
 * The decision of {@link decideCampaignAttach}: attach to the requested
 * campaign, do nothing (already there / not applicable), or refuse because the
 * row is actively in use on another campaign.
 */
export type CampaignAttachDecision =
  | { action: "attach" }
  | { action: "noop" }
  | { action: "bound_elsewhere"; currentCampaignId: string };

/**
 * THE single campaign-attach safety line, shared by the reconciler AND the PFM
 * webhook so the two independent writers can NEVER diverge. The reconnect loop
 * bug came from exactly that divergence: the reconciler was adopt-only (attach
 * only when campaignId == null) and the webhook gated its attach on `wasNew`,
 * so a reconnect of a PRE-EXISTING row (soft-disconnected, or orphaned) matched
 * NEITHER writer's attach path — the account bound to nothing, the campaign's
 * completion predicate never flipped, and the connect card stayed on "Connect"
 * forever.
 *
 * Call this ONLY for a user-initiated, explicitly-campaign-scoped connect (the
 * caller has already confirmed attach intent — an `attach=true` + campaignId
 * query, or a live pendingAttach for this userId+platform). Given the row's
 * PRE-write state and the requested campaign, it returns:
 *
 *   (a) orphaned — `campaignId == null` (incl. a brand-new/just-created row,
 *       and campaign-deleted SetNull orphans): attach to the requested
 *       campaign. (This is what reconcile's adopt path already did — kept.)
 *   (b) soft-disconnected — `disconnectedAt != null`, regardless of a stale
 *       campaignId: attach to the REQUESTED campaign (the caller also clears
 *       disconnectedAt — the row is being reconnected). Rationale: a
 *       soft-disconnected row is already excluded from live pay scope
 *       everywhere (pay-cycle filters `disconnectedAt: null`), so re-pointing
 *       it is exactly what a delete + fresh reconnect would produce, minus row
 *       duplication.
 *   (d) same campaign already: no-op success.
 *   (c) ACTIVELY bound to a DIFFERENT campaign (`disconnectedAt == null` and
 *       `campaignId != requested`): DO NOT move it — return `bound_elsewhere`
 *       so the caller can tell the user, never silently steal an in-use
 *       account off its campaign.
 *
 * Pure and side-effect-free; the callers perform the writes + the name lookup.
 */
export function decideCampaignAttach(
  existing: { campaignId: string | null; disconnectedAt: Date | null } | null,
  requestedCampaignId: string,
): CampaignAttachDecision {
  // (a) brand-new or orphaned row → adopt the requested campaign.
  if (!existing || existing.campaignId == null) {
    return { action: "attach" };
  }
  // (b) soft-disconnected → reactivate onto the requested campaign, even if a
  // stale campaignId points elsewhere. Checked before the same-campaign no-op
  // so a soft-disconnected row on the SAME campaign still resolves (the write
  // is a harmless same-value set; disconnectedAt is cleared by the caller).
  if (existing.disconnectedAt != null) {
    return { action: "attach" };
  }
  // (d) already live on the requested campaign → nothing to do.
  if (existing.campaignId === requestedCampaignId) {
    return { action: "noop" };
  }
  // (c) live and bound to a different campaign → never move; report it.
  return { action: "bound_elsewhere", currentCampaignId: existing.campaignId };
}

/** Hard ceiling on the extra wait a single retry can add — bounds the total
 * added latency of the callback request even if PFM sends a large
 * `Retry-After`. */
const MAX_RECONCILE_RETRY_WAIT_MS = 5_000;
/** Fallback wait when PFM 429s/5xxs with no (or unparseable) `Retry-After`. */
const DEFAULT_RECONCILE_RETRY_WAIT_MS = 1_000;

/**
 * GET /v1/social-accounts wrapped with ONE bounded retry on a 429 (PFM's
 * documented per-project rate limit) or a retryable 5xx — this call sits
 * directly in the OAuth callback's request path (reconcilePfmAccounts below),
 * so an un-retried transient quota blip used to throw straight into the
 * callback's catch branch and surface as the opaque "post_for_me_failed"
 * toast, even though the SAME account had just been correctly connected via
 * PFM's webhook (2026-07-20 investigation: this key was 429ing constantly on
 * feed syncs in prod). One retry — honoring `Retry-After` when present, capped
 * at {@link MAX_RECONCILE_RETRY_WAIT_MS} — lets a transient blip degrade to
 * the existing webhook-recovery path instead. A retry that ALSO fails (or any
 * non-retryable error) propagates unchanged — no unbounded loop, no behavior
 * change on the success path.
 */
async function fetchPfmSocialAccountsWithRetry(
  base: string,
  apiKey: string,
  userId: string,
): Promise<{ data?: PfmSocialAccount[] }> {
  const request = () =>
    axios.get<{ data?: PfmSocialAccount[] }>(`${base}/v1/social-accounts`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      params: { external_id: userId, status: "connected" },
      timeout: 30_000,
    });

  try {
    const res = await request();
    return res.data;
  } catch (err) {
    if (!isPfm429(err) && !isRetryablePfmError(err)) throw err;

    const retryAfterMs = isAxiosError(err)
      ? parseRetryAfterMs(err.response?.headers?.["retry-after"], Date.now())
      : null;
    const waitMs = Math.min(
      MAX_RECONCILE_RETRY_WAIT_MS,
      retryAfterMs ?? DEFAULT_RECONCILE_RETRY_WAIT_MS,
    );
    console.warn(
      "[pfm-reconcile] GET /v1/social-accounts transient error — one bounded retry",
      {
        userId,
        status: isAxiosError(err) ? (err.response?.status ?? null) : null,
        waitMs,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, waitMs));

    // Second (and final) attempt — any error here propagates to the caller
    // exactly as an unretried call would have, so a repeated 429/5xx degrades
    // to today's existing behavior (the callback's catch branch → webhook
    // recovery), never a silent swallow or a second retry.
    const res = await request();
    return res.data;
  }
}

/** Every connected PFM account for `userId` (external_id), one bounded retry. */
export async function listPfmSocialAccounts(
  userId: string,
): Promise<PfmSocialAccount[]> {
  const apiKey = process.env.POST_FOR_ME_API_KEY;
  if (!apiKey) {
    throw new Error("POST_FOR_ME_API_KEY is not configured");
  }
  const base = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";
  const resData = await fetchPfmSocialAccountsWithRetry(base, apiKey, userId);
  return resData?.data ?? [];
}

/**
 * Reconcile all of a user's PFM accounts into ConnectedAccount rows.
 *
 * @param userId           our user id (PFM external_id)
 * @param attachCampaignId a campaign id (already verified to belong to the
 *                         user) to attach new/orphaned accounts to, or null
 *                         for passive reconciliation that never writes
 *                         campaignId.
 *
 * Must be called from within a request handler — it uses next/server
 * `after()` to schedule the post-response feed sync + match job.
 */
/**
 * Put `tiktok_business` accounts LAST.
 *
 * After a creator reconnects, PFM holds TWO live social accounts for the same
 * TikTok `user_id`: the legacy `tiktok` one and the new `tiktok_business` one.
 * Both map to the same Platform, so both land on the SAME upsert key
 * (userId + platform + platformUserId) and the last one written wins.
 *
 * PFM's list endpoint promises no order, so without this an unfiltered
 * reconcile (the /accounts refresh, the nightly sweep) could re-point a
 * just-migrated row back at the legacy `sa_*` and silently drop the creator
 * back onto the capped rail. Business last = Business wins, every time.
 *
 * Stable: a plain partition, so the relative order within each group — which
 * nothing else depends on — is untouched.
 */
function orderTikTokBusinessLast(
  accounts: readonly PfmSocialAccount[],
): PfmSocialAccount[] {
  return [
    ...accounts.filter((sa) => sa.platform !== "tiktok_business"),
    ...accounts.filter((sa) => sa.platform === "tiktok_business"),
  ];
}

export async function reconcilePfmAccounts(args: {
  userId: string;
  attachCampaignId: string | null;
  /**
   * The platform the user just went through the connect flow for (from the
   * OAuth callback). When set, a NEWLY-connected account on this platform wins
   * the campaign slot — even if an older account already holds it. Without
   * this, a user with multiple accounts on a platform who picks a different
   * one in PFM's chooser stays bound to the OLD account, because reconcile
   * otherwise keeps the existing campaign account and orphans the new pick.
   */
  connectedPlatform?: Platform | null;
  /**
   * When set (non-empty), only upsert these PFM account ids (list fetch
   * still drives disconnect healing). This is also the ONLY evidence strong
   * enough to clear `needsReauthAt` (see the clear-gate comment below) — it
   * comes from PFM's OAuth-callback redirect, i.e. genuine proof that THIS
   * exact account was just re-authenticated, not merely that some account on
   * the clicked platform happens to still be in PFM's list.
   */
  providerAccountIds?: string[];
}): Promise<ReconcileResult> {
  const { userId, connectedPlatform = null, providerAccountIds } = args;

  // ─── THE BOOSTED INVARIANT, FOR BOTH RECONCILE CALLERS AT ONCE ────────────
  // `POST /api/accounts/sync-from-pfm` and `GET /api/oauth/post-for-me/callback`
  // each validated that the requested campaign BELONGS to the caller and then
  // handed it straight here — ownership, never connect mode. Both bind through
  // this one function, so the check belongs here rather than in two routes: a
  // third caller gets it for free, which is exactly how the invariant reached
  // only 4 of 7 write paths in the first place.
  //
  // Degrades to a PASSIVE reconcile (attach nothing) rather than throwing. The
  // accounts still sync and the creator's row still heals; the campaign binding
  // is simply not theirs to make. Fails closed to NORMAL on a bad read, like
  // every other consumer of this predicate.
  //
  // ⚠️ ASKED PER ACCOUNT, INSIDE THE LOOP — NOT ONCE UP FRONT (2026-08-29).
  // It used to be one call here, passing `null` for the account id, which the
  // guard reads as "unproven ⇒ refuse". That was correct while a boosted deal
  // had exactly ONE account set; it is wrong now that it carries two. The
  // owner's ask (*"for normal api posting they have to connect their accounts
  // again through api, there would be 2 sets of accounts for a ugc deal"*)
  // makes THIS the main path for the second set — every account reconciled
  // here is a Post-for-Me OAuth account — so a blanket refusal locked real
  // users out of the feature.
  //
  // The guard cannot be asked before PFM's list is fetched, because up there
  // no account id exists to prove the rail with. So the question moved down to
  // `mayMoveAccount` below, which is called once the row under consideration
  // is known. No waiver argument was added to the guard: it still derives the
  // answer itself, from the token it reads itself. See
  // `lib/connected-account/campaign-bind-guard.ts`.
  const requestedCampaignId = args.attachCampaignId;

  /**
   * May a creator-initiated PFM reconcile write `campaignId` on this row?
   *
   * `account === null` means PFM is about to CREATE the row, and that answer is
   * "yes" without a read: a token-less `provider: "PARTNER"` handle is minted
   * only by `upsertPartnerHandleAccount` in
   * `lib/connected-account/admin-connect.ts` (`accessToken: ""`,
   * `platformUserId: "partner:<handle>"`), never by this function — the upsert
   * below always writes `encrypt("pfm:<id>")`, which is never empty, and a
   * provider from `assignedProvider`, which throws on "PARTNER". So a
   * brand-new PFM row is API-rail by construction, exactly as
   * `resolveCreatorCampaignBinding` argues for the three OAuth callbacks.
   *
   * ⚠️ IT IS ALSO ASKED BEFORE A DETACH. A detach is a write: the
   * just-connected branch below EVICTS whatever account holds the campaign's
   * platform slot, and on a boosted deal that holder may be the partner's
   * handle. Both ends of the move go in, per the guard's own contract.
   */
  async function mayMoveAccount(
    campaignIds: ReadonlyArray<string | null>,
    account: { id: string; campaignId: string | null } | null,
  ): Promise<boolean> {
    if (!account) return true;
    const refusal = await refuseAdminControlledCampaignWrite(
      [...campaignIds, account.campaignId],
      account.id,
    );
    if (!refusal) return true;
    console.log(
      `[pfm-reconcile] not moving account ${account.id} on campaign ` +
        `${refusal.campaignId} for user ${userId}: the campaign is ` +
        `admin-controlled (boosted) and the account is partner-managed. ` +
        `Syncing accounts only.`,
    );
    return false;
  }

  // Pull ALL connected PFM accounts for this user. PFM filters server-side
  // by external_id; default page size (50) is ample per creator. Wrapped with
  // ONE bounded retry on 429/retryable-5xx — see fetchPfmSocialAccountsWithRetry.
  const allPfmAccounts = await listPfmSocialAccounts(userId);
  const upsertFilter =
    providerAccountIds && providerAccountIds.length > 0
      ? new Set(providerAccountIds)
      : null;
  const pfmAccounts = orderTikTokBusinessLast(
    upsertFilter
      ? allPfmAccounts.filter((sa) => upsertFilter.has(sa.id))
      : allPfmAccounts,
  );
  // Genuine per-account reconnect evidence: the caller (OAuth callback) named
  // the EXACT PFM account id(s) it just walked through auth for, so pfmAccounts
  // above is already narrowed to only those. Bare `connectedPlatform` match is
  // NOT sufficient evidence on its own — see the needsReauthAt clear-gate below.
  const reconnectIdentityConfirmed = upsertFilter !== null;
  if (upsertFilter && pfmAccounts.length === 0) {
    console.warn(
      "[pfm-reconcile] callback accountIds were not present in PFM list response",
      { userId, providerAccountIds: Array.from(upsertFilter) },
    );
  }
  // Did the connect the user actually clicked yield an account on that
  // platform? Used by the caller to detect a wrong-platform connect (clicked
  // TikTok, only a YouTube channel came back) and show a clear message instead
  // of a false success.
  const requestedPlatformPresent =
    connectedPlatform != null &&
    pfmAccounts.some(
      (sa) => PLATFORM_SLUG_TO_ENUM[sa.platform] === connectedPlatform,
    );

  // DIAGNOSTIC (owner 2026-07-02, "Couldn't link a Facebook Page"): FB connect
  // runs through PFM's shared Meta app, so when a typed FACEBOOK connect yields
  // no facebook account we have no idea WHY. Log exactly what PFM returned so we
  // can tell an empty /me/accounts (no Page admin / dev-mode app → needs PFM
  // White Label) from a wrong-browser-account connect from a slow-ingest race.
  // Cheap; only fires on the failure branch. Read via Vercel runtime logs.
  if (connectedPlatform === "FACEBOOK" && !requestedPlatformPresent) {
    console.warn(
      "[pfm-reconcile] FACEBOOK connect returned no facebook account — " +
        `pfmCount=${pfmAccounts.length} ` +
        `platforms=${JSON.stringify(pfmAccounts.map((sa) => sa.platform))} ` +
        `statuses=${JSON.stringify(pfmAccounts.map((sa) => sa.status))} ` +
        `user=${userId}`,
    );
  }
  const created: ReconciledRow[] = [];
  const updated: ReconciledRow[] = [];
  // Requested-attach targets that are actively bound to ANOTHER campaign
  // (decideCampaignAttach case (c)) — returned so the client renders an
  // explicit "already connected to <campaign>" state, never a silent no-op.
  const boundElsewhere: BoundElsewhereOutcome[] = [];
  // Accounts whose feed must be synced after the response — collected so the
  // match job runs only AFTER every sync resolves (cross-feature P1-5).
  const accountsToSync: ConnectedAccount[] = [];
  // Facebook's single-Page slot: the platform on which this run's Page already
  // took the deal. Other platforms never evict a sibling; an unscoped run picks
  // its one account up front (unscopedConnectPick).
  const claimedPlatforms = new Set<Platform>();

  // ─── FACEBOOK: SEVERAL PAGES FROM ONE APPROVAL → ASK, NEVER GUESS ─────────
  // Planned over the FULL list, not the scoped one: a Quickstart callback is
  // scoped to the ONE Page the webhook marker names, which says nothing about
  // the other Pages the same approval granted. The webhook never binds a
  // Facebook Page (it sees one Page per event), so this is the only writer
  // that attaches one on connect.
  const facebookPlan =
    requestedCampaignId !== null && connectedPlatform === "FACEBOOK"
      ? await facebookAttachPlan(userId, requestedCampaignId, allPfmAccounts)
      : null;
  const facebookPagePick = facebookPlan?.pick ?? false;
  // ONE CONNECT ADDS ONE ACCOUNT, everywhere but Facebook. Decided over the
  // whole list before the loop, so PFM's list order never picks the channel.
  const unscoped =
    requestedCampaignId !== null &&
    connectedPlatform !== null &&
    connectedPlatform !== "FACEBOOK" &&
    !reconnectIdentityConfirmed
      ? await unscopedConnectPick(userId, requestedCampaignId, connectedPlatform, pfmAccounts)
      : null;
  const unscopedPick = unscoped ? unscoped.pick : undefined;

  for (const sa of pfmAccounts) {
    const platform = PLATFORM_SLUG_TO_ENUM[sa.platform];
    if (!platform) continue; // skip unsupported platforms

    // user_id (the platform's IG/TikTok user id) is our platformUserId so
    // the row stays meaningful; sa.id (the PFM handle) → providerAccountId.
    const platformUserId = sa.user_id ?? sa.id;
    const placeholderToken = encrypt(`pfm:${sa.id}`);

    const existing = await prisma.connectedAccount.findUnique({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
    });

    // ⛔ A channel this creator moved onto YOUTUBE_DIRECT is still connected
    // at Post for Me, so it is still in this list. While the rollout is on,
    // leave that row alone entirely — no upsert, no sync, no retire — or the
    // next page mount turns it back into a Post for Me row with a placeholder
    // token (lib/providers/youtube-rollout.ts `pfmMayOverwriteRow`).
    if (!pfmMayOverwriteRow(existing)) continue;

    // REGRESSION FENCE (the wrong-platform connect bug): only ever attach an
    // account to the campaign when it is on the SAME platform the user
    // actually clicked to connect (connectedPlatform). Before the May-2026
    // reconcile rework, the connect callback was hard-scoped to the requested
    // platform — `findRecentSocialAccount(userId, platform)` + `upsert({
    // platform })` — so a TikTok connect could never touch a YouTube account.
    // The rework replaced that with "pull EVERY PFM account and attach any
    // orphan", which let a YouTube channel (authorized via a signed-in Google
    // account during a "TikTok" connect — PFM imports every account the
    // browser session can access) get bound to the campaign. Re-fence it:
    // attaching requires a known connect platform AND a platform match.
    // Passive reconcile (connectedPlatform == null) attaches nothing, exactly
    // as the dedicated passive path always did.
    // FACEBOOK: only the plan's one Page may take the deal. Every other FREE
    // Page is held (stays unassigned, in the picker); a Page on this deal or
    // another one goes through the usual noop / bound_elsewhere path.
    const facebookSole =
      platform === "FACEBOOK" && facebookPlan?.attach === platformUserId;
    const facebookHeld =
      platform === "FACEBOOK" &&
      facebookPlan !== null &&
      !facebookSole &&
      requestedCampaignId !== null &&
      decideCampaignAttach(existing, requestedCampaignId).action === "attach";
    let canAttach =
      requestedCampaignId !== null &&
      connectedPlatform != null &&
      platform === connectedPlatform &&
      !facebookHeld;

    // ─── THE BOOSTED INVARIANT, NOW ASKED WITH THE ROW IN HAND ────────────
    // Only reached when this account is actually a candidate to be bound, so
    // a passive reconcile and every off-platform account still cost nothing —
    // and a brand-new row (`existing == null`) costs nothing either, because
    // `mayMoveAccount` answers it without a read. See its docblock.
    const attachCampaignId =
      canAttach && !(await mayMoveAccount([requestedCampaignId], existing))
        ? null
        : requestedCampaignId;
    canAttach = canAttach && attachCampaignId !== null;

    // A NEWLY-connected account on the just-connected platform is the one the
    // user explicitly chose in PFM's chooser for THIS campaign — it must win
    // the slot over any older account already bound there.
    //
    // FACEBOOK: the webhook mints the row first and never binds it, so the
    // plan's NEW Page is just-connected here even though its row exists.
    const isJustConnected =
      (!existing ||
        (facebookSole && existing.disconnectedAt == null && isFreshFacebookPage(existing))) &&
      connectedPlatform != null &&
      platform === connectedPlatform &&
      !claimedPlatforms.has(platform);
    // Centralized attach decision (shared with the PFM webhook via
    // decideCampaignAttach) — applied ONLY after canAttach has cleared the
    // platform-match + one-per-platform-conflict gates below. Replaces the old
    // adopt-only rule: a reconnect of a SOFT-DISCONNECTED row now re-points to
    // the requested campaign instead of silently reactivating on a stale one,
    // and an actively-bound-elsewhere row is reported (never moved). Declared
    // here (before the conflict check) so the stale-reconnect branch below can
    // set it directly instead of falling through to the empty-spread default,
    // which is what let a soft-disconnected row reactivate on its OLD
    // campaignId with zero signal (see the branch's comment).
    let attachCampaignData: { campaignId: string | null } | Record<string, never> = {};
    // A held soft-disconnected Page is one of the Pages to pick FROM:
    // reactivate it unassigned, never back onto its stale deal.
    if (facebookHeld && existing?.disconnectedAt != null) {
      attachCampaignData = { campaignId: null };
    }
    if (platform === "FACEBOOK" && canAttach && attachCampaignId) {
      // PER-RAIL SLOT (2026-08-29). Every account this reconciler places is a
      // Post-for-Me OAuth account — API-rail by construction (the upsert below
      // always writes `encrypt("pfm:<id>")`, never empty). So the slot it
      // competes for is the API-rail slot, and a boosted deal's token-less
      // PARTNER handle on the same platform is simply not in the running: it
      // holds the OTHER slot. That is the change that lets one deal carry two
      // sets of accounts (`sameRailWhere`).
      //
      // ⚠️ THE `mayMoveAccount(conflict)` BRANCH BELOW STAYS. It is now
      // unreachable through this query for a partner handle, and it stays as
      // the fail-closed backstop for anything that reaches it another way — a
      // guard that is load-bearing is not deleted because one caller stopped
      // feeding it.
      const conflict = await prisma.connectedAccount.findFirst({
        where: {
          campaignId: attachCampaignId,
          platform,
          disconnectedAt: null,
          ...sameRailWhere(true),
          ...(existing?.id ? { NOT: { id: existing.id } } : {}),
        },
        // `campaignId` is here only so the bind guard sees both ends of the
        // eviction; it is `attachCampaignId` by the where-clause above.
        select: { id: true, campaignId: true },
      });
      if (conflict) {
        if (isJustConnected && !(await mayMoveAccount([attachCampaignId], conflict))) {
          // ⛔ THE SLOT IS HELD BY THE PARTNER'S HANDLE ON A BOOSTED DEAL.
          // Evicting it is the detach this guard exists to stop — a creator's
          // stray reconnect must never unbind the account an admin set. The
          // just-connected account does NOT take the slot either; it upserts
          // orphaned, exactly like any other account that loses a conflict.
          canAttach = false;
        } else if (
          isJustConnected &&
          platform === "FACEBOOK" &&
          (await countPendingDealTargets(prisma, conflict.id, attachCampaignId)) > 0
        ) {
          // Posts still wait to go out on the deal's current Page: it is never
          // moved off automatically. The new Page stays unassigned; the
          // picker shows the "scheduled posts use this Page" lock.
          canAttach = false;
        } else if (isJustConnected) {
          // Move the previously-bound account off this campaign so the
          // just-connected pick takes the slot (it stays connected, just
          // orphaned for reassignment).
          await prisma.connectedAccount.update({
            where: { id: conflict.id },
            data: { campaignId: null },
          });
          claimedPlatforms.add(platform);
        } else if (existing && existing.disconnectedAt != null) {
          // RECONNECT-INTO-OCCUPIED-SLOT (residual bug from #838): a
          // SOFT-DISCONNECTED row being explicitly reconnected (we're inside
          // `canAttach`, which already required connectedPlatform to match —
          // this can't fire from passive reconcile) targets a campaign whose
          // platform slot is actively held by a DIFFERENT account. Never
          // steal that slot (that's the isJustConnected branch above, locked)
          // — but also never let the upsert below silently reactivate the row
          // on its STALE pre-disconnect campaignId, which is what happened
          // before this fix: canAttach went false, attachCampaignData stayed
          // `{}`, and the update spread nothing, so `disconnectedAt: null`
          // cleared the soft-disconnect while `campaignId` kept whatever
          // value was already in the row — reactivating it onto a campaign
          // the caller never asked for, with no outcome surfaced anywhere.
          // Fix: reactivate the row ORPHANED (campaignId: null) — connected,
          // unassigned, exactly like a slot-losing just-connected account —
          // and report it via boundElsewhere so the client renders an
          // explicit state instead of the old silent no-op. Outcome shape
          // reuses BoundElsewhereOutcome with the REQUESTED campaign's
          // id/name (not the slot-holder's): the row isn't bound to anything
          // now, but the requested campaign is the one the user was trying
          // to reach and couldn't, which is what the "already connected to
          // <campaign>" card needs to explain why nothing happened.
          //
          // RACE FIX: this branch is reachable CONCURRENTLY — the campaign
          // page fires a mount passive/attach reconcile AND the connect poll's
          // attach reconcile at nearly the same instant for the same account.
          // The old read (`existing`) → write (upsert) → push sequence was
          // non-atomic, so both callers could observe the soft-disconnect,
          // both orphan the row, and both emit a slot_occupied outcome (a
          // double report). Guard the disconnected→orphaned transition with a
          // single `updateMany` asserting the EXACT pre-state (this row, this
          // user, still disconnected, still on the same stale campaignId). At
          // most one concurrent caller can flip it, and ONLY that caller
          // (count === 1) reports the outcome; a caller that lost the race
          // (count === 0) pushes nothing new — the winner already reported it.
          // Default isolation suffices: the predicate can match once. The
          // upsert below still runs and idempotently re-asserts
          // `campaignId: null` (kept so the existing R3 assertions on the
          // upsert's `update` payload hold, and so the row's username/token
          // stay fresh).
          canAttach = false;
          attachCampaignData = { campaignId: null };
          const claim = await prisma.connectedAccount.updateMany({
            where: {
              id: existing.id,
              userId,
              disconnectedAt: { not: null },
              campaignId: existing.campaignId,
            },
            data: { campaignId: null, disconnectedAt: null },
          });
          if (claim.count === 1) {
            const requestedCamp = await prisma.campaign.findFirst({
              where: { id: attachCampaignId, userId },
              select: { name: true },
            });
            boundElsewhere.push({
              platform,
              campaignId: attachCampaignId,
              campaignName: requestedCamp?.name ?? null,
              reason: "slot_occupied",
            });
          }
        } else {
          canAttach = false;
        }
      } else if (isJustConnected) {
        claimedPlatforms.add(platform);
      }
    }

    // ONE CONNECT ADDS ONE ACCOUNT (unscopedConnectPick): every other account
    // stays where it is. A soft-disconnected one comes back unassigned, never
    // on its stale deal (the upsert below always clears disconnectedAt).
    if (unscopedPick !== undefined && canAttach && platformUserId !== unscopedPick) {
      canAttach = false;
      if (existing?.disconnectedAt != null) attachCampaignData = { campaignId: null };
    }

    if (canAttach && attachCampaignId) {
      const decision = decideCampaignAttach(existing, attachCampaignId);
      if (decision.action === "attach") {
        attachCampaignData = { campaignId: attachCampaignId };
      } else if (
        decision.action === "bound_elsewhere" &&
        reconnectIdentityConfirmed
      ) {
        // SCOPE FENCE (the cross-campaign connect-block bug). Only emit the
        // case-(c) "actively bound to a DIFFERENT campaign" outcome when THIS
        // reconcile is scoped to the just-connected identity — i.e. the caller
        // supplied providerAccountIds, so `pfmAccounts` (hence this `sa`) is
        // already narrowed to only the account(s) PFM just walked through
        // OAuth. `reconnectIdentityConfirmed` (== upsertFilter !== null) is
        // exactly that gate: in scoped mode every iterated `sa` IS a member of
        // providerAccountIds, so this is equivalent to "the account under
        // evaluation is the just-connected identity".
        //
        // The UNSCOPED client poll (POST /accounts/sync-from-pfm with no
        // providerAccountIds) iterates EVERY one of the user's PFM accounts, so
        // an OLD account still live on Campaign A decides bound_elsewhere while
        // the user is merely connecting a DIFFERENT account on Campaign B —
        // which, before this fence, pushed a bogus "already connected to
        // Campaign A" outcome, rendered BoundElsewhereCard, and broke the poll
        // (the reported symptom). Suppress it: the account is still never MOVED
        // (attachCampaignData stays empty regardless of this branch), we only
        // drop the misleading OUTCOME. The authoritative, correctly-scoped
        // bound_elsewhere for a genuinely in-use just-connected account still
        // arrives via the OAuth callback, which passes providerAccountIds
        // (PR #844) — nothing is lost.
        //
        // Scoped to the caller: only name campaigns this user owns, so the
        // outcome can never leak another tenant's campaign name even if a
        // future path binds an account to a foreign campaign id.
        const boundCamp = await prisma.campaign.findFirst({
          where: { id: decision.currentCampaignId, userId },
          select: { name: true },
        });
        boundElsewhere.push({
          platform,
          campaignId: decision.currentCampaignId,
          campaignName: boundCamp?.name ?? null,
        });
      }
      // decision.action === "noop" (or an UNSCOPED-poll bound_elsewhere,
      // suppressed by the fence above) → leave attachCampaignData empty (no
      // move) and emit nothing.
    }

    const storedUsername = resolvePfmStoredUsername(
      sa,
      platform,
      existing?.username,
    );
    const storedDisplayName = resolvePfmStoredDisplayName(sa, platform);
    const provider = assignedProvider("POST_FOR_ME", platform);
    // TikTok: a provider-id fallback never overwrites a stored username. The
    // `existing` read above is not locked, so a handle the feed sync wrote
    // since (lib/connected-account/observed-handle.ts) would be reverted to
    // `spc_…`. A real handle from PFM metadata still updates; a new row still
    // gets the fallback on CREATE.
    const keepStoredUsername =
      platform === "TIKTOK" &&
      (storedUsername === fallbackUsername(sa) ||
        isProviderPlaceholderUsername(storedUsername));

    const account = await upsertPfmAccount({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
      create: {
        userId,
        platform,
        platformUserId,
        provider,
        providerAccountId: sa.id,
        // PFM's own platform enum for this account, stored verbatim. It is the
        // only authority on which TikTok connection type the row holds, and it
        // decides the slug every future publish sends.
        providerPlatformSlug: sa.platform,
        username: storedUsername,
        ...(storedDisplayName ? { displayName: storedDisplayName } : {}),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        refreshToken: null,
        // tokenExpiresAt stays null for PFM — PFM refreshes the underlying
        // token itself; storing PFM's expiry would falsely read "expired".
        tokenExpiresAt: null,
        // A brand-new row is orphaned → decideCampaignAttach returns "attach",
        // so this spreads { campaignId } exactly when the old canAttach rule did.
        ...attachCampaignData,
      },
      update: {
        provider,
        providerAccountId: sa.id,
        // Re-asserted every reconcile. For a legacy row this writes "tiktok",
        // which is exactly what NULL already meant — no behaviour change. For
        // a row the creator has just reconnected it writes "tiktok_business",
        // which is what moves that account onto the Business rail.
        providerPlatformSlug: sa.platform,
        ...(keepStoredUsername ? {} : { username: storedUsername }),
        ...(storedDisplayName ? { displayName: storedDisplayName } : {}),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        tokenExpiresAt: null,
        disconnectedAt: null,
        // Attach per the centralized decision above: orphaned (adopt) OR
        // soft-disconnected (reactivate + re-point to the requested campaign).
        // Same-campaign no-ops and actively-bound-elsewhere rows spread nothing,
        // so an in-use account is never moved off its campaign.
        ...attachCampaignData,
        // Clear needsReauthAt (health-sweep #40) ONLY with affirmative,
        // per-ACCOUNT evidence that THIS row was just re-authenticated —
        // never on bare platform-match (verifier finding, PR #782 round 1).
        //
        // Bare `connectedPlatform != null && platform === connectedPlatform`
        // is NOT enough: PFM's /social-accounts list can report an account
        // "status: connected" even though its underlying refresh token is the
        // exact thing that died (the whole bug this column exists to catch —
        // see the comment above). Two concrete ways that bit us:
        //  1. app/campaigns/[id]/page.tsx's popup-closed watchdog calls
        //     POST /api/accounts/sync-from-pfm?...&platform=<P> on EVERY
        //     connect attempt — including one the user CANCELLED without
        //     completing auth. That request reaches this function with
        //     connectedPlatform set but no providerAccountIds (the browser
        //     never learns PFM's account id), so bare platform-match would
        //     clear a still-dead account's flag on a no-op popup close.
        //  2. A user with TWO accounts on one platform (one healthy, one
        //     flagged dead): reconnecting the healthy one still shares
        //     `connectedPlatform`, so bare platform-match would clear the
        //     OTHER, still-broken account's flag too.
        // `reconnectIdentityConfirmed` (providerAccountIds supplied, so
        // pfmAccounts above is already filtered down to just those PFM
        // account ids) is the only signal that distinguishes "this exact
        // account was just walked through OAuth" from "some account on this
        // platform is still in PFM's list". It comes from the OAuth
        // callback route reading accountIds off PFM's redirect — genuine
        // per-account proof, not a caller-supplied guess. sync-from-pfm
        // (passive AND connect-poll) never has that evidence and so can
        // never clear the flag; the fast-path clear only fires from the
        // callback. Absent that, the flag still self-heals on the next
        // successful publish attempt (lib/posts/needs-reauth.ts) — slower,
        // but never wrong.
        ...(reconnectIdentityConfirmed &&
        connectedPlatform != null &&
        platform === connectedPlatform
          ? { needsReauthAt: null }
          : {}),
      },
    });

    if (!account) continue;

    // RETIRE THE ROW THIS RECONNECT SUPERSEDED — the return leg of the
    // provider move. The Outstand callback always did this for
    // POST_FOR_ME → OUTSTAND (that route was deleted with the provider in
    // PR #1509); the reverse direction did not, so
    // a creator who moved back to Post for Me kept a LIVE Outstand row for the
    // same handle. Outstand is a RETIRED_PROVIDER, so
    // `isAccountTokenExpired` calls every such row dead regardless of its
    // timestamps: a permanent "Needs Reconnect" badge on an account that was
    // successfully reconnected, and one that is barred from composer
    // selection. Production 2026-08-23, five live OUTSTAND rows.
    //
    // Cross-provider only (`provider: { not: survivor.provider }` inside
    // findSupersededAccounts), so this can never merge two genuinely different
    // Post-for-Me accounts — the sweep below, scoped `provider:
    // "POST_FOR_ME"`, is a different concern and stays.
    //
    // Best-effort by the helper's contract: a failure here leaves the creator
    // with the duplicate they already had, never with a failed reconnect.
    try {
      const retired = await retireSupersededAccounts(account);
      if (retired.retiredAccountIds.length) {
        console.log("[pfm-reconcile] retired superseded account(s)", {
          userId,
          platform,
          survivorId: account.id,
          retired: retired.retiredAccountIds.length,
          repointed: retired.repointedTargetIds.length,
          duplicates: retired.duplicateTargetIds.length,
        });
      }
    } catch (err) {
      console.warn(
        "[pfm-reconcile] retire superseded failed:",
        err instanceof Error ? err.message : err,
      );
    }

    // A tracking-only row a coach added for this @handle retires now that the
    // student logged in (D10). Runs on every reconcile — the callback, the
    // sync-from-pfm poll and passive page mounts — so a connect that landed
    // some other way is caught on the next one. Never throws.
    await retireMatchingPublicHandleAfterConnect({
      userId,
      platform,
      username: account.username,
      loginAccountId: account.id,
    });

    const row: ReconciledRow = {
      id: account.id,
      platform: account.platform,
      username: account.username,
    };
    if (existing) updated.push(row);
    else created.push(row);

    accountsToSync.push(account);
  }

  // Heal disconnects (cross-feature P2-3). The PFM list call above filters
  // `status: "connected"`, so an account disconnected on PFM's side simply
  // isn't in the response — without this, the stale local row stays
  // `disconnectedAt: null` forever and the matcher/worker keep treating it
  // as live. Mark any active POST_FOR_ME row whose providerAccountId is not
  // in the returned connected set as disconnected.
  //
  // BUT NEVER trust an EMPTY list (the "connect defaults to nothing" race): PFM's
  // /social-accounts is briefly eventually-consistent right after a connect, and
  // the list can transiently come back empty (or the request degrade to []). The
  // old `["__none__"]` sentinel turned that into "disconnect EVERY active PFM
  // account", which could wipe the account a user JUST connected. When the list
  // is empty we can't distinguish "all disconnected" from "list not ready yet",
  // so we skip healing this pass — a genuinely-disconnected account is caught on
  // the next non-empty reconcile.
  const connectedProviderIds = allPfmAccounts
    .map((sa) => sa.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (connectedProviderIds.length > 0) {
    await prisma.connectedAccount.updateMany({
      where: {
        userId,
        provider: "POST_FOR_ME",
        disconnectedAt: null,
        providerAccountId: { notIn: connectedProviderIds },
      },
      data: { disconnectedAt: new Date() },
    });
  }

  // Sync every account's feed, THEN enqueue the match job — in a single
  // `after()` with sequential awaits (cross-feature P1-5). Previously each
  // sync and the match enqueue were separate `after()` callbacks, which are
  // unordered: the matcher could run against PlatformPost rows the feed sync
  // hadn't written yet, so a freshly connected 2nd platform wasn't grouped
  // on the first pass.
  if (accountsToSync.length > 0) {
    after(async () => {
      await Promise.allSettled(
        accountsToSync.map(async (account) => {
          try {
            // Initial-sync guarantee: an account with ZERO synced posts always
            // gets a sync attempt, throttle or not. The PFM webhook fires
            // seconds after connect — often BEFORE PFM has ingested the
            // account's feed — and its (empty) sync used to consume the only
            // throttle slot, starving the connect-callback + post-connect
            // reconciles for 30 minutes. For platforms with no other refresh
            // surface that froze the account at "0 posts" indefinitely.
            const hasHistory = await prisma.platformPost.findFirst({
              where: { connectedAccountId: account.id },
              select: { id: true },
            });
            if (hasHistory) {
              // Spend guardrail: reconcile runs on EVERY /accounts + campaign
              // page mount and used to force-drain every account's full PFM
              // feed (up to ~40 paid GETs each) every time — cost scaled with
              // page views. Throttle each account to at most one full sync per
              // 30 min (fails open if Redis is down) and drop `force` so the
              // sync uses the incremental path.
              const throttle = await checkRateLimit(
                `pfm-feed-sync:${account.id}`,
                { maxRequests: 1, windowSec: 30 * 60 },
              );
              if (!throttle.allowed) return;
            } else if (!(await claimFirstFeedDrain(account.id))) {
              // Zero history: ONE first drain per account, shared with the
              // first read after an attach (lib/sync/first-feed-drain.ts), so a
              // connect plus an attach never drain the feed twice. A drain that
              // wrote nothing frees the claim below, so the guarantee above
              // still holds for the next reconcile. Fails closed.
              return;
            }
            let synced = 0;
            try {
              // A real feed sync outside syncPostsForAccount: record its outcome
              // here (once), so a reconnected account stops reading as failing.
              synced = (await withSyncHealth(account.id, () => postForMeProvider.syncPosts(account, {}))).synced;
            } finally {
              if (!hasHistory && synced === 0) await releaseFirstFeedDrain(account.id);
            }
            // Audience metric: refresh followersCount on the same
            // connect/reconcile trigger. PFM exposes no follower field on
            // its social-account API (verified 2026-06-10), so this routes
            // to the per-platform scraper fallbacks at the "bulk" tier —
            // page-mount reconciles are deferrable, and the 30-min throttle
            // above already bounds per-account spend. Never throws; a
            // failed fetch keeps the last-known-good value.
            await syncFollowerCount(account, { tier: "bulk" });
          } catch (err) {
            console.error(
              `[pfm-reconcile] feed sync failed for ${account.id}:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }),
      );
      try {
        await matchQueue.add(
          "match-after-oauth",
          { userId },
          { jobId: matchJobId(userId) },
        );
      } catch (err) {
        console.error(
          "[pfm-reconcile] match enqueue failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  }

  return {
    created,
    updated,
    pfmCount: allPfmAccounts.length,
    requestedPlatformPresent,
    boundElsewhere,
    facebookPagePick,
    accountPick: unscoped?.ask ?? false,
  };
}

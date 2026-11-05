/**
 * PFM-preferred refresh (PR-B) — for a PublicCreator that maps to a
 * PFM-connected ConnectedAccount, source new-video rows + metric updates
 * from the already-synced `PlatformPost` table instead of paying for a
 * RapidAPI (Looter2 / tiktok-api23) scrape.
 *
 * Design (owner directive): "If the account is connected with PostForMe it
 * should just use that to refresh instead of scraping with RapidAPI."
 *
 * PFM's own reconcile (lib/providers/pfm-reconcile.ts) + the daily
 * auto-refresh-views cron (worker/refresh-orchestrator-tick.ts's
 * runAutoRefreshViewsJob) already sync every connected account's feed into
 * PlatformPost — feed GETs against PFM are paid on a shared ~5/s key, so this
 * module ONLY READS PlatformPost. It never calls PFM directly.
 *
 * ─── Account matching ────────────────────────────────────────────────────
 * PublicCreator has no platformUserId-shaped column (only a lazily-cached
 * `igUserId` for Instagram, populated by the Looter2 path — a DIFFERENT id
 * space than PFM's Graph user_id, so it is NOT used here). Matching a
 * PublicCreator to a ConnectedAccount therefore has to use what's actually
 * on both rows:
 *
 *   1. Username match (case-insensitive), excluding PFM's `spc_*` fallback
 *      tokens (stamped when TikTok gave no real handle — see
 *      resolvePfmStoredUsername in pfm-reconcile.ts). A fallback token is
 *      never a legitimate identity signal and must never be allowed to
 *      coincidentally string-match a real scraped handle.
 *   2. Video-id overlap (TikTok / YouTube only): if this creator already
 *      has >=1 scraped PublicCreatorVideo whose platformVideoId exactly
 *      matches a PFM-synced PlatformPost's platformPostId for the same
 *      platform, the two rows describe the same real account — TikTok/
 *      YouTube ids are directly comparable across the scrape and PFM id
 *      spaces (verified against a live PFM feed sample, ledger
 *      2026-07-10 "PFM format check"). This is the fallback for TikTok
 *      accounts PFM only gave a `spc_*` fallback username (username
 *      matching can never succeed for those) — it requires at least one
 *      prior scrape to have happened, so a creator's very first-ever
 *      refresh still falls back to RapidAPI once; every refresh after that
 *      self-heals onto the PFM path. NOT enabled for Instagram: PFM's IG
 *      `platform_post_id` is the 17-digit Graph media id, which is not in
 *      the same id space as the scrape pipeline's pk/shortcode at all (see
 *      the shortcode<->pk transform below), so no video-id overlap is ever
 *      possible there — a mismatch would prove nothing.
 *
 * This is NOT a literal platformUserId column comparison (the schema has
 * none) — it is a proxy, and a weaker one: a handle is re-assignable and the
 * PublicCreator copy is a cached scrape value, so it can drift. Treat it as
 * a strong signal, not a guarantee of identity.
 * Flagged for the orchestrator: adding a real `platformUserId`-shaped column
 * to PublicCreator would let TikTok match on identity alone (cold start,
 * zero prior scrapes), but requires a schema migration this PR intentionally
 * avoids (no prisma migrate/db push against a real DB in this task).
 *
 * ─── Instagram id reconciliation (shortcode <-> pk) ──────────────────────
 * PFM's IG `platform_post_id` is the Graph API's 17-digit numeric media id —
 * NOT the scrape pipeline's id space at all (scrape stores EITHER the
 * 19-digit pk (Looter2 bulk scraper) OR the 11-char shortcode (the
 * single-video / URL-paste path), inconsistently, per creator/video). But
 * every PFM feed item's `platform_url` carries the shortcode (e.g.
 * `/reel/DauKYFGEryw/`), and shortcode<->pk is a PURE, well-known reversible
 * transform (both are the same 64-bit media id, one as a decimal string, one
 * base64url-encoded with IG's alphabet). So: parse the shortcode out of the
 * PFM permalink, compute both representations, and reuse whichever one an
 * existing scraped row already carries (so PFM-sourced updates land on the
 * SAME row, never a duplicate); default to the pk form for brand-new rows
 * (Looter2, the bulk/majority scraper, is pk-keyed).
 */
import { prisma } from "@/lib/prisma";
import type { ConnectedAccount, Platform, Prisma, PublicCreator } from "@prisma/client";
import { isTitleOnlyAccountUsernamePlatform } from "@/lib/inspiration/creator-identity";
import { isProviderPlaceholderUsername } from "@/lib/platform-display";
import type { InspirationVideoData } from "./instagram-inspiration";

/**
 * Reconcile cadence context: the passive PFM reconcile throttles a full feed
 * sync to once per 30 min per account (lib/providers/pfm-reconcile.ts), and
 * the daily auto-refresh-views cron additionally syncs every non-disconnected
 * connected account once/day (worker/refresh-orchestrator-tick.ts). 6h is a
 * conservative multiple of both cadences: fresh enough that PFM data is
 * reliably current, loose enough that a single missed daily tick doesn't
 * force everyone onto RapidAPI the next day.
 */
export const PLATFORM_POST_STALE_MS = 6 * 60 * 60 * 1000;


/** Shared empty set for the early-return paths — nothing was sourced, so nothing is frozen. */
const EMPTY_FROZEN: ReadonlySet<string> = new Set<string>();

/** Platforms PR-B's PFM-preferred path can ever apply to (matches PFM's own platform support). */
const PFM_PREFERRED_PLATFORMS: ReadonlySet<Platform> = new Set([
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
]);

/**
 * Prisma filter: a `PublicCreator` that carries a REAL, LIVE Post-for-Me
 * identity — the `sourcedFromConnectedAccountId` FK, written by
 * lib/inspiration/connected-account-popular-sync.ts, pointing at a still-
 * connected PFM account.
 *
 * This is what lets a YOUTUBE row (no per-account scraper, and a `username`
 * that is a channel TITLE rather than a handle) be selected for refresh
 * anyway: {@link tryPfmPreferredRefresh} sources its videos from the
 * already-synced `PlatformPost` rows, which costs nothing and calls no
 * provider. The FK is a pointer to ONE account, so it cannot be ambiguous
 * the way a title match is.
 *
 * FACEBOOK can never satisfy this: the `platform in PFM_PREFERRED_PLATFORMS`
 * arm excludes it structurally (not merely by today's data), and
 * {@link tryPfmPreferredRefresh} would refuse it downstream regardless.
 */
export const PFM_SOURCED_CREATOR_WHERE: Prisma.PublicCreatorWhereInput = {
  platform: { in: [...PFM_PREFERRED_PLATFORMS] },
  sourcedFromConnectedAccount: {
    provider: "POST_FOR_ME",
    disconnectedAt: null,
  },
};

/**
 * The in-memory twin of {@link PFM_SOURCED_CREATOR_WHERE}, for the request
 * paths that have already loaded the row + its source account (the admin
 * enqueue routes). Same predicate, so the two cannot drift.
 */
export function hasLivePfmSourceAccount(creator: {
  platform: Platform | string;
  sourcedFromConnectedAccount?: {
    provider: string;
    disconnectedAt: Date | null;
  } | null;
}): boolean {
  if (!PFM_PREFERRED_PLATFORMS.has(creator.platform as Platform)) return false;
  const account = creator.sourcedFromConnectedAccount;
  return (
    account?.provider === "POST_FOR_ME" && account.disconnectedAt === null
  );
}

/**
 * The `PublicCreator` columns the PFM-preferred path reads.
 * `sourcedFromConnectedAccountId` is the identity anchor — see
 * {@link findConnectedPfmAccount}.
 */
export type PfmPreferredCreator = Pick<
  PublicCreator,
  "id" | "platform" | "username"
> & { sourcedFromConnectedAccountId?: string | null };

export type PfmPreferredSkipReason =
  | "unsupported-platform"
  | "no-linked-account"
  | "stale-or-empty-sync";

export interface PfmPreferredAttempt {
  usedPfm: boolean;
  videos: InspirationVideoData[];
  reason?: PfmPreferredSkipReason;
  connectedAccountId?: string;
  /**
   * The `platformVideoId`s among {@link videos} whose `viewCount` came off a
   * FROZEN `PlatformPost` row (`viewsFrozen` — the post is past its deal's
   * `viewFreezeDays` window, so post-for-me.ts deliberately stopped writing
   * its view count).
   *
   * That freeze is CORRECT for accounting and must never be lifted: it is
   * what stops a payout number moving after the deal is counted. It is wrong
   * for research. Owner: "if youre that creator connected to ripple you dont
   * want views to be refreshed on old videos but if youre trying to refresh
   * that creator in inspo library then it would be useful to see up to date
   * views on more older videos."
   *
   * Both are satisfiable because these are two different tables —
   * `PlatformPost` is accounting, `PublicCreatorVideo` is research. This set
   * is how the library refresh learns that reusing PFM alone would show a
   * frozen number, so it can source a live one instead. Empty means every
   * PFM row handed over is still inside its window: free AND current, and
   * the caller should keep taking the free path with no extra fetch.
   */
  frozenVideoIds: ReadonlySet<string>;
}

// ─── Instagram shortcode <-> pk (media id) transform ────────────────────────

const IG_B64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Decode an IG shortcode into its numeric pk (media id) as a decimal string. Returns null on any invalid character (never throws). */
export function igShortcodeToPk(shortcode: string): string | null {
  if (!shortcode) return null;
  let id = BigInt(0);
  const base = BigInt(64);
  for (const ch of shortcode) {
    const idx = IG_B64_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    id = id * base + BigInt(idx);
  }
  return id.toString();
}

/** Encode a numeric IG pk (media id) into its shortcode. Returns null for a non-numeric-string input (never throws). */
export function igPkToShortcode(pk: string): string | null {
  if (!/^\d+$/.test(pk)) return null;
  let id = BigInt(pk);
  const zero = BigInt(0);
  const base = BigInt(64);
  if (id === zero) return IG_B64_ALPHABET[0];
  let out = "";
  while (id > zero) {
    const rem = Number(id % base);
    out = IG_B64_ALPHABET[rem] + out;
    id /= base;
  }
  return out;
}

/** Pull the shortcode out of an instagram.com /p|reel|tv/<shortcode>/ URL. Returns null on any unparseable input (never throws). */
export function extractIgShortcodeFromUrl(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/(?:p|reel|tv)\/([^/]+)\/?/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

// ─── Account matching ────────────────────────────────────────────────────────

/**
 * PFM stamps its account id (`sa_…` / `spc_…`) as a stand-in when the platform
 * gave it no real handle (TikTok is the live case — see
 * resolvePfmStoredUsername in pfm-reconcile.ts). It is never a scrapable
 * identity, so it is excluded from username matching here and refused as a
 * scrape handle by refresh-public-creator.ts. The shared SHAPE predicate
 * (lib/platform-display.ts isProviderPlaceholderUsername), never a bare
 * `spc_` prefix: "spc_studio" is a real handle, and an `sa_` id is an id.
 */
function isPfmFallbackUsername(username: string): boolean {
  return isProviderPlaceholderUsername(username);
}

/**
 * Resolve the PFM-connected ConnectedAccount (if any) that this PublicCreator
 * represents. Never returns a false match — see the module doc comment.
 *
 * `knownPlatformPostIds` is the SAME set refreshPublicCreator already builds
 * from this creator's existing PublicCreatorVideo rows (for the incremental-
 * sync cutoff) — reused here for the video-id overlap fallback instead of a
 * second `publicCreatorVideo.findMany` query.
 */
export async function findConnectedPfmAccount(
  creator: PfmPreferredCreator,
  knownPlatformPostIds: ReadonlySet<string>,
): Promise<ConnectedAccount | null> {
  if (!PFM_PREFERRED_PLATFORMS.has(creator.platform)) return null;

  // 1. SOURCE-ACCOUNT FK — real identity, not a proxy. A PLATFORM-sourced row
  //    was minted FROM this exact ConnectedAccount (and the dedupe planner
  //    carries the FK onto an absorbing ADMIN survivor), so it names one
  //    account and cannot be ambiguous. Checked FIRST, ahead of the username
  //    proxy, because it is strictly stronger evidence.
  if (creator.sourcedFromConnectedAccountId) {
    const byFk = await prisma.connectedAccount.findFirst({
      where: {
        id: creator.sourcedFromConnectedAccountId,
        platform: creator.platform,
        provider: "POST_FOR_ME",
        disconnectedAt: null,
      },
    });
    if (byFk) return byFk;
  }

  // 2. USERNAME PROXY — NEVER on a platform whose account `username` is a
  //    display TITLE rather than a handle (YouTube; see
  //    isTitleOnlyAccountUsernamePlatform). Production measured canonical
  //    "maria" worn by 5 distinct YouTube channels and "jake" by 4, and the
  //    `findFirst … orderBy updatedAt desc` below would pick ONE of them
  //    arbitrarily — attaching one channel's videos to another channel's
  //    creator row. A row left empty is correct; a row filled with someone
  //    else's videos is silent, plausible-looking corruption of a corpus the
  //    product recommends from. So when identity is ambiguous we SKIP.
  if (!isTitleOnlyAccountUsernamePlatform(creator.platform)) {
    const byUsername = await prisma.connectedAccount.findFirst({
      where: {
        platform: creator.platform,
        provider: "POST_FOR_ME",
        disconnectedAt: null,
        username: { equals: creator.username, mode: "insensitive" },
      },
      orderBy: { updatedAt: "desc" },
    });
    if (byUsername && !isPfmFallbackUsername(byUsername.username)) {
      return byUsername;
    }
  }

  // Video-id overlap fallback — TikTok/YouTube only (see doc comment for why
  // Instagram is excluded: its PFM id space never overlaps the scrape space).
  if (
    (creator.platform === "TIKTOK" || creator.platform === "YOUTUBE") &&
    knownPlatformPostIds.size > 0
  ) {
    const match = await prisma.platformPost.findFirst({
      where: {
        platform: creator.platform,
        platformPostId: { in: Array.from(knownPlatformPostIds) },
        connectedAccount: { provider: "POST_FOR_ME", disconnectedAt: null },
      },
      include: { connectedAccount: true },
    });
    if (match) return match.connectedAccount;
  }

  return null;
}

// ─── Freshness guard ─────────────────────────────────────────────────────────

/**
 * ACCOUNT-LEVEL, NOT ROW-LEVEL. True when the account's SINGLE freshest
 * PlatformPost row was synced within PLATFORM_POST_STALE_MS. False (never
 * usable) when the account has no PlatformPost row carrying a viewsSyncedAt
 * watermark at all.
 *
 * This is NOT a per-row freshness promise and must not be read as one. One
 * recently-stamped row makes the WHOLE account read fresh, so an account can
 * pass this gate while most of its rows are stale or carry a real
 * measurement with a null viewsSyncedAt. Anything that needs per-row
 * freshness must check that row's own viewsSyncedAt.
 */
export async function isPlatformPostSyncFresh(
  connectedAccountId: string,
  platform: Platform,
  now: Date = new Date(),
): Promise<boolean> {
  const latest = await prisma.platformPost.findFirst({
    where: { connectedAccountId, platform },
    orderBy: { viewsSyncedAt: "desc" },
    select: { viewsSyncedAt: true },
  });
  if (!latest?.viewsSyncedAt) return false;
  return now.getTime() - latest.viewsSyncedAt.getTime() <= PLATFORM_POST_STALE_MS;
}

// ─── Video mapping ───────────────────────────────────────────────────────────

interface PlatformPostForMapping {
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  permalinkUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  viewsFrozen: boolean;
}

/**
 * Resolve the platformVideoId to upsert PublicCreatorVideo under for one
 * PFM-synced post, so the write DEDUPES against any pre-existing scraped row
 * (TikTok/YouTube ids are directly comparable; Instagram needs the
 * shortcode<->pk reconciliation — see the module doc comment).
 */
function resolvePlatformVideoId(
  platform: Platform,
  post: PlatformPostForMapping,
  knownPlatformPostIds: ReadonlySet<string>,
): string {
  if (platform !== "INSTAGRAM") {
    // TikTok / YouTube — PFM's id IS the scrape-space id, direct match.
    return post.platformPostId;
  }

  const shortcode = extractIgShortcodeFromUrl(post.permalinkUrl);
  if (!shortcode) {
    // Unparseable permalink — can't reconcile against the scrape id space at
    // all. Treat as new under PFM's own (Graph) id rather than crashing or
    // dropping the video; it simply won't dedupe against a pre-existing
    // scraped row until someone manually reconciles it (see CONCERNS).
    return post.platformPostId;
  }

  const pk = igShortcodeToPk(shortcode);
  if (pk && knownPlatformPostIds.has(pk)) return pk;
  if (knownPlatformPostIds.has(shortcode)) return shortcode;
  // Brand-new video: default to the pk form (Looter2, the bulk/majority
  // scraper, is pk-keyed) when the transform succeeded, else the shortcode.
  return pk ?? shortcode;
}

/** Best-effort postUrl reconstruction for a PFM row with no permalinkUrl (defensive — PFM's platform_url is documented non-nullable). */
function fallbackPostUrl(
  platform: Platform,
  account: Pick<ConnectedAccount, "username">,
  platformVideoId: string,
  igShortcode: string | null,
): string {
  if (platform === "YOUTUBE") {
    return `https://www.youtube.com/watch?v=${platformVideoId}`;
  }
  if (platform === "TIKTOK") {
    return `https://www.tiktok.com/@${account.username}/video/${platformVideoId}`;
  }
  // INSTAGRAM
  return igShortcode
    ? `https://www.instagram.com/reel/${igShortcode}/`
    : `https://www.instagram.com/reel/${platformVideoId}/`;
}

async function buildVideosFromPlatformPosts(
  creator: Pick<PublicCreator, "id" | "platform">,
  account: ConnectedAccount,
  knownPlatformPostIds: ReadonlySet<string>,
): Promise<{ videos: InspirationVideoData[]; frozenVideoIds: ReadonlySet<string> }> {
  const posts = await prisma.platformPost.findMany({
    where: { connectedAccountId: account.id, platform: creator.platform },
  });

  const frozenVideoIds = new Set<string>();
  const videos = posts.map((post) => {
    const platformVideoId = resolvePlatformVideoId(
      creator.platform,
      post,
      knownPlatformPostIds,
    );
    const igShortcode =
      creator.platform === "INSTAGRAM"
        ? extractIgShortcodeFromUrl(post.permalinkUrl)
        : null;

    return {
      platformVideoId,
      caption: post.caption,
      // PlatformPost.mediaUrl is populated from PFM's `media[0].thumbnail_url
      // ?? media[0].url` (see lib/providers/post-for-me.ts normalizeMetrics
      // call site) — it is NOT guaranteed to be a raw video CDN url, only a
      // thumbnail-or-something. Safe to use as the thumbnail.
      thumbnailUrl: post.mediaUrl,
      // Deliberately NOT reusing post.mediaUrl here — see the field-gap
      // CONCERN in the module doc comment: PlatformPost has no separate raw
      // video-file column, so there is no source PR-B can supply this from
      // without risking feeding a thumbnail image into transcription.
      mediaUrl: null,
      postUrl:
        post.permalinkUrl ??
        fallbackPostUrl(creator.platform, account, platformVideoId, igShortcode),
      viewCount: post.viewCount,
      likeCount: post.likeCount,
      commentCount: post.commentCount,
      postedAt: post.postedAt,
    } satisfies InspirationVideoData;
  });

  for (const post of posts) {
    if (!post.viewsFrozen) continue;
    frozenVideoIds.add(
      resolvePlatformVideoId(creator.platform, post, knownPlatformPostIds),
    );
  }

  return { videos, frozenVideoIds };
}

// ─── Orchestration entry point ───────────────────────────────────────────────

/**
 * Attempt the PFM-preferred path for one creator refresh. Read-only (no
 * writes, no RapidAPI/tiktok-api23 calls, no budget-counter interaction) —
 * the caller (refreshPublicCreator) performs the actual upsert using the
 * SAME shared code path a scrape result would, so every existing invariant
 * (empty-id guard, retiredAt clear, enrichment enqueue, thumbnail mirroring)
 * applies unchanged regardless of source.
 */
export async function tryPfmPreferredRefresh(
  creator: PfmPreferredCreator,
  knownPlatformPostIds: ReadonlySet<string>,
): Promise<PfmPreferredAttempt> {
  if (!PFM_PREFERRED_PLATFORMS.has(creator.platform)) {
    return {
      usedPfm: false,
      videos: [],
      reason: "unsupported-platform",
      frozenVideoIds: EMPTY_FROZEN,
    };
  }

  const account = await findConnectedPfmAccount(creator, knownPlatformPostIds);
  if (!account) {
    return {
      usedPfm: false,
      videos: [],
      reason: "no-linked-account",
      frozenVideoIds: EMPTY_FROZEN,
    };
  }

  const fresh = await isPlatformPostSyncFresh(account.id, creator.platform);
  if (!fresh) {
    return {
      usedPfm: false,
      videos: [],
      reason: "stale-or-empty-sync",
      connectedAccountId: account.id,
      frozenVideoIds: EMPTY_FROZEN,
    };
  }

  const { videos, frozenVideoIds } = await buildVideosFromPlatformPosts(
    creator,
    account,
    knownPlatformPostIds,
  );
  return {
    usedPfm: true,
    videos,
    connectedAccountId: account.id,
    frozenVideoIds,
  };
}

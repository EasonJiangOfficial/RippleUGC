/**
 * Populates `PublicCreator.displayName` / `followerCount` / `profilePicUrl`
 * from the provider's PROFILE endpoint — Looter2 `GET /profile?username=…`
 * for Instagram, tiktok-api23 `GET /api/user/info?uniqueId=…` for TikTok.
 *
 * ─── 2026-07-26: displayName joined the same fix ───────────────────────────
 *
 * `PublicCreator.displayName` measured **NULL on 630 of 630 rows** — not
 * "set then cleared", simply never written by ANY code path since the column
 * was added. That is the identical producer gap this module was built for on
 * 2026-07-24 (followerCount/profilePicUrl were 628/628 NULL for the same
 * reason: they are PROFILE-level fields and only the FEED endpoints were ever
 * called), so it is fixed in the SAME place rather than in a third one.
 *
 * Both providers already return the name inside a payload these extractors
 * ALREADY parse — Instagram's `full_name`, TikTok's `userInfo.user.nickname`
 * — sitting immediately beside the follower count and avatar we do read. We
 * were discarding it. Capturing it therefore costs **zero extra API calls**:
 * same billed request, same cadence gate, same budget gate.
 *
 * NOT COVERED — YouTube. `syncPublicCreatorProfile` returns null for any
 * platform that is not INSTAGRAM/TIKTOK (there is no YouTube profile source
 * here, mirroring lib/sync/follower-sync.ts's coverage), so all 127 YouTube
 * rows stay null through this path. They are instead filled from
 * `ConnectedAccount.username` (which for YouTube holds the channel TITLE) by
 * lib/inspiration/connected-account-popular-sync.ts, and by
 * scripts/dedupe-public-creators.ts for the legacy corpus.
 *
 * ROOT CAUSE this fixes: `lib/scrape/refresh-public-creator.ts`'s per-creator
 * refresh only ever calls the FEED/POST endpoints
 * (`fetchInstagramCreatorPostsViaRapidApiWithCutoff`, `scrapeTikTokInspiration`)
 * to populate `PublicCreatorVideo` rows. Neither response carries follower
 * count or avatar — those are PROFILE-level fields, not per-post fields — so
 * `PublicCreator.followerCount`/`profilePicUrl` were written by NOTHING and
 * measured 628/628 NULL in production (2026-07-24). The fetch machinery for
 * exactly this data already exists — `lib/sync/follower-sync.ts` built it for
 * `ConnectedAccount.followersCount` — it was simply never wired to
 * `PublicCreator`. This module is that wiring, extended to also capture the
 * avatar (which `follower-sync.ts` doesn't need for its own model).
 *
 * COST CONTROL: the profile endpoint is a SEPARATE billed RapidAPI request
 * from the feed/post scrape `refreshPublicCreator` already pays for on every
 * call — this account has hit RapidAPI 402 billing errors before, so doubling
 * per-refresh spend is not a silent thing to do. Two independent guards:
 *
 *   1. Cadence — `isProfileSyncDue` gates on `PublicCreator.profileSyncedAt`,
 *      so a routine refresh (hourly rotation tick, interactive click) is a
 *      cheap in-memory Date comparison and skips the network call entirely
 *      unless {@link PROFILE_SYNC_INTERVAL_MS} has elapsed since the last
 *      successful profile fetch for THAT creator.
 *   2. Budget — the fetch still rides the SAME daily-budget gate the
 *      feed/post scrape already respects (`Looter2BudgetExhaustedError` /
 *      `TikTokApi23BudgetExhaustedError`), so it can never push total spend
 *      past the existing ceiling even if cadence allows it through.
 *
 * A budget-exhausted or otherwise soft-failed attempt does NOT advance
 * `profileSyncedAt` — that would turn a transient miss into a week-long gap.
 * Only a completed round-trip to the provider (even one that reports both
 * fields absent) counts as "synced" and advances the cadence marker.
 *
 * AVATARS: Instagram/TikTok profile-picture URLs are signed CDN URLs that
 * expire within hours — see `lib/inspiration/thumbnail-mirror.ts`'s module
 * doc for the same problem already solved for video thumbnails. This module
 * reuses THAT machinery (`mirrorThumbnailToStorage`, `isDurableThumbnailUrl`)
 * rather than inventing a second mirroring path. Unlike video thumbnails,
 * there is no proxy/self-heal fallback for avatars
 * (`lib/inspiration/thumbnail-proxy.ts` has no avatar equivalent) — so an
 * avatar is only ever PERSISTED once durably mirrored. A mirror failure
 * leaves `profilePicUrl` untouched (last-known-good, possibly still null)
 * rather than writing a raw URL that is guaranteed to go blank within hours
 * with nothing left to recover it.
 *
 * FOLLOWER COUNT: distinguishing "0 followers" (real) from "unknown" (never
 * fetched, or the fetch failed/was ambiguous) is load-bearing — reuses
 * `parseFollowerCount` from `lib/sync/follower-sync.ts`, whose contract
 * already guarantees this: only a finite, non-negative number is ever
 * returned; sentinels ("N/A"), negative numbers, and non-numeric junk all
 * become `null`, never a coerced 0.
 */
import axios, { isAxiosError } from "axios";
import { fetchLooter2Profile } from "@/lib/scrape/looter2";
import { type Looter2Tier } from "@/lib/scrape/looter2-budget";
import { ensureTikTokApi23Budget } from "@/lib/scrape/tiktok-api23-budget";
import { parseFollowerCount } from "@/lib/sync/follower-sync";
import {
  mirrorThumbnailToStorage,
  isDurableThumbnailUrl,
} from "@/lib/inspiration/thumbnail-mirror";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";

/** Same RapidAPI host lib/sync/follower-sync.ts and the TikTok inspiration scraper use — never a new one. */
const TIKTOK_API23_HOST = "tiktok-api23.p.rapidapi.com";
const TIKTOK_REQUEST_TIMEOUT_MS = 15_000;

/**
 * How often we're willing to re-hit the provider's PROFILE endpoint for one
 * creator. Chosen as "slow" per the cost concern above — follower counts and
 * avatars drift slowly enough that weekly freshness is plenty for an
 * inspiration/discovery corpus (this is not a live analytics dashboard).
 */
export const PROFILE_SYNC_INTERVAL_DAYS = 7;
export const PROFILE_SYNC_INTERVAL_MS =
  PROFILE_SYNC_INTERVAL_DAYS * 24 * 60 * 60 * 1000;

/** A successfully-fetched (or successfully-confirmed-empty) profile snapshot. */
export interface ProfileSnapshot {
  /** `null` means the provider's response had no usable follower count. */
  followerCount: number | null;
  /** RAW (signed, expiring) avatar URL — never persist this directly. */
  avatarUrl: string | null;
  /**
   * The creator's human-readable name — Instagram `full_name`, TikTok
   * `nickname`. `null` when the provider returned none, or returned only
   * whitespace/the handle itself (see extractDisplayName).
   */
  displayName: string | null;
}

/** Fields to merge into a PublicCreator create/update payload. */
export interface PublicCreatorProfileFields {
  displayName?: string;
  followerCount?: number;
  profilePicUrl?: string;
  profileSyncedAt: Date;
}

/** Normalize a handle for comparison: trim, strip a leading "@", lower-case. */
function cleanHandle(username: string): string {
  return username.trim().replace(/^@/, "").trim().toLowerCase();
}

/**
 * Pull a usable display name out of a provider field.
 *
 * Returns `null` for a non-string, an empty/whitespace-only value, and — the
 * case actually worth guarding — a value that is just the handle again. Both
 * providers commonly echo the username back when the account has set no real
 * name (`full_name: "maria_lifts"` for `@maria_lifts`). Storing that would
 * make `displayName` look populated while carrying no information the
 * `username` column does not already have, which then defeats every
 * "displayName is still null, try to fill it" backfill query. Comparison is
 * on the same fold {@link cleanHandle} applies, so "Maria_Lifts" vs
 * "maria_lifts" is correctly treated as an echo rather than a real name.
 */
export function extractDisplayName(
  raw: unknown,
  expectedHandle: string,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (cleanHandle(trimmed) === cleanHandle(expectedHandle)) return null;
  return trimmed;
}

/**
 * True when it's time to hit the provider's profile endpoint again for this
 * creator — never synced, or the last sync is older than
 * {@link PROFILE_SYNC_INTERVAL_MS}. Pure — no I/O, safe to call unconditionally
 * on every refresh (that cheapness is the point: the network call itself is
 * what needs gating, not this check).
 */
export function isProfileSyncDue(
  profileSyncedAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profileSyncedAt) return true;
  return now.getTime() - profileSyncedAt.getTime() >= PROFILE_SYNC_INTERVAL_MS;
}

/**
 * Extract display name + follower count + avatar from a Looter2 `/profile`
 * payload (see `lib/scrape/looter2.ts:fetchLooter2Profile` for the
 * verified-live wire shape: `{ status, username, full_name,
 * edge_followed_by: { count }, profile_pic_url, … }`, FLAT GraphQL "web
 * profile" user).
 *
 * Returns `null` (not a snapshot with two nulls) when the payload's echoed
 * `username` doesn't match the requested handle — a mismatched echo means the
 * upstream lookup degraded to a DIFFERENT profile entirely, and any field
 * extracted from it (including "no follower count present") would be about
 * the wrong account. Same guard `lib/sync/follower-sync.ts`'s
 * `fetchInstagramFollowerCount` already applies.
 */
export function extractInstagramProfileSnapshot(
  payload: Record<string, unknown>,
  expectedHandle: string,
): ProfileSnapshot | null {
  const echoed = payload.username;
  if (
    typeof echoed === "string" &&
    echoed.trim() !== "" &&
    echoed.trim().toLowerCase() !== expectedHandle
  ) {
    return null;
  }

  const graphCount = (
    payload.edge_followed_by as Record<string, unknown> | undefined
  )?.count;
  const followerCount =
    parseFollowerCount(graphCount) ??
    parseFollowerCount(payload.follower_count) ??
    parseFollowerCount(payload.followers_count);

  const avatarUrl =
    typeof payload.profile_pic_url === "string" &&
    payload.profile_pic_url.trim() !== ""
      ? payload.profile_pic_url
      : null;

  // `full_name` is Instagram's display name and sits right beside the two
  // fields above in the very same payload — reading it costs nothing.
  const displayName = extractDisplayName(payload.full_name, expectedHandle);

  return { followerCount, avatarUrl, displayName };
}

/**
 * Extract follower count + avatar from a tiktok-api23 `/api/user/info`
 * payload (docs.tikfly.io, verified 2026-07-24: `statusCode` 0 = success;
 * `userInfo.user.{avatarLarger,avatarMedium,avatarThumb}` are plain URL
 * strings; `userInfo.stats.followerCount` / `userInfo.statsV2.followerCount`
 * carry the count as a number / numeric string respectively). Same shape
 * `lib/sync/follower-sync.ts:fetchTikTokFollowerCount` already reads for
 * `stats.followerCount` alone — this additionally reads the avatar fields.
 *
 * Returns `null` on a non-zero `statusCode` (user not found / suspended) or
 * an echoed `uniqueId` that doesn't match the requested handle — same
 * mismatched-profile guard as the Instagram extractor.
 */
export function extractTikTokProfileSnapshot(
  data: Record<string, unknown>,
  expectedHandle: string,
): ProfileSnapshot | null {
  const statusCode = data.statusCode;
  if (typeof statusCode === "number" && statusCode !== 0) return null;

  const userInfo = data.userInfo as Record<string, unknown> | undefined;
  const user = userInfo?.user as Record<string, unknown> | undefined;
  const echoed = user?.uniqueId;
  if (
    typeof echoed === "string" &&
    echoed.trim() !== "" &&
    echoed.trim().toLowerCase() !== expectedHandle
  ) {
    return null;
  }

  const stats = userInfo?.stats as Record<string, unknown> | undefined;
  const statsV2 = userInfo?.statsV2 as Record<string, unknown> | undefined;
  const followerCount =
    parseFollowerCount(stats?.followerCount) ??
    parseFollowerCount(statsV2?.followerCount);

  const avatarRaw = user?.avatarLarger ?? user?.avatarMedium ?? user?.avatarThumb;
  const avatarUrl =
    typeof avatarRaw === "string" && avatarRaw.trim() !== "" ? avatarRaw : null;

  // `nickname` is TikTok's display name — the same string Post for Me ships
  // as `display_name` and which this codebase has (wrongly) been storing in
  // ConnectedAccount.username. Here it lands in the column that means it.
  const displayName = extractDisplayName(user?.nickname, expectedHandle);

  return { followerCount, avatarUrl, displayName };
}

/**
 * Fetch + extract an Instagram creator's profile snapshot. Never throws:
 * budget exhaustion, a missing key, a network failure, or a mismatched echo
 * all resolve to `null` ("try again next opportunity", cadence NOT advanced)
 * — the same best-effort contract every scrape helper in this codebase
 * follows.
 */
export async function fetchInstagramProfileSnapshot(
  username: string,
  tier: Looter2Tier,
): Promise<ProfileSnapshot | null> {
  const handle = cleanHandle(username);
  if (!handle) return null;

  let payload: Record<string, unknown> | null;
  try {
    payload = await fetchLooter2Profile(handle, { tier });
  } catch (err) {
    // Looter2BudgetExhaustedError lands here same as everywhere else this
    // fetcher is called — deferred, not failed, so cadence stays un-advanced.
    console.warn(
      `[public-creator-profile-sync] IG profile fetch skipped for @${handle}:`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
  if (!payload) return null;
  return extractInstagramProfileSnapshot(payload, handle);
}

/**
 * Fetch + extract a TikTok creator's profile snapshot via tiktok-api23
 * `/api/user/info`. Mirrors `lib/sync/follower-sync.ts`'s
 * `fetchTikTokFollowerCount` request shape (same host, same budget gate,
 * same echo check) — duplicated rather than imported because that function
 * only returns a bare follower count and this needs the raw `user` object
 * for the avatar too. Never throws.
 */
export async function fetchTikTokProfileSnapshot(
  username: string,
  tier: Looter2Tier,
): Promise<ProfileSnapshot | null> {
  const handle = cleanHandle(username);
  if (!handle) return null;

  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) {
    console.warn(
      `[public-creator-profile-sync] RAPIDAPI_KEY not set — skipping TikTok @${handle}`,
    );
    return null;
  }

  try {
    await ensureTikTokApi23Budget(tier);
  } catch (err) {
    console.warn(
      `[public-creator-profile-sync] TikTok profile fetch deferred by budget for @${handle}:`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }

  meterRapidApiRequest("rapidapi:tiktok-api23");
  let res;
  try {
    res = await axios.get<Record<string, unknown>>(
      `https://${TIKTOK_API23_HOST}/api/user/info`,
      {
        params: { uniqueId: handle },
        headers: {
          "X-RapidAPI-Key": apiKey,
          "X-RapidAPI-Host": TIKTOK_API23_HOST,
        },
        timeout: TIKTOK_REQUEST_TIMEOUT_MS,
      },
    );
    captureRapidApiHeaders(TIKTOK_API23_HOST, res.headers);
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    console.warn(
      `[public-creator-profile-sync] TikTok user/info failed for @${handle} (status=${axErr?.response?.status ?? "n/a"}):`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }

  return extractTikTokProfileSnapshot(res.data ?? {}, handle);
}

/** The minimal PublicCreator shape this module needs — callers pass the full row. */
export interface PublicCreatorProfileSyncInput {
  id: string;
  platform: string;
  username: string;
  profileSyncedAt: Date | null;
}

/**
 * Orchestrate one creator's profile sync: cadence check → provider fetch →
 * avatar mirror → the Prisma fields to merge into the surrounding
 * create/update call. Returns `null` when nothing should be written this
 * call — either cadence says it's not due yet, the platform has no approved
 * profile source (YOUTUBE/FACEBOOK — mirrors `lib/sync/follower-sync.ts`'s
 * per-platform coverage), or the fetch soft-failed.
 *
 * Never throws — an unexpected error here must not turn a successful video
 * scrape into a failed refresh.
 */
export async function syncPublicCreatorProfile(
  creator: PublicCreatorProfileSyncInput,
  tier: Looter2Tier,
  now: Date = new Date(),
): Promise<PublicCreatorProfileFields | null> {
  if (!isProfileSyncDue(creator.profileSyncedAt, now)) return null;

  try {
    let snapshot: ProfileSnapshot | null;
    if (creator.platform === "INSTAGRAM") {
      snapshot = await fetchInstagramProfileSnapshot(creator.username, tier);
    } else if (creator.platform === "TIKTOK") {
      snapshot = await fetchTikTokProfileSnapshot(creator.username, tier);
    } else {
      return null;
    }
    if (!snapshot) return null;

    let avatarUrl: string | null = null;
    if (snapshot.avatarUrl) {
      if (isDurableThumbnailUrl(snapshot.avatarUrl)) {
        // Already ours (would only happen if a future provider ever echoed
        // back our own CDN url) — skip the pointless re-download/re-upload.
        avatarUrl = snapshot.avatarUrl;
      } else {
        const mirrored = await mirrorThumbnailToStorage(
          `creator-avatar-${creator.id}`,
          snapshot.avatarUrl,
        );
        // Only a CONFIRMED durable mirror is persisted — see module doc:
        // there is no self-heal path for avatars, so a raw fallback URL
        // would just go blank later with nothing to recover it.
        if (mirrored.durable && mirrored.url) avatarUrl = mirrored.url;
      }
    }

    return {
      // Every field is OMITTED rather than written as null when the provider
      // had nothing for it — the established contract here (see the
      // followerCount doc on ProfileSnapshot): a successful call that simply
      // carries no name must not blank a name we already hold.
      ...(snapshot.displayName !== null
        ? { displayName: snapshot.displayName }
        : {}),
      ...(snapshot.followerCount !== null
        ? { followerCount: snapshot.followerCount }
        : {}),
      ...(avatarUrl !== null ? { profilePicUrl: avatarUrl } : {}),
      profileSyncedAt: now,
    };
  } catch (err) {
    console.error(
      `[public-creator-profile-sync] unexpected failure for ${creator.platform} @${creator.username}:`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

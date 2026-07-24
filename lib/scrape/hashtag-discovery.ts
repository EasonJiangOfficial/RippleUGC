/**
 * Niche-wide trending-video discovery by hashtag.
 *
 * The Inspiration v2 ingestion pipeline needs *niche-wide* trending videos,
 * not a single creator's feed. This module discovers TikTok videos by
 * hashtag via the RapidAPI tiktok-api23 provider.
 *
 * TikTok previously also tried yt-dlp against the hashtag page first, and
 * Instagram had its own hashtag discovery via IG's public web API — both
 * depended on the IPRoyal residential proxy to have any chance of getting
 * past bot detection from a datacenter IP. IPRoyal is out of credit and
 * won't be topped up (owner decision), so both were removed along with the
 * proxy helper (lib/scrape/proxy.ts). There is no unproxied replacement for
 * Instagram hashtag discovery, so `discoverInstagramByHashtag` is gone —
 * lib/inspiration/ingest.ts no longer calls it and niche ingestion is
 * TikTok-only until a proxy-free IG provider exists.
 *
 * Discovery is best-effort: an empty array is returned (not thrown) if the
 * strategy fails — the ingestion worker treats that as "nothing new".
 */
import axios from "axios";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";
import {
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
} from "./tiktok-api23-budget";
import { getPublisher } from "@/lib/redis-pubsub";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";

/** Canonical RapidAPI host for the tiktok-api23 integration. */
const TIKTOK_API23_HOST = "tiktok-api23.p.rapidapi.com";
import type { InspirationVideoData } from "./tiktok-inspiration";

export interface DiscoveredVideo extends InspirationVideoData {
  /** Public account handle that posted the video (without @). */
  creatorHandle: string;
}

/**
 * Turn a niche name / slug into hashtag seeds. "Health & Fitness" → ["healthfitness", "health", "fitness"].
 * Multi-word names also yield the concatenated tag, mirroring how creators tag content.
 */
export function hashtagsForNiche(name: string, slug?: string): string[] {
  const tags = new Set<string>();
  const words = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  if (words.length > 0) tags.add(words.join(""));
  for (const w of words) tags.add(w);
  if (slug) tags.add(slug.replace(/-/g, ""));

  return Array.from(tags).slice(0, 4);
}

// ─── TikTok hashtag discovery ───────────────────────────────────────────────

/**
 * Discover trending TikTok videos for a hashtag via the RapidAPI
 * tiktok-api23 hashtag endpoint.
 *
 * PR-A item 9: runs at "bulk" tiktok-api23 budget tier — every current
 * caller (lib/inspiration/ingest.ts's ingestNiche, via
 * worker/trend-ingest.ts) is a cron/discovery path, never a direct
 * user-triggered request, so there is no "interactive" caller to protect
 * headroom for here (unlike the per-creator scraper in tiktok-inspiration.ts,
 * which IS shared with interactive callers). Gate-block falls through to the
 * existing "return []" best-effort contract — discovery already treats an
 * empty result as "nothing new", never a hard error.
 */
export async function discoverTikTokByHashtag(
  hashtag: string,
  limit = 20,
): Promise<DiscoveredVideo[]> {
  const tag = hashtag.replace(/^#/, "").trim();
  if (!tag) return [];

  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (rapidApiKey) {
    try {
      await ensureTikTokApi23Budget("bulk");
      const videos = await tiktokHashtagViaRapidApi(tag, rapidApiKey, limit);
      if (videos.length > 0) return videos;
    } catch (err) {
      if (err instanceof TikTokApi23BudgetExhaustedError) {
        console.warn(`[hashtag-discovery] TikTok RapidAPI skipped — ${err.message}`);
      } else {
        console.warn(
          `[hashtag-discovery] TikTok RapidAPI failed for #${tag}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  return [];
}

async function tiktokHashtagViaRapidApi(
  tag: string,
  apiKey: string,
  limit: number,
): Promise<DiscoveredVideo[]> {
  const headers = {
    "X-RapidAPI-Key": apiKey,
    "X-RapidAPI-Host": "tiktok-api23.p.rapidapi.com",
  };

  // Resolve the hashtag to a challenge ID, then fetch its posts.
  meterRapidApiRequest("rapidapi:tiktok-api23");
  const infoRes = await axios.get(
    "https://tiktok-api23.p.rapidapi.com/api/challenge/info",
    { params: { challengeName: tag }, headers, timeout: 15_000 },
  );
  captureRapidApiHeaders(TIKTOK_API23_HOST, infoRes.headers);
  const challengeId: string | undefined =
    infoRes.data?.challengeInfo?.challenge?.id;
  if (!challengeId) {
    // LIVE-VERIFIED 2026-07: tiktok-api23's /api/challenge/info now returns
    // HTTP 204 (empty body) for every hashtag tested, including top-traffic
    // tags like #fyp — not a per-hashtag "no such challenge" miss, a
    // provider-side contract break on this specific endpoint (other
    // tiktok-api23 endpoints, e.g. /api/user/info and /api/challenge/posts,
    // still return normal JSON). No working replacement endpoint was found
    // (/api/challenge/search and /api/hashtag/info both 404). Degrade this
    // ONE leg gracefully: a distinct, specific reason logged every call
    // (cheap), but the admin alert is deduped to once/day so a chatty cron
    // doesn't spam inboxes — see alertChallengeInfoDead.
    if (infoRes.status === 204) {
      void alertChallengeInfoDead(tag).catch(() => {});
      throw new Error(
        `tiktok-api23 challenge/info returned empty 204 for #${tag} — ` +
          `endpoint appears provider-broken, not a per-hashtag miss`,
      );
    }
    throw new Error(`No challenge id for #${tag}`);
  }

  meterRapidApiRequest("rapidapi:tiktok-api23");
  const postsRes = await axios.get(
    "https://tiktok-api23.p.rapidapi.com/api/challenge/posts",
    {
      params: { challengeId, count: Math.min(limit, 30), cursor: "0" },
      headers,
      timeout: 20_000,
    },
  );
  captureRapidApiHeaders(TIKTOK_API23_HOST, postsRes.headers);

  const items: Array<Record<string, unknown>> =
    postsRes.data?.data?.itemList ?? postsRes.data?.itemList ?? [];

  return items.slice(0, limit).map((item) => {
    const stats = (item.stats ?? item.statsV2 ?? {}) as Record<string, unknown>;
    const author = (item.author ?? {}) as Record<string, unknown>;
    const handle = String(author.uniqueId ?? "unknown");
    const id = String(item.id ?? "");
    const video = (item.video ?? {}) as Record<string, unknown>;
    return {
      platformVideoId: id,
      creatorHandle: handle,
      caption: (item.desc as string) ?? null,
      thumbnailUrl:
        (video.cover as string) ?? (video.dynamicCover as string) ?? null,
      mediaUrl: null,
      postUrl: `https://www.tiktok.com/@${handle}/video/${id}`,
      viewCount: Number(stats.playCount ?? 0),
      likeCount: Number(stats.diggCount ?? 0),
      commentCount: Number(stats.commentCount ?? 0),
      postedAt: new Date(Number(item.createTime ?? 0) * 1000 || Date.now()),
    };
  });
}

/**
 * Sent once per UTC day (Redis SET NX EX dedupe — mirrors
 * tiktok-api23-budget.ts's alertBudgetExhausted exactly) the first time the
 * tiktok-api23 challenge/info endpoint is observed returning its broken
 * empty-204 response. WARN severity, digest-batched: this degrades TikTok
 * hashtag discovery to "no videos" (tiktok-api23 is the sole remaining
 * strategy — the proxied yt-dlp leg was removed with the IPRoyal proxy), it
 * does not break any user-facing request, so a CRITICAL immediate email
 * would over-alert. Best-effort — every failure here is logged and
 * swallowed, never blocks discovery.
 */
async function alertChallengeInfoDead(sampleTag: string): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `tiktok-hashtag:challenge-info-dead:${day}`,
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
    if (claimed !== "OK") return; // someone already alerted today

    // Lazy import keeps the email/outbox (and its Prisma surface) out of the
    // discovery hot path's import graph — it only loads on the first dead
    // response of a day. Mirrors tiktok-api23-budget.ts's identical lazy
    // import for the same reason.
    const { sendHealthAlertDigest } = await import("@/lib/email/admin-alerts");

    const row: HealthAlertRow = {
      id: `tiktok-hashtag-challenge-info-dead-${day}`,
      severity: "WARN",
      source: "hashtag-discovery",
      code: "tiktok-challenge-info-empty-204",
      message:
        `tiktok-api23's /api/challenge/info endpoint is returning HTTP 204 ` +
        `(empty body) for real hashtags (e.g. #${sampleTag}) instead of the ` +
        `expected {challengeInfo.challenge.id} JSON — a provider-side ` +
        `contract break, not a per-hashtag miss (verified: other tiktok-api23 ` +
        `endpoints, e.g. /api/user/info, still return normal JSON). TikTok ` +
        `hashtag discovery yields no videos (tiktok-api23 is its only ` +
        `strategy) until the provider fixes the endpoint or a replacement ` +
        `is identified.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };
    await sendHealthAlertDigest([row], `tiktok-hashtag-challenge-info-dead:${day}`);
  } catch (err) {
    console.warn(
      `[hashtag-discovery] failed to send challenge-info-dead alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// Instagram hashtag discovery (discoverInstagramByHashtag) was removed here.
// It scraped IG's public hashtag web API directly, which — like the deleted
// TikTok yt-dlp strategy — depended on the IPRoyal residential proxy to get
// past IG's bot detection from a datacenter IP. There is no unproxied
// replacement, so niche ingestion (lib/inspiration/ingest.ts) is TikTok-only
// until a proxy-free IG discovery provider exists.


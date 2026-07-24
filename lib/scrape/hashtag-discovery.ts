/**
 * Niche-wide trending-video discovery by hashtag.
 *
 * The Inspiration v2 ingestion pipeline needs *niche-wide* trending videos,
 * not a single creator's feed. This module discovers videos by hashtag on
 * TikTok and Instagram, reusing the same yt-dlp / web-API / RapidAPI strategy
 * stack the per-creator scrapers use.
 *
 * Discovery is best-effort: each strategy is tried in order, the first that
 * yields videos wins, and an empty array is returned (not thrown) if every
 * strategy fails — the ingestion worker treats that as "nothing new".
 */
import axios from "axios";
import { execFile } from "child_process";
import { getProxyConfig } from "./proxy";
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

/** First configured proxy URL — used by yt-dlp's --proxy flag. */
function ytDlpProxyArg(): string[] {
  const single = process.env.SCRAPE_PROXY_URL?.trim();
  const multi = process.env.SCRAPE_PROXY_URLS?.trim();
  const proxy = single || multi?.split(",")[0]?.trim();
  return proxy ? ["--proxy", proxy] : [];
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
 * Discover trending TikTok videos for a hashtag. yt-dlp can enumerate a
 * hashtag page; RapidAPI is the paid fallback.
 *
 * PR-A item 9: the RapidAPI strategy runs at "bulk" tiktok-api23 budget
 * tier — every current caller (lib/inspiration/ingest.ts's ingestNiche, via
 * worker/trend-ingest.ts) is a cron/discovery path, never a direct
 * user-triggered request, so there is no "interactive" caller to protect
 * headroom for here (unlike the per-creator scraper in tiktok-inspiration.ts,
 * which IS shared with interactive callers). Gate-block skips Strategy 2 and
 * falls through to the existing "return []" best-effort contract — discovery
 * already treats an empty result as "nothing new", never a hard error.
 */
export async function discoverTikTokByHashtag(
  hashtag: string,
  limit = 20,
): Promise<DiscoveredVideo[]> {
  const tag = hashtag.replace(/^#/, "").trim();
  if (!tag) return [];

  // Strategy 1: yt-dlp on the hashtag page.
  try {
    const videos = await tiktokHashtagViaYtDlp(tag, limit);
    if (videos.length > 0) return videos;
  } catch (err) {
    console.warn(
      `[hashtag-discovery] TikTok yt-dlp failed for #${tag}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  // Strategy 2: RapidAPI hashtag endpoint.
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

function tiktokHashtagViaYtDlp(
  tag: string,
  limit: number,
): Promise<DiscoveredVideo[]> {
  return new Promise((resolve, reject) => {
    execFile(
      "yt-dlp",
      [
        "--flat-playlist",
        "--dump-json",
        "--playlist-items",
        `1:${limit}`,
        "--no-warnings",
        ...ytDlpProxyArg(),
        `https://www.tiktok.com/tag/${encodeURIComponent(tag)}`,
      ],
      { maxBuffer: 50 * 1024 * 1024, timeout: 90_000 },
      (err, stdout) => {
        if (err) return reject(new Error(`yt-dlp error: ${err.message}`));

        const lines = stdout.trim().split("\n").filter(Boolean);
        const videos: DiscoveredVideo[] = [];
        for (const line of lines) {
          try {
            const item = JSON.parse(line);
            const handle = String(
              item.uploader_id ?? item.uploader ?? item.channel ?? "",
            ).replace(/^@/, "");
            const id = String(item.id ?? "");
            if (!id) continue;
            videos.push({
              platformVideoId: id,
              creatorHandle: handle || "unknown",
              caption: item.title ?? item.description ?? null,
              thumbnailUrl: item.thumbnails?.[0]?.url ?? null,
              mediaUrl: item.url ?? null,
              postUrl:
                item.webpage_url ??
                item.url ??
                `https://www.tiktok.com/@${handle}/video/${id}`,
              viewCount: Number(item.view_count ?? 0),
              likeCount: Number(item.like_count ?? 0),
              commentCount: Number(item.comment_count ?? 0),
              postedAt: item.timestamp
                ? new Date(item.timestamp * 1000)
                : new Date(),
            });
          } catch {
            // skip unparseable lines
          }
        }
        resolve(videos);
      },
    );
  });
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
 * hashtag discovery to yt-dlp only, it does not break any user-facing
 * request, so a CRITICAL immediate email would over-alert. Best-effort —
 * every failure here is logged and swallowed, never blocks discovery.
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
        `hashtag discovery is degraded to the yt-dlp leg only until the ` +
        `provider fixes the endpoint or a replacement is identified.`,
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

// ─── Instagram hashtag discovery ────────────────────────────────────────────

const IG_USER_AGENTS = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
];

/**
 * Discover trending Instagram videos for a hashtag via IG's public hashtag
 * web API. Best-effort — returns [] on rate-limit / parse failure.
 */
export async function discoverInstagramByHashtag(
  hashtag: string,
  limit = 20,
): Promise<DiscoveredVideo[]> {
  const tag = hashtag.replace(/^#/, "").trim().toLowerCase();
  if (!tag) return [];

  try {
    const ua = IG_USER_AGENTS[Math.floor(Math.random() * IG_USER_AGENTS.length)];
    const res = await axios.get(
      `https://www.instagram.com/api/v1/tags/web_info/?tag_name=${encodeURIComponent(tag)}`,
      {
        headers: {
          "User-Agent": ua,
          "X-IG-App-ID": process.env.IG_WEB_APP_ID ?? "936619743392459",
        },
        timeout: 15_000,
        ...getProxyConfig(),
      },
    );

    const sections: Array<Record<string, unknown>> =
      (res.data?.data?.recent?.sections as Array<Record<string, unknown>>) ??
      (res.data?.data?.top?.sections as Array<Record<string, unknown>>) ??
      [];

    const videos: DiscoveredVideo[] = [];
    for (const section of sections) {
      const medias =
        ((section.layout_content as Record<string, unknown>)?.medias as Array<
          Record<string, unknown>
        >) ?? [];
      for (const wrapper of medias) {
        const media = wrapper.media as Record<string, unknown> | undefined;
        if (!media) continue;
        // media_type 2 = video / reel.
        if (media.media_type !== 2 && !media.video_versions) continue;

        const user = (media.user ?? {}) as Record<string, unknown>;
        const code = String(media.code ?? "");
        const id = String(media.pk ?? media.id ?? "");
        if (!id) continue;

        const caption = media.caption as Record<string, unknown> | undefined;
        const versions = media.video_versions as
          | Array<Record<string, unknown>>
          | undefined;
        const images = (
          (media.image_versions2 as Record<string, unknown>)?.candidates as
            | Array<Record<string, unknown>>
            | undefined
        );

        videos.push({
          platformVideoId: id,
          creatorHandle: String(user.username ?? "unknown"),
          caption: (caption?.text as string) ?? null,
          thumbnailUrl: (images?.[0]?.url as string) ?? null,
          mediaUrl: (versions?.[0]?.url as string) ?? null,
          postUrl: code
            ? `https://www.instagram.com/reel/${code}/`
            : `https://www.instagram.com/reel/${id}/`,
          viewCount: Number(media.play_count ?? media.view_count ?? 0),
          likeCount: Number(media.like_count ?? 0),
          commentCount: Number(media.comment_count ?? 0),
          postedAt: new Date(Number(media.taken_at ?? 0) * 1000 || Date.now()),
        });
        if (videos.length >= limit) return videos;
      }
    }
    return videos;
  } catch (err) {
    console.warn(
      `[hashtag-discovery] Instagram failed for #${tag}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }
}

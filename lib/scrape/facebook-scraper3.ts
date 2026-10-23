/** Owner-selected provider: https://rapidapi.com/krasnoludkolo/api/facebook-scraper3.
 * /page/page_id and cursor-paged /page/posts were verified read-only 2026-09-07.
 * Feed results include reels; their post_id differs from the permalink's reel ID.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { captureRapidApiHeaders, meterRapidApiRequest } from "@/lib/capacity/instrument";
import { meterUsage } from "@/lib/usage/meter";
import { extractPostIdFromPermalink } from "@/lib/partner-analytics/metrics";
import { facebookResolverUrl } from "@/lib/scrape/facebook-account-url";

export const FACEBOOK_SCRAPER_HOST = "facebook-scraper3.p.rapidapi.com";
export class FacebookScraperError extends Error {
  constructor(public readonly kind: "config" | "rate-limit" | "transient" | "payload", public readonly retryAfterMs = 60_000) {
    super(`Facebook scraper ${kind}`);
  }
}
export interface FacebookPublicPost {
  id: string;
  sourceId: string;
  url: string;
  postedAt: Date;
  caption: string | null;
  thumbnail: string | null;
  mediaType: "VIDEO" | "IMAGE" | "CAROUSEL" | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
}
export interface FacebookPostPage { posts: FacebookPublicPost[]; cursor: string | null }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FacebookScraperError("payload");
  return value as Record<string, unknown>;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null;
}
function publicUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /^(www\.|m\.)?facebook\.com$/.test(url.hostname) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
export function parseFacebookPostPage(value: unknown, pageId: string, requireAuthor = false): FacebookPostPage {
  const body = record(value);
  if (!Array.isArray(body.results) || !("cursor" in body) || !(body.cursor === null || typeof body.cursor === "string")) throw new FacebookScraperError("payload");
  const posts = new Map<string, FacebookPublicPost>();
  for (const raw of body.results) {
    const row = record(raw);
    const url = publicUrl(row.url);
    const timestamp = typeof row.timestamp === "number" ? row.timestamp * 1000 : NaN;
    if (typeof row.post_id !== "string" || !row.post_id || !url || !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) throw new FacebookScraperError("payload");
    // A successful page from the wrong account must never attribute its posts.
    const author = row.author == null ? null : record(row.author);
    if (requireAuthor && author?.id == null) throw new FacebookScraperError("payload");
    if (author?.id != null && String(author.id) !== pageId) throw new FacebookScraperError("payload");
    const id = extractPostIdFromPermalink(url, "FACEBOOK") ?? row.post_id;
    const post: FacebookPublicPost = {
      id, sourceId: row.post_id, url, postedAt: new Date(timestamp),
      caption: typeof row.message === "string" ? row.message : null,
      thumbnail: typeof row.video_thumbnail === "string" ? row.video_thumbnail : typeof row.image === "string" ? row.image : null,
      mediaType: row.video ? "VIDEO" : Array.isArray(row.album_preview) ? "CAROUSEL" : row.image ? "IMAGE" : null,
      views: count(row.video_view_count), likes: count(row.reactions_count), comments: count(row.comments_count), shares: count(row.reshare_count),
    };
    const prior = posts.get(id);
    if (prior) for (const key of ["views", "likes", "comments", "shares"] as const) post[key] = prior[key] == null ? post[key] : post[key] == null ? prior[key] : Math.max(prior[key]!, post[key]!);
    posts.set(id, post);
  }
  return { posts: [...posts.values()], cursor: typeof body.cursor === "string" && body.cursor.length > 0 ? body.cursor : null };
}
export function facebookRetryDelay(raw: string | null, now: Date): number {
  const seconds = raw == null ? NaN : Number(raw);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : raw ? new Date(raw).getTime() - now.getTime() : NaN;
  return Number.isFinite(delay) ? Math.max(1000, delay) : 60_000;
}
const COOLDOWN_KEY = "scrape:facebook-scraper3:cooldown-until";
async function boundedRedis<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new FacebookScraperError("transient")), 2000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export type FacebookScraperOptions = { apiKey?: string; fetch?: typeof fetch; now?: () => Date; signal?: AbortSignal };
export function createFacebookResourceScraper(kind: "PAGE" | "PROFILE", options: FacebookScraperOptions = {}) {
  const resource = kind === "PROFILE" ? "profile" : "page";
  const idField = `${resource}_id`;
  const now = options.now ?? (() => new Date());
  const request = async (path: string, params: Record<string, string>): Promise<unknown> => {
    options.signal?.throwIfAborted();
    const key = options.apiKey ?? process.env.RAPIDAPI_KEY;
    if (!key) throw new FacebookScraperError("config");
    const occurredAt = now();
    // Provider-wide, across handles and worker restarts. Fail closed if the
    // rate-limit gate cannot be read; never spend requests to test a Redis outage.
    const redis = getPublisher();
    let cooldown: string | null;
    try { cooldown = await boundedRedis(redis.get(COOLDOWN_KEY)); }
    catch { throw new FacebookScraperError("transient"); }
    const wait = Number(cooldown) - occurredAt.getTime();
    if (wait > 0) throw new FacebookScraperError("rate-limit", wait);
    options.signal?.throwIfAborted();
    meterRapidApiRequest("rapidapi:facebook-scraper3");
    try {
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(`https://${FACEBOOK_SCRAPER_HOST}${path}?${new URLSearchParams(params)}`, {
          headers: { "X-RapidAPI-Key": key, "X-RapidAPI-Host": FACEBOOK_SCRAPER_HOST },
          signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), redirect: "error",
        });
      } catch { throw new FacebookScraperError("transient"); }
      captureRapidApiHeaders(FACEBOOK_SCRAPER_HOST, response.headers);
      if (response.status === 401 || response.status === 403) throw new FacebookScraperError("config", 6 * 60 * 60_000);
      if (response.status === 429) {
        const delay = facebookRetryDelay(response.headers.get("retry-after"), occurredAt);
        await boundedRedis(redis.set(COOLDOWN_KEY, String(occurredAt.getTime() + delay), "PX", Math.ceil(delay)));
        throw new FacebookScraperError("rate-limit", delay);
      }
      if (!response.ok) throw new FacebookScraperError(response.status >= 500 ? "transient" : "payload");
      try { return await response.json(); } catch { throw new FacebookScraperError("payload"); }
    } finally {
      await meterUsage({ attributionKey: "system:boosted-facebook", occurredAt, provider: "rapidapi:facebook-scraper3", operation: "scrape", unit: "call", quantity: 1 });
    }
  };
  return {
    async resolveAccount(handleOrUrl: string): Promise<string> {
      let url: string;
      try { url = facebookResolverUrl(handleOrUrl); } catch { throw new FacebookScraperError("payload"); }
      const body = record(await request(`/${resource}/${idField}`, { url }));
      if (typeof body[idField] !== "string" || !/^[A-Za-z0-9._:-]{1,256}$/.test(body[idField] as string)) throw new FacebookScraperError("payload");
      return body[idField] as string;
    },
    async posts(pageId: string, cursor: string | null, startDate?: string): Promise<FacebookPostPage> {
      const params: Record<string, string> = { [idField]: pageId };
      if (cursor) params.cursor = cursor;
      if (startDate) params.start_date = startDate;
      const page = parseFacebookPostPage(await request(`/${resource}/posts`, params), pageId, kind === "PROFILE");
      if (cursor && page.cursor === cursor) throw new FacebookScraperError("payload");
      return page;
    },
  };
}

/** Existing Page callers retain their contract and publishing remains elsewhere. */
export function createFacebookScraper(options: FacebookScraperOptions = {}) {
  const client = createFacebookResourceScraper("PAGE", options);
  return { resolvePage: client.resolveAccount, posts: client.posts };
}

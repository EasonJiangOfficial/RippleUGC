/**
 * Thin Apify HTTP client for the facebook-posts-scraper actor. HTTP-only, no DB
 * and no worker imports, so it can be unit-tested with a mocked axios (matching
 * the instagram-sync test idiom) and reused wherever needed.
 *
 * The Apify auth token is passed in the `Authorization` header only — never in
 * the url/query and never logged.
 */
import axios from "axios";
import {
  APIFY_FACEBOOK_POSTS_ACTOR_ID,
  type ApifyFacebookInput,
  type ApifyFacebookPost,
} from "./facebook-posts";
import {
  APIFY_INSTAGRAM_ACTOR_ID,
  APIFY_TIKTOK_ACTOR_ID,
  type ApifyInstagramInput,
  type ApifyInstagramPost,
  type ApifyTikTokInput,
  type ApifyTikTokPost,
} from "./social-posts";

const APIFY_BASE = "https://api.apify.com/v2";

export interface RunActorOptions {
  /** Max recent posts to pull per page url (caps actor cost + run time). */
  resultsLimit?: number;
  /** Server-side run cap in seconds; Apify returns HTTP 408 if exceeded. */
  timeoutSecs?: number;
  /** Only posts newer than this (ISO or relative like "30 days"). */
  onlyPostsNewerThan?: string;
}

export interface ApifyRunResult<TItem = ApifyFacebookPost> {
  ok: boolean;
  items: TItem[];
  /** HTTP status when the call failed (429 rate-limit, 408 timeout, 402 credit). */
  status?: number;
  error?: string;
}

/**
 * Run the facebook-posts-scraper actor synchronously against a batch of FB PAGE
 * urls and return its dataset items. Uses `run-sync-get-dataset-items` (one HTTP
 * round-trip that returns the items directly).
 *
 * NEVER throws: network / actor / rate-limit / timeout failures resolve to
 * `{ ok: false }` with the HTTP status when available, so one bad batch cannot
 * sink the whole refresh. The worker then skips DB writes for that batch,
 * preserving existing stored metrics (no-overwrite-on-failure).
 */
export async function runFacebookPostsScraper(
  token: string,
  pageUrls: string[],
  options: RunActorOptions = {},
): Promise<ApifyRunResult> {
  if (pageUrls.length === 0) return { ok: true, items: [] };

  const input: ApifyFacebookInput = {
    startUrls: pageUrls.map((url) => ({ url })),
    ...(options.resultsLimit ? { resultsLimit: options.resultsLimit } : {}),
    ...(options.onlyPostsNewerThan
      ? { onlyPostsNewerThan: options.onlyPostsNewerThan }
      : {}),
  };
  const timeoutSecs = options.timeoutSecs ?? 280;

  try {
    const res = await axios.post<ApifyFacebookPost[]>(
      `${APIFY_BASE}/acts/${APIFY_FACEBOOK_POSTS_ACTOR_ID}/run-sync-get-dataset-items`,
      input,
      {
        headers: { Authorization: `Bearer ${token}` },
        // Apify run-sync accepts a `timeout` (seconds) query param to cap the run.
        params: { timeout: timeoutSecs },
        // Client-side ceiling: a little above the server cap so the server's own
        // 408 wins the race instead of an ambiguous client abort.
        timeout: (timeoutSecs + 20) * 1000,
      },
    );
    const items = Array.isArray(res.data) ? res.data : [];
    return { ok: true, items };
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    return {
      ok: false,
      items: [],
      status,
      // err.message may include the url but NEVER the token (header-only auth).
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Generic `run-sync-get-dataset-items` call — the exact transport the Facebook
 * runner above uses, parameterised by actor id + input so Instagram and TikTok
 * do not each re-implement axios/auth/timeout/never-throw handling.
 *
 * NEVER throws: see runFacebookPostsScraper's contract. `{ ok: false }` means
 * the caller MUST NOT write anything — existing stored metrics are preserved.
 */
async function runActorSync<TItem>(
  actorId: string,
  token: string,
  input: unknown,
  timeoutSecs: number,
): Promise<ApifyRunResult<TItem>> {
  try {
    const res = await axios.post<TItem[]>(
      `${APIFY_BASE}/acts/${actorId}/run-sync-get-dataset-items`,
      input,
      {
        headers: { Authorization: `Bearer ${token}` },
        params: { timeout: timeoutSecs },
        timeout: (timeoutSecs + 20) * 1000,
      },
    );
    return { ok: true, items: Array.isArray(res.data) ? res.data : [] };
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    return {
      ok: false,
      items: [],
      status,
      // err.message may include the url but NEVER the token (header-only auth).
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Run apify/instagram-scraper against ONE Instagram PROFILE url and return its
 * most-recent posts. `resultsLimit` is a per-URL budget, but we still submit one
 * profile per run so a failure is attributable to a single account.
 */
export async function runInstagramScraper(
  token: string,
  profileUrls: string[],
  options: RunActorOptions = {},
): Promise<ApifyRunResult<ApifyInstagramPost>> {
  if (profileUrls.length === 0) return { ok: true, items: [] };
  const input: ApifyInstagramInput = {
    directUrls: profileUrls,
    resultsType: "posts",
    resultsLimit: options.resultsLimit ?? 50,
    ...(options.onlyPostsNewerThan
      ? { onlyPostsNewerThan: options.onlyPostsNewerThan }
      : {}),
    // Metadata we never read; off keeps the run cheap.
    addParentData: false,
  };
  return runActorSync<ApifyInstagramPost>(
    APIFY_INSTAGRAM_ACTOR_ID,
    token,
    input,
    options.timeoutSecs ?? 280,
  );
}

/**
 * Run clockworks/tiktok-scraper against ONE TikTok profile handle (no leading
 * `@`) and return its most-recent videos.
 */
export async function runTikTokScraper(
  token: string,
  profiles: string[],
  options: RunActorOptions = {},
): Promise<ApifyRunResult<ApifyTikTokPost>> {
  if (profiles.length === 0) return { ok: true, items: [] };
  const input: ApifyTikTokInput = {
    profiles,
    resultsPerPage: options.resultsLimit ?? 50,
    profileScrapeSections: ["videos"],
    profileSorting: "latest",
    // Pinned posts are old videos that would crowd out the recent cohort.
    excludePinnedPosts: true,
    ...(options.onlyPostsNewerThan
      ? { oldestPostDateUnified: options.onlyPostsNewerThan }
      : {}),
    // Every add-on below is billed extra and none of it is metrics.
    shouldDownloadVideos: false,
    shouldDownloadCovers: false,
    shouldDownloadAvatars: false,
    shouldDownloadSlideshowImages: false,
    shouldDownloadMusicCovers: false,
    scrapeRelatedVideos: false,
  };
  return runActorSync<ApifyTikTokPost>(
    APIFY_TIKTOK_ACTOR_ID,
    token,
    input,
    options.timeoutSecs ?? 280,
  );
}

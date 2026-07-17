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

const APIFY_BASE = "https://api.apify.com/v2";

export interface RunActorOptions {
  /** Max recent posts to pull per page url (caps actor cost + run time). */
  resultsLimit?: number;
  /** Server-side run cap in seconds; Apify returns HTTP 408 if exceeded. */
  timeoutSecs?: number;
  /** Only posts newer than this (ISO or relative like "30 days"). */
  onlyPostsNewerThan?: string;
}

export interface ApifyRunResult {
  ok: boolean;
  items: ApifyFacebookPost[];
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

/**
 * Guessed partner scrape contract. Isolated so a real API can replace this
 * file (and `parsePartnerAnalyticsResponse`) without touching the job.
 *
 * Callers: client.ts, partner-analytics-refresh.ts, their tests.
 * No data files. Envelope: { accounts: [{ platform, handle }] } →
 * { results: [{ handle, platform, unknown, posts: [{ url, id, views, likes, comments, postedAt }] }] }.
 * User: "Partner API shape may be a guess — isolate it."
 */
export interface PartnerAnalyticsAccountRequest {
  platform: string;
  handle: string;
}

export interface PartnerAnalyticsPost {
  url?: string | null;
  id?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  postedAt?: string | null;
}

export interface PartnerAnalyticsHandleResult {
  handle: string;
  platform?: string;
  unknown?: boolean;
  posts?: PartnerAnalyticsPost[];
}

export interface PartnerAnalyticsResponse {
  results: PartnerAnalyticsHandleResult[];
}

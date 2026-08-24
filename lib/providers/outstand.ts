/**
 * OUTSTAND — third-party publishing API at api.outstand.so.
 *
 * The Post for Me replacement. Same role as POST_FOR_ME: Outstand holds
 * approved Instagram / TikTok / YouTube / Facebook credentials of its own,
 * users connect their accounts through Outstand, and we publish + read back
 * through Outstand's REST API.
 *
 * Env vars:
 *   OUTSTAND_API_KEY   — Bearer key (required)
 *   OUTSTAND_API_BASE  — default https://api.outstand.so/v1
 *                        NOTE: the version segment is part of the BASE here
 *                        (unlike POST_FOR_ME_API_BASE, which is host-only).
 *
 * ── Observed against the LIVE API on 2026-08-19 (key from Railway env) ──
 * Everything below was measured, not read off a doc page:
 *
 *   GET /social-accounts                      → 200 {success,data:[],count,total,limit,offset}
 *   GET /posts?limit=5                        → 200 {success,posts:[],data:[],pagination:{limit,offset,total,count}}
 *   GET /posts?limit=101                      → 400 zod too_big  (limit is 1..100)
 *   GET /posts?limit=0                        → 400 zod too_small
 *   GET /posts/{unknown-id}                   → 500 OR 404, BY ID SHAPE (see
 *                                                getOutstandPostAnalytics for the
 *                                                measured table). `fake123` → 500
 *                                                {success:false,error:"Internal server error"};
 *                                                `aaaaa` → 404 {success:false,error:"Post not found"}.
 *   DELETE /posts/{unknown-id}                → 500 {success:false,error:"Internal server error"}   ← NOT a 404
 *   GET /social-accounts/{bad}/health         → 400 {success:false,error:"Invalid social account ID"}
 *   GET /social-accounts/{bad}/metrics        → 400 {success:false,error:"Invalid social account ID"}
 *   GET /posts?social_account_id={bad}        → 400 {success:false,error:"Invalid social account ID format"}
 *   Bearer <garbage>                          → 401 {error:"Invalid API key",details:"Invalid API key."}
 *   no Authorization header                   → 401 {error:"Missing or invalid Authorization header"}
 *   POST /posts, accounts:[]                  → 400 zod too_small on `accounts`
 *   POST /posts, no containers/content        → 400 zod custom "Either 'containers' or 'content' must be provided"
 *   POST /posts, media[0] without `filename`  → 400 zod invalid_type on containers.0.media.0.filename
 *   POST /posts, accounts:["<unknown>"]       → 400 {success:false,error:"No social accounts found matching
 *                                                   the provided account identifiers"}
 *
 * Two error envelopes exist and they are NOT the same shape:
 *   - business errors: { success:false, error: string }
 *   - body validation: { success:false, error: ZodIssue[], data: <echo of the body> }
 *   - auth errors:     { error: string, details?: string }   (no `success` key at all)
 * {@link outstandErrorMessage} flattens all three.
 *
 * ⚠ `media[].filename` is REQUIRED (the docs list it as optional-looking).
 * ⚠ Body (zod) validation runs BEFORE account resolution; account resolution
 *   runs BEFORE any scheduling-window check. A scheduledAt 90 days out passed
 *   zod cleanly, so the documented 30-day cap is enforced downstream, not in
 *   the request schema — see MAX_SCHEDULE_DAYS below.
 * ⚠ There were ZERO connected Outstand accounts at implementation time, so
 *   create/read-back/cancel of a REAL post could not be exercised end to end.
 *   The response parsing below is deliberately shape-tolerant for that reason.
 */
import axios, { isAxiosError } from "axios";
import type { ConnectedAccount, Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { highestTierReached } from "@/lib/milestones/select";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";
// Reused deliberately rather than cloned: `pfmRequest` / `isPfm429` /
// `isRetryablePfmError` are plain axios-status predicates with nothing
// PFM-specific in them, and `PfmPublishPendingError` is the token
// lib/posts/publish-error.ts already keys on to leave a target PUBLISHING
// instead of failing it. Reusing them means the worker's publish-failure
// classification works for OUTSTAND with no change at all.
import { pfmRequest } from "./pfm-request";
// The no-overwrite WRITE GUARD, reused rather than re-implemented. It already
// encodes the rule this integration lives or dies by: a metric column is
// written ONLY when we hold a usable POSITIVE number, so absent / null / NaN /
// negative / non-numeric / zero all mean "unknown" and leave the stored value
// alone. A second, subtly different guard here is exactly how a fabricated 0
// reaches viewCount and prices a creator's video at $0.
import {
  buildMetricsUpdate,
  clean,
  hasWritableMetrics,
  toCount,
  type MappedPostMetrics,
} from "@/lib/metrics/metrics-update";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { isPfm429 } from "./pfm-backoff";
import { PfmPublishPendingError } from "./pfm-errors";

const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BASE = "https://api.outstand.so/v1";

/**
 * Outstand refuses a `scheduledAt` more than 30 days out.
 *
 * DECISION — Ripple NEVER delegates scheduling to Outstand. Ripple's own
 * scheduler already holds a PostTarget until it is due and only then calls
 * `publish()`, so `publish()` submits with NO `scheduledAt` (= publish now)
 * and the cap is structurally unreachable on the normal path. That IS the
 * "hold, then submit later" behaviour, and it is what keeps a creator's
 * 3-months-out post from silently failing at publish time.
 *
 * {@link buildCreatePostBody} still hard-rejects an out-of-window date if a
 * caller ever passes one, so an out-of-range schedule fails LOUDLY at the
 * boundary instead of being accepted and dropped upstream.
 */
export const MAX_SCHEDULE_DAYS = 30;
const MAX_SCHEDULE_MS = MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000;

export function getApiBase(): string {
  return (process.env.OUTSTAND_API_BASE ?? DEFAULT_BASE).replace(/\/+$/, "");
}

function getApiKey(): string {
  const k = process.env.OUTSTAND_API_KEY;
  if (!k) {
    throw new Error(
      "OUTSTAND_API_KEY is missing. Set it in env to enable the Outstand provider",
    );
  }
  return k;
}

export function outstandHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getApiKey()}`,
    "Content-Type": "application/json",
  };
}

/** Ripple Platform → Outstand `network` slug. */
export function outstandNetwork(
  platform: Platform,
): "instagram" | "tiktok" | "youtube" | "facebook" {
  if (platform === "INSTAGRAM") return "instagram";
  if (platform === "TIKTOK") return "tiktok";
  if (platform === "YOUTUBE") return "youtube";
  if (platform === "FACEBOOK") return "facebook";
  throw new Error(`OUTSTAND does not support platform ${platform}`);
}

/**
 * `media[].filename` is REQUIRED by the create-post schema (verified live:
 * omitting it returns a zod invalid_type on containers.0.media.0.filename).
 * Derive it from the URL path; fall back to a generic name for a URL whose
 * last segment is empty or query-only.
 */
export function filenameFromUrl(url: string): string {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // Not an absolute URL — fall through and treat the whole string as a path.
    path = url.split("?")[0];
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  const cleaned = last.split("?")[0].trim();
  return cleaned.length > 0 ? cleaned : "video.mp4";
}

// ─── Response shapes ─────────────────────────────────────────────────────────

export type OutstandStatus = "pending" | "published" | "failed" | "deleted";

/** One per-account row of a post. Note: no account id is documented here, so
 *  {@link selectAccountResult} matches defensively. */
export interface OutstandSocialAccountResult {
  id?: string | null;
  network?: string | null;
  username?: string | null;
  status?: OutstandStatus | string | null;
  platformPostId?: string | null;
  error?: string | null;
  publishedAt?: string | null;
}

export interface OutstandPost {
  id: string;
  content?: string | null;
  scheduledAt?: string | null;
  createdAt?: string | null;
  socialAccounts?: OutstandSocialAccountResult[] | null;
}

/**
 * Unwrap a post out of whichever envelope the endpoint used. Observed live:
 * `GET /posts` returns BOTH `posts` and `data` at the top level, so single-post
 * responses are read tolerantly rather than assuming one key.
 */
export function unwrapPost(body: unknown): OutstandPost | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  for (const candidate of [b.post, b.data, b]) {
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as { id?: unknown }).id === "string"
    ) {
      return candidate as unknown as OutstandPost;
    }
  }
  return null;
}

/** Unwrap a post LIST. `GET /posts` returns `posts` and `data` (same rows). */
export function unwrapPostList(body: unknown): OutstandPost[] {
  if (!body || typeof body !== "object") return [];
  const b = body as Record<string, unknown>;
  const rows = Array.isArray(b.posts)
    ? b.posts
    : Array.isArray(b.data)
      ? b.data
      : [];
  return rows.filter(
    (r): r is OutstandPost =>
      !!r && typeof r === "object" && typeof (r as OutstandPost).id === "string",
  );
}

/**
 * Pick THIS account's row out of a post's `socialAccounts[]`.
 *
 * PARTIAL-FAILURE MAPPING. Outstand models one post fanned out to N accounts
 * with an independent status per account; Ripple models one PostTarget per
 * (ConnectedAccount, video) and calls `publish()` once per target. So Ripple
 * publishes with `accounts: [<one id>]` and this function reduces the response
 * back to that one target's outcome. A per-account `failed` becomes a failed
 * PostTarget and nothing else is touched — a sibling target on another account
 * is a separate call with its own row, so one account's rejection can never
 * fail another's.
 *
 * Matching is defensive because the per-account row is not documented to carry
 * the social-account id: exact id first, then network+username, and finally the
 * lone row when a single-account post returned exactly one.
 */
export function selectAccountResult(
  post: OutstandPost | null,
  account: { providerAccountId?: string | null; username?: string | null },
): OutstandSocialAccountResult | null {
  const rows = post?.socialAccounts ?? [];
  if (rows.length === 0) return null;
  const byId = rows.find(
    (r) => r.id && account.providerAccountId && r.id === account.providerAccountId,
  );
  if (byId) return byId;
  const byUsername = rows.find(
    (r) =>
      r.username &&
      account.username &&
      r.username.toLowerCase() === account.username.toLowerCase(),
  );
  if (byUsername) return byUsername;
  // Lone-row fallback, but ONLY when that row carries nothing to contradict
  // us. A single row that names a DIFFERENT account id or username is
  // someone else's post — attributing it here would file another creator's
  // video under this account during sync.
  if (rows.length !== 1) return null;
  const only = rows[0];
  if (only.id && account.providerAccountId && only.id !== account.providerAccountId) {
    return null;
  }
  if (
    only.username &&
    account.username &&
    only.username.toLowerCase() !== account.username.toLowerCase()
  ) {
    return null;
  }
  return only;
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/**
 * Flatten Outstand's three error envelopes into one readable line. Business
 * errors carry a string `error`; body-validation errors carry a ZodIssue[]
 * under the SAME key; auth errors carry `error` + `details` and no `success`.
 */
export function outstandErrorMessage(data: unknown): string {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object") return "Unknown Outstand error";
  const d = data as Record<string, unknown>;
  if (Array.isArray(d.error)) {
    return d.error
      .map((issue) => {
        const i = issue as { path?: unknown[]; message?: string };
        const path = Array.isArray(i.path) ? i.path.join(".") : "";
        return path ? `${path}: ${i.message ?? "invalid"}` : (i.message ?? "invalid");
      })
      .join("; ");
  }
  const base = typeof d.error === "string" ? d.error : JSON.stringify(d);
  const details = typeof d.details === "string" ? ` (${d.details})` : "";
  return `${base}${details}`;
}

function throwOutstandError(context: string, err: unknown): never {
  if (isAxiosError(err)) {
    const status = err.response?.status;
    throw new Error(
      `OUTSTAND ${context} ${status}: ${outstandErrorMessage(err.response?.data)}`,
      { cause: err },
    );
  }
  throw err;
}

// ─── Create-post body ────────────────────────────────────────────────────────

export interface CreatePostArgs {
  /** Outstand social-account ids. Ripple passes exactly one (see selectAccountResult). */
  accounts: string[];
  caption: string;
  /**
   * A PUBLIC video URL. Ripple passes its own CDN url (media.rippleugc.com,
   * from worker/index.ts `getPublicUrl`) straight through — see the media
   * decision on {@link publishOutstandPost}.
   */
  videoUrl: string;
  /** Omit to publish immediately. Beyond {@link MAX_SCHEDULE_DAYS} throws. */
  scheduledAt?: Date;
  now?: () => number;
}

export function buildCreatePostBody(args: CreatePostArgs): Record<string, unknown> {
  if (args.accounts.length === 0) {
    throw new Error("OUTSTAND create post requires at least one account");
  }
  const body: Record<string, unknown> = {
    containers: [
      {
        content: args.caption,
        media: [
          {
            url: args.videoUrl,
            // REQUIRED — verified live, see the header block.
            filename: filenameFromUrl(args.videoUrl),
          },
        ],
      },
    ],
    accounts: args.accounts,
  };
  if (args.scheduledAt) {
    const now = (args.now ?? Date.now)();
    const deltaMs = args.scheduledAt.getTime() - now;
    if (deltaMs > MAX_SCHEDULE_MS) {
      // Refuse rather than truncate. Ripple's own scheduler holds the target
      // and calls publish() when it is due; handing Outstand a date it will
      // reject is exactly the silent publish-time failure being fixed.
      throw new Error(
        `OUTSTAND accepts a schedule at most ${MAX_SCHEDULE_DAYS} days out; ` +
          `${args.scheduledAt.toISOString()} is further than that. Hold the post in ` +
          `Ripple's scheduler and submit it when it is within the window.`,
      );
    }
    body.scheduledAt = args.scheduledAt.toISOString();
  }
  return body;
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

export async function createOutstandPost(args: CreatePostArgs): Promise<OutstandPost> {
  const body = buildCreatePostBody(args);
  // Create is NON-IDEMPOTENT (no server-side dedupe key exists on this API),
  // so only a 429 retries — same reasoning as the PFM create path: a 429 means
  // the request was rejected outright, while a 5xx/timeout is ambiguous.
  let res;
  try {
    res = await pfmRequest(
      () =>
        axios.post<unknown>(`${getApiBase()}/posts`, body, {
          headers: outstandHeaders(),
          timeout: REQUEST_TIMEOUT_MS,
        }),
      { shouldRetry: isPfm429 },
    );
  } catch (err) {
    throwOutstandError("create post", err);
  }
  const post = unwrapPost(res.data);
  if (!post) {
    throw new Error(
      `OUTSTAND create post returned no post id: ${JSON.stringify(res.data)}`,
    );
  }
  return post;
}

export async function fetchOutstandPost(postId: string): Promise<OutstandPost | null> {
  try {
    const res = await axios.get<unknown>(
      `${getApiBase()}/posts/${encodeURIComponent(postId)}`,
      { headers: outstandHeaders(), timeout: REQUEST_TIMEOUT_MS },
    );
    return unwrapPost(res.data);
  } catch (err) {
    throwOutstandError("get post", err);
  }
}

/** Remove a pending post. Verified live: an unknown id answers 500, not 404. */
export async function cancelOutstandPost(postId: string): Promise<void> {
  try {
    await axios.delete(`${getApiBase()}/posts/${encodeURIComponent(postId)}`, {
      headers: outstandHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
    });
  } catch (err) {
    throwOutstandError("cancel post", err);
  }
}

export interface OutstandSocialAccount {
  id: string;
  network?: string | null;
  username?: string | null;
  nickname?: string | null;
}

export async function listOutstandAccounts(): Promise<OutstandSocialAccount[]> {
  try {
    const res = await pfmRequest(() =>
      axios.get<{ data?: OutstandSocialAccount[] }>(
        `${getApiBase()}/social-accounts`,
        { headers: outstandHeaders(), timeout: REQUEST_TIMEOUT_MS },
      ),
    );
    return res.data?.data ?? [];
  } catch (err) {
    throwOutstandError("list social-accounts", err);
  }
}

/**
 * Every post Outstand holds for one account, newest page first. `limit` is
 * clamped to the verified 1..100 range; pagination is offset-based.
 */
export async function listOutstandPostsForAccount(
  providerAccountId: string,
  maxPages = 10,
): Promise<OutstandPost[]> {
  const LIMIT = 100;
  const out: OutstandPost[] = [];
  for (let page = 0; page < maxPages; page++) {
    let res;
    try {
      res = await pfmRequest(() =>
        axios.get<unknown>(`${getApiBase()}/posts`, {
          headers: outstandHeaders(),
          timeout: REQUEST_TIMEOUT_MS,
          params: {
            social_account_id: providerAccountId,
            limit: LIMIT,
            offset: page * LIMIT,
          },
        }),
      );
    } catch (err) {
      throwOutstandError("list posts", err);
    }
    const rows = unwrapPostList(res.data);
    out.push(...rows);
    if (rows.length < LIMIT) break;
  }
  return out;
}

// ─── Per-post analytics ──────────────────────────────────────────────────────

/**
 * Maximum `GET /posts/{id}/analytics` calls one `syncPosts` run may make.
 *
 * Analytics is PER POST — there is no batch form (verified live: `include=`,
 * `expand=`, `with_analytics=` on `GET /posts` are ignored, `/posts/bulk/
 * analytics` and `/analytics/posts` do not exist). `syncPosts` walks up to 10
 * pages of 100, so an unbounded 1:1 fan-out is up to 1000 extra requests per
 * account per cron tick. Published rows are read NEWEST FIRST and the tail is
 * SKIPPED AND LOGGED rather than silently truncated: a post's counts move most
 * in its first days, and an older row keeps its last real value untouched
 * (never zeroed) because the write guard below only ever writes positives.
 *
 * ponytail: a flat per-run cap, not a per-post staleness scheduler. Raise it,
 * or select by oldest `viewsSyncedAt`, if accounts routinely exceed it.
 */
export const MAX_ANALYTICS_CALLS_PER_SYNC = 200;

/**
 * How far back the RECURRING refresh re-fetches.
 *
 * Owner, 2026-08-20: "on connecting an account with outstand ... sync all posts
 * ever, then for refreshing views and stuff it would just do in the last 14
 * days". So the two jobs have deliberately different scopes:
 *
 *   CONNECT / import ingest → `recentDays: null` → the WHOLE back catalogue.
 *   Recurring refresh       → this 14-day bound (the default).
 *
 * THIS BOUNDS WHAT IS RE-FETCHED, NOT WHAT EXISTS. Every write below is an
 * upsert on `connectedAccountId_platformPostId` and nothing here reconciles by
 * absence, so a post older than the window keeps its row and its last real
 * view count — it simply stops being re-polled. That is the point: a three-
 * month-old post's counts have stopped moving, and spending an analytics call
 * on it is what pushed a 191-post account past the request ceiling.
 */
export const REFRESH_WINDOW_DAYS = 14;

/**
 * `SyncOptions` plus the Outstand-only history bound.
 *
 * `recentDays` is deliberately tri-state:
 *   undefined → the {@link REFRESH_WINDOW_DAYS} default (the recurring cron,
 *               which reaches this method through the generic
 *               `syncAccountPosts` seam and cannot pass a provider-specific
 *               option);
 *   a number  → that many days;
 *   null      → UNBOUNDED, the full back catalogue. Only the two connect-time
 *               paths pass this (the OAuth callback and the import webhook).
 */
export interface OutstandSyncOptions extends SyncOptions {
  recentDays?: number | null;
}

/**
 * `GET /v1/posts/{id}/analytics` — Outstand's per-post metrics read.
 *
 * ── Observed against the LIVE API on 2026-08-19 ──
 *   GET /posts/aaaaa/analytics       → 404 {"success":false,"error":"Post not found"}
 *   GET /posts/i5zVA/analytics       → 404 {"success":false,"error":"Post not found"}
 *   GET /posts/12345/analytics       → 404 {"success":false,"error":"Post not found"}
 *   GET /posts/abcdefghij/analytics  → 404 {"success":false,"error":"Post not found"}
 *   GET /posts/fake123/analytics     → 500 {"success":false,"error":"Internal server error"}
 *   GET /posts/fake123/nonsenseroute → 404 text/plain "404 Not Found"  ← route absent
 *
 * THE ROUTE IS REAL. A route that does not exist answers with a PLAIN-TEXT
 * `404 Not Found`; this one answers with the API's JSON envelope, so an earlier
 * conclusion that "Outstand has no per-post metrics" was wrong.
 *
 * ⚠ REFINEMENT to the module header's "unknown id returns 500, NOT a 404":
 * that generalised from the single probe id `fake123`. An unknown id actually
 * returns **either** a clean JSON 404 "Post not found" **or** a 500, and which
 * one depends on the id's shape, not on whether the post exists. Measured the
 * same day, on the two routes, with the same ids:
 *
 *   id            GET /posts/{id}   GET /posts/{id}/analytics
 *   aaaaa         404               404
 *   12345         404               404
 *   abcdefghij    500               404      ← the two routes DISAGREE
 *   fake123       500               500
 *
 * So a 500 is genuinely ambiguous ("unknown id" vs "server unwell") and a 404
 * is NOT a reliable "this post is gone" signal either. Both are handled here
 * and NEITHER writes a metric, which is what makes the ambiguity harmless on
 * this path. It also means lib/providers/outstand-reconcile.ts is right to keep
 * its {@link OUTSTAND_ABANDON_MS} 24h ceiling rather than treating any single
 * status as terminal — that policy is unchanged by this work.
 *
 * ⚠ THE 200 BODY IS UNOBSERVED. `GET /posts` returns zero rows for this org
 * (we have never published through Outstand), and `/posts` only ever lists
 * posts CREATED THROUGH Outstand, so no real published post exists to read. The
 * parsing in {@link mapOutstandAnalytics} is therefore deliberately
 * shape-tolerant and, critically, FAIL-CLOSED: a field it does not recognise
 * is "unknown" and is never written, so a wrong guess costs a missed refresh,
 * never a fabricated number.
 *
 * Returns the raw payload, or `null` when Outstand answered that the post is
 * unknown (404). Any other failure throws.
 */
export async function getOutstandPostAnalytics(
  postId: string,
): Promise<unknown | null> {
  try {
    const res = await pfmRequest(() =>
      axios.get<unknown>(
        `${getApiBase()}/posts/${encodeURIComponent(postId)}/analytics`,
        { headers: outstandHeaders(), timeout: REQUEST_TIMEOUT_MS },
      ),
    );
    return res.data ?? null;
  } catch (err) {
    if (isAxiosError(err) && err.response?.status === 404) return null;
    throwOutstandError("get post analytics", err);
  }
}

/**
 * Map an analytics payload onto our PlatformPost metric columns.
 *
 * FIELD VOCABULARY — taken from the one Outstand metrics endpoint that DOES
 * return live data for this org, `GET /social-accounts/{id}/metrics`, observed
 * 2026-08-19:
 *   data.engagement = { views, likes, comments, shares, saves, reach,
 *                       accounts_engaged, total_interactions, replies,
 *                       profile_links_taps }
 *   data.platform_specific = { ...network-unique fields }
 * so `views`/`likes`/`comments`/`shares` are Outstand's names, and `engagement`
 * is a real nesting level this API uses. Both the nested and flat shapes are
 * accepted rather than guessing which one the per-post route picks.
 *
 * `viewCount` ← `views`, NOT `impressions` and NOT `reach`.
 * On that live account `views` (331,965) and `reach` (206,148) are DISTINCT
 * fields, so they are not aliases and the choice is load-bearing. Ripple's
 * existing writers store PLAYS semantics — `lib/sync/instagram-sync.ts` stores
 * what the IG Graph API calls `views` (plays of the reel) and TikTok stores
 * `playCount` — and `views` is the only Outstand field with those semantics.
 * `reach`/`impressions` count PEOPLE and DELIVERIES respectively; either one
 * would silently redefine what 263 view-priced campaigns pay per view. They are
 * therefore NOT accepted as fallbacks: a missing `views` stays unknown.
 *
 * ── THE DOCUMENTED PER-POST SHAPE (www.outstand.so/docs/get-post-analytics,
 *    read 2026-08-23) ───────────────────────────────────────────────────────
 * The shapes above were inferred from the ACCOUNT-level route because the
 * per-post 200 body had never been observed. The published schema for
 * `GET /posts/{id}/analytics` is neither of them — it fans out PER ACCOUNT:
 *
 *   { success, post: {...},
 *     metrics_by_account: [
 *       { social_account: { id, network, ... },
 *         platform_post_id, platform_post_url, published_at,
 *         metrics: { likes, comments, shares, views, impressions, reach,
 *                    engagement_rate, ... , platform_specific: {...} },
 *         metrics_error: { code, message } } ],
 *     aggregated_metrics: { total_views, total_likes, ... } }
 *
 * Read literally, the old parser found NOTHING in that body — no `data`, no
 * `engagement`, no top-level `views` — so it returned all-`undefined` and the
 * ingest wrote nothing at all, on every platform. Fail-closed, so it never
 * fabricated a number; but it also never delivered one, which for FACEBOOK
 * means the metric goes dark, because #1381 deleted the Apify job and there is
 * no `lib/sync/facebook-sync.ts` fallback the way Instagram, TikTok and
 * YouTube each have one.
 *
 * So `metrics_by_account` is tried FIRST, and the older shapes are kept as
 * fallbacks rather than replaced — the account-level body they describe was
 * really observed, and a schema page is documentation, not a measurement.
 *
 * SELECTING THE RIGHT ROW. One Outstand post may publish to several accounts,
 * and each row is a DIFFERENT account's numbers. `platformPostId` (our
 * `PlatformPost.platformPostId`, which the sync already holds) picks the row
 * that belongs to the account being written. No caller id and exactly one row
 * → that row; anything ambiguous → nothing, because writing another account's
 * view count onto this creator's post is worse than writing none.
 *
 * `aggregated_metrics` is deliberately NOT used as a fallback: it sums every
 * account on the post, so on a multi-account post it would over-count, and on
 * a single-account post it adds nothing the row does not already carry.
 *
 * `metrics_error` is per-account here (not payload-level), and a row carrying
 * one — `token_expired` and friends — has numbers that are not real readings,
 * so that row is refused whole.
 *
 * Every value goes through `toCount`, so null / NaN / negative / non-numeric /
 * absent all become `undefined` = "unknown", and `buildMetricsUpdate` then
 * writes only positives. A partial payload writes exactly the fields that
 * really arrived.
 *
 * ⚠ FACEBOOK, post-15-June-2026: Meta deleted `post_impressions` and friends
 * and Outstand now sources `impressions`/`reach` from Meta's new media-view
 * metrics (docs/known-issues/facebook-insights-deprecation). That does NOT
 * change anything here — `views` is still the field we read and still the only
 * one with PLAYS semantics, and `impressions`/`reach` remain refused.
 */
export function mapOutstandAnalytics(
  body: unknown,
  platformPostId?: string,
): MappedPostMetrics {
  const none: MappedPostMetrics = { candidateIds: [] };
  if (!body || typeof body !== "object") return none;
  const b = body as Record<string, unknown>;

  // `success:false` is an error envelope, never metrics.
  if (b.success === false) return none;

  // ── The documented per-post shape, tried first ────────────────────────────
  const rows = Array.isArray(b.metrics_by_account) ? b.metrics_by_account : null;
  if (rows) {
    const objs = rows.filter(
      (r): r is Record<string, unknown> => !!r && typeof r === "object",
    );
    const wanted = clean(platformPostId);
    const matches = wanted
      ? objs.filter((r) => clean(r.platform_post_id) === wanted)
      : objs;
    // Exactly one row may speak for this post. Zero (no such account on the
    // payload) or several (an id we cannot disambiguate) both mean "unknown".
    if (matches.length !== 1) return none;
    const row = matches[0];
    if (row.metrics_error != null) return none;
    const m =
      row.metrics && typeof row.metrics === "object"
        ? (row.metrics as Record<string, unknown>)
        : null;
    if (!m) return none;
    return {
      candidateIds: [],
      viewCount: toCount(m.views),
      likeCount: toCount(m.likes),
      commentCount: toCount(m.comments),
      shareCount: toCount(m.shares),
    };
  }

  const outer =
    b.data && typeof b.data === "object"
      ? (b.data as Record<string, unknown>)
      : b;
  // Outstand's account-level route nests the counters under `engagement`.
  // Accept that level and the flat one; prefer whichever actually has them.
  const nested =
    outer.engagement && typeof outer.engagement === "object"
      ? (outer.engagement as Record<string, unknown>)
      : null;

  // A payload-level `metrics_error` means the numbers beside it are not real
  // readings. Refuse the WHOLE payload rather than half-trusting it.
  if (outer.metrics_error != null || (nested && nested.metrics_error != null)) {
    return none;
  }

  const pick = (key: string): unknown =>
    nested && nested[key] !== undefined ? nested[key] : outer[key];

  return {
    candidateIds: [],
    viewCount: toCount(pick("views")),
    likeCount: toCount(pick("likes")),
    commentCount: toCount(pick("comments")),
    shareCount: toCount(pick("shares")),
  };
}

// ─── Publish ─────────────────────────────────────────────────────────────────

export type OutstandPublishStatus =
  | { status: "pending" }
  | { status: "published"; platformPostId: string }
  | { status: "failed"; error: string };

/** Reduce one post + our account down to a publish outcome. */
export function readPublishStatus(
  post: OutstandPost | null,
  account: { providerAccountId?: string | null; username?: string | null },
): OutstandPublishStatus {
  const row = selectAccountResult(post, account);
  if (!row) return { status: "pending" };
  if (row.status === "published" && row.platformPostId) {
    return { status: "published", platformPostId: row.platformPostId };
  }
  if (row.status === "failed" || row.status === "deleted") {
    return {
      status: "failed",
      error: row.error?.trim() || `Outstand reported status "${row.status}"`,
    };
  }
  // "pending", an unknown status, or "published" with no platformPostId yet.
  return { status: "pending" };
}

/** One-shot status read for the reconciliation cron / retry adoption. */
export async function getOutstandPublishStatus(
  postId: string,
  account: { providerAccountId?: string | null; username?: string | null },
): Promise<OutstandPublishStatus> {
  const post = await pfmRequest(() => fetchOutstandPost(postId));
  return readPublishStatus(post, account);
}

const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 60; // 5 minutes, matching the PFM poller

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollOutstandPublish(
  postId: string,
  account: ConnectedAccount,
): Promise<string> {
  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);
    let post: OutstandPost | null;
    try {
      post = await fetchOutstandPost(postId);
    } catch (err) {
      // The POST already succeeded, so the post EXISTS upstream. A transient
      // read failure must never turn an accepted post into FAILED — the 5s
      // cadence is the backoff. Note the verified quirk: this API answers an
      // unknown post id with 500, so a 500 here is genuinely ambiguous and is
      // treated as "keep polling" rather than "gone".
      if (isAxiosError(err) || (err as Error)?.cause) continue;
      throw err;
    }
    const status = readPublishStatus(post, account);
    if (status.status === "published") return status.platformPostId;
    if (status.status === "failed") {
      throw new Error(`OUTSTAND publish failed: ${status.error}`);
    }
  }
  const last = await fetchOutstandPost(postId).catch(() => null);
  const lastStatus = readPublishStatus(last, account);
  throw new PfmPublishPendingError(
    `OUTSTAND publish ${postId} did not complete within timeout; last status: ${lastStatus.status}`,
  );
}

/**
 * MEDIA DECISION — Ripple passes its OWN public CDN url straight through in
 * `media[].url` and does NOT use Outstand's 3-step upload handshake.
 *
 * Why: `worker/index.ts` already resolves the publish video to a public
 * `media.rippleugc.com` url via `getPublicUrl()`, the create-post schema
 * accepts an arbitrary `url` (verified live — a media.rippleugc.com url passed
 * body validation cleanly and the ONLY complaint was the unrelated `accounts`
 * field), and POST_FOR_ME has shipped on exactly this pass-through model. The
 * upload path would add three network round trips per post, a second copy of
 * every video, and a 60-DAY EXPIRY on Outstand's copy — a real liability for a
 * platform that shows a creator's back catalogue.
 *
 * ponytail: the pass-through is unverified END TO END because there were zero
 * connected Outstand accounts to publish through. If Outstand turns out to
 * reject or fail to fetch third-party urls at publish time, the upgrade path is
 * the documented handshake (POST /media/upload → PUT upload_url → POST
 * /media/{id}/confirm) behind this same function; the /media/upload leg is
 * already confirmed working (returns an R2 presigned url, expires_in 3600).
 */
export async function publishOutstandPost(
  account: ConnectedAccount,
  options: PublishOptions,
): Promise<PublishResult> {
  const providerAccountId = account.providerAccountId;
  if (!providerAccountId) {
    throw new Error(
      `ConnectedAccount ${account.id} has no providerAccountId. Reconnect via Outstand`,
    );
  }
  // No scheduledAt: Ripple's scheduler already waited until this post is due,
  // so Outstand publishes immediately and the 30-day cap never applies.
  const post = await createOutstandPost({
    accounts: [providerAccountId],
    caption: options.caption,
    videoUrl: options.videoUrl,
  });
  await options.onProviderPostCreated?.(post.id);

  // A create response that ALREADY carries a terminal per-account status
  // settles without a single poll.
  const immediate = readPublishStatus(post, account);
  if (immediate.status === "published") {
    return { platformPostId: immediate.platformPostId, providerPostId: post.id };
  }
  if (immediate.status === "failed") {
    throw new Error(`OUTSTAND publish failed: ${immediate.error}`);
  }
  const platformPostId = await pollOutstandPublish(post.id, account);
  return { platformPostId, providerPostId: post.id };
}

// ─── Provider ────────────────────────────────────────────────────────────────

export const outstandProvider: PostingProvider = {
  name: "OUTSTAND",

  supportsPlatform(platform: Platform): boolean {
    return (
      platform === "INSTAGRAM" ||
      platform === "TIKTOK" ||
      platform === "YOUTUBE" ||
      platform === "FACEBOOK"
    );
  },

  async buildAuthRedirectUrl(): Promise<string> {
    // Owned by the OAuth-connect lane, not this module. Throwing beats
    // returning a plausible-looking wrong URL: a connect flow that silently
    // lands nowhere is far worse to debug than a named gap.
    throw new Error(
      "OUTSTAND buildAuthRedirectUrl is not implemented in the provider module. Outstand account connection is handled by the OAuth connect route.",
    );
  },

  publish: publishOutstandPost,

  /**
   * Read back the posts Outstand holds for this account and upsert the
   * PUBLISHED ones as PlatformPost rows.
   *
   * ⚠ SCOPE: Outstand's `GET /posts` returns only posts CREATED THROUGH
   * OUTSTAND. There is no native-feed permission equivalent to PFM's
   * `permissions:["feeds"]`, so this sync sees Ripple-published posts only.
   *
   * METRICS — corrected 2026-08-19. An earlier revision of this comment claimed
   * there were "no per-post metrics anywhere on the API". That was WRONG:
   * `GET /posts/{id}/analytics` exists (see {@link getOutstandPostAnalytics}
   * for the live probes that prove the route is real). This sync now reads it
   * per published post and writes view / like / comment / share counts.
   *
   * It writes them through {@link buildMetricsUpdate}, the SAME guard the Apify
   * jobs use, so the property that made the metric-less version safe still
   * holds exactly: a field is written ONLY when a usable POSITIVE number came
   * back. An absent, null, `metrics_error`, NaN, negative or zero reading is
   * "unknown" and the stored value is left untouched. A failed analytics read
   * never fails the row and never mass-fails the run — identity fields still
   * settle and the metric columns simply keep their last real values.
   */
  /**
   * Interface-facing sync. The `PostingProvider` seam only knows `SyncOptions`,
   * so the recurring refresh (which reaches us through `syncAccountPosts` in
   * lib/providers/index.ts) lands here and gets the 14-day default. The two
   * full-history callers — the OAuth callback and the import webhook — call
   * {@link syncOutstandPosts} directly so they can pass `recentDays: null`.
   */
  async syncPosts(
    account: ConnectedAccount,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    return syncOutstandPosts(account, options);
  },
};


/**
 * The real Outstand sync. Exported so the connect-time and import-webhook
 * paths can ask for the FULL back catalogue (`recentDays: null`) — something the
 * provider-agnostic `SyncOptions` seam cannot express. There is still exactly
 * ONE ingest path into `PlatformPost`: this function.
 */
export async function syncOutstandPosts(
  account: ConnectedAccount,
  options: OutstandSyncOptions = {},
): Promise<SyncResult> {
    const providerAccountId = account.providerAccountId;
    if (!providerAccountId) {
      console.warn(
        `[OUTSTAND sync] account ${account.id} has no providerAccountId — skipping`,
      );
      return { synced: 0, errors: 0 };
    }

    let posts: OutstandPost[];
    try {
      posts = await listOutstandPostsForAccount(providerAccountId);
    } catch (err) {
      console.error(
        `[OUTSTAND sync] account ${account.id} list failed:`,
        err instanceof Error ? err.message : err,
      );
      return { synced: 0, errors: 1 };
    }

    const { campaignViewFreezeDays: _freeze, ...paySnapshot } =
      (await loadCampaignPaySnapshot(account.id)) ?? {};
    const mediaType =
      account.platform === "INSTAGRAM" || account.platform === "FACEBOOK"
        ? "REEL"
        : "VIDEO";

    // Published rows only, NEWEST FIRST — the analytics fan-out is capped, so
    // the calls we do spend go to the posts whose counts are still moving.
    const publishable = posts
      .map((post) => {
        const row = selectAccountResult(post, account);
        if (!row || row.status !== "published" || !row.platformPostId) return null;
        return {
          post,
          platformPostId: row.platformPostId,
          postedAt: row.publishedAt ? new Date(row.publishedAt) : new Date(),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());

    // THE 14-DAY REFRESH BOUND. Drops nothing from the database — it only
    // decides which posts are re-fetched this run. Rows outside the window are
    // left exactly as they are (no upsert, so no write, so no chance of a
    // fabricated zero landing on a post whose counts we did not read).
    const recentDays =
      options.recentDays === undefined ? REFRESH_WINDOW_DAYS : options.recentDays;
    const cutoff =
      recentDays == null
        ? null
        : new Date(Date.now() - recentDays * 24 * 60 * 60 * 1000);
    const selected = cutoff
      ? publishable.filter((r) => r.postedAt.getTime() >= cutoff.getTime())
      : publishable;
    if (cutoff && selected.length < publishable.length) {
      console.log(
        `[OUTSTAND sync] account=${account.id} refreshing the ` +
          `${selected.length} post(s) published in the last ${recentDays}d; ` +
          `${publishable.length - selected.length} older post(s) keep their ` +
          `stored rows and metrics untouched (bounded re-fetch, not a delete)`,
      );
    }

    const analyticsBudget = Math.min(
      selected.length,
      MAX_ANALYTICS_CALLS_PER_SYNC,
    );
    if (selected.length > analyticsBudget) {
      console.log(
        `[OUTSTAND sync] account=${account.id} analytics capped at ` +
          `${analyticsBudget}/${selected.length} posts — the ` +
          `${selected.length - analyticsBudget} oldest keep their stored ` +
          `metrics this tick (no write, never zeroed)`,
      );
    }

    let synced = 0;
    let errors = 0;
    let metricsWritten = 0;
    let analyticsFailures = 0;
    // Outage breaker. A 404 is swallowed as `null` rather than thrown, so a run
    // of THROWN reads is Outstand answering 500 over and over — either it is
    // unwell or these ids are ones it chokes on. Both cases mean the remaining
    // budget would be spent on doomed calls, so stop asking. Nothing is lost
    // either way: a skipped read writes no metric, and identity fields still
    // settle below for every post.
    let consecutiveAnalyticsFailures = 0;
    const ANALYTICS_OUTAGE_STREAK = 5;
    let analyticsDisabled = false;

    for (let i = 0; i < selected.length; i++) {
      const { post, platformPostId, postedAt } = selected[i];
      try {
        // ── Metrics read ──────────────────────────────────────────────────
        // Isolated from the row write on purpose: an analytics failure must
        // degrade to "no metrics this tick", never to a failed row. That is
        // what stops a provider-wide 500 from mass-failing the account.
        let metrics: MappedPostMetrics = { candidateIds: [] };
        if (i < analyticsBudget && !analyticsDisabled) {
          try {
            // `platformPostId` picks THIS account's row out of the documented
            // per-account fan-out — see mapOutstandAnalytics.
            metrics = mapOutstandAnalytics(
              await getOutstandPostAnalytics(post.id),
              platformPostId,
            );
            consecutiveAnalyticsFailures = 0;
          } catch (err) {
            analyticsFailures++;
            consecutiveAnalyticsFailures++;
            console.warn(
              `[OUTSTAND sync] analytics read failed for post ${post.id}:`,
              err instanceof Error ? err.message : err,
            );
            if (consecutiveAnalyticsFailures >= ANALYTICS_OUTAGE_STREAK) {
              analyticsDisabled = true;
              console.warn(
                `[OUTSTAND sync] account=${account.id} ${ANALYTICS_OUTAGE_STREAK} ` +
                  `consecutive analytics failures — treating as an Outstand ` +
                  `outage and skipping analytics for the rest of this run. No ` +
                  `metric column is written or cleared.`,
              );
            }
          }
        }
        // THE GUARD. Only positives survive; `{}` means nothing usable came
        // back and no metric write happens at all.
        const metricsUpdate = buildMetricsUpdate(metrics);

        const saved = await prisma.platformPost.upsert({
          where: {
            connectedAccountId_platformPostId: {
              connectedAccountId: account.id,
              platformPostId,
            },
          },
          create: {
            connectedAccountId: account.id,
            platformPostId,
            platform: account.platform,
            caption: post.content ?? null,
            mediaType,
            postedAt,
            // Seed the milestone marker at the tier this post is ALREADY at, so
            // the congrats cron emails future growth rather than re-announcing
            // history. Falls back to 0 when no view count arrived — identical
            // to the previous behaviour.
            milestoneEmailedViews: highestTierReached(metricsUpdate.viewCount ?? 0),
            ...paySnapshot,
          },
          update: {
            caption: post.content ?? null,
            mediaType,
            postedAt,
          },
        });
        synced++;

        // Metric columns are written SEPARATELY from the upsert, through a
        // guarded updateMany, matching worker/social-metrics-refresh.ts: the
        // pay-relevant flags are re-asserted AT WRITE time so a concurrent
        // freeze / earnings-exclude / mark-irrelevant wins the race. Skipped
        // entirely when there is nothing usable to write, so an empty payload
        // costs no DB round trip and can never touch a column.
        if (hasWritableMetrics(metricsUpdate)) {
          const written = await prisma.platformPost.updateMany({
            where: {
              id: saved.id,
              viewsFrozen: false,
              excludeFromEarnings: false,
              markedIrrelevantAt: null,
            },
            data: metricsUpdate,
          });
          if (written.count === 1) {
            metricsWritten++;
            // View-history heartbeat, only when a REAL view count landed.
            if (metricsUpdate.viewCount !== undefined) {
              await appendViewSnapshot(saved.id, {
                views: metricsUpdate.viewCount,
                likes: metricsUpdate.likeCount,
                comments: metricsUpdate.commentCount,
              });
            }
          }
        }
      } catch (err) {
        console.error(
          `[OUTSTAND sync] error on post ${post.id}:`,
          err instanceof Error ? err.message : err,
        );
        errors++;
      }
    }
    console.log(
      `[OUTSTAND sync] account=${account.id} synced=${synced} ` +
        `metricsWritten=${metricsWritten} analyticsFailures=${analyticsFailures} ` +
        `errors=${errors}`,
    );
    return { synced, errors };
  }

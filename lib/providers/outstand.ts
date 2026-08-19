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
 *   GET /posts/{unknown-id}                   → 500 {success:false,error:"Internal server error"}   ← NOT a 404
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

function getApiBase(): string {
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

function outstandHeaders(): Record<string, string> {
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
   * ⚠ SCOPE, and it is smaller than POST_FOR_ME's sync on purpose: Outstand's
   * `GET /posts` returns only posts CREATED THROUGH OUTSTAND. There is no
   * native-feed permission equivalent to PFM's `permissions:["feeds"]`, and no
   * per-post metrics anywhere on the API (`/social-accounts/{id}/metrics` is
   * per ACCOUNT). So this sync settles platformPostId / postedAt / caption and
   * CANNOT supply view, like, comment, share or save counts. Existing metric
   * columns are never written here, so a value another ingest path wrote is
   * never clobbered with a zero.
   */
  async syncPosts(
    account: ConnectedAccount,
    _options: SyncOptions = {},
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

    let synced = 0;
    let errors = 0;
    for (const post of posts) {
      const row = selectAccountResult(post, account);
      if (!row) continue;
      if (row.status !== "published" || !row.platformPostId) continue;
      try {
        const postedAt = row.publishedAt ? new Date(row.publishedAt) : new Date();
        await prisma.platformPost.upsert({
          where: {
            connectedAccountId_platformPostId: {
              connectedAccountId: account.id,
              platformPostId: row.platformPostId,
            },
          },
          create: {
            connectedAccountId: account.id,
            platformPostId: row.platformPostId,
            platform: account.platform,
            caption: post.content ?? null,
            mediaType,
            postedAt,
            // Outstand exposes no per-post view data, so viewsSyncedAt stays
            // NULL (never "freshly synced") and the milestone marker seeds at
            // 0 views — a later real metrics pass then emails genuine growth.
            milestoneEmailedViews: highestTierReached(0),
            ...paySnapshot,
          },
          update: {
            caption: post.content ?? null,
            mediaType,
            postedAt,
          },
        });
        synced++;
      } catch (err) {
        console.error(
          `[OUTSTAND sync] error on post ${post.id}:`,
          err instanceof Error ? err.message : err,
        );
        errors++;
      }
    }
    console.log(
      `[OUTSTAND sync] account=${account.id} synced=${synced} errors=${errors}`,
    );
    return { synced, errors };
  },
};

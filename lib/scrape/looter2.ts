/**
 * Instagram Looter2 (instagram-looter2.p.rapidapi.com) — low-level helpers.
 *
 * This module owns the contract with the RapidAPI provider used by the IG
 * scraping chain. The trend-ingest / refresh / single-post call sites in
 * `instagram-inspiration.ts` import the named helpers below and adapt the
 * looter2 response shape to {@link InspirationVideoData} /
 * {@link RapidApiSinglePostResult} downstream.
 *
 * Why a separate file
 * ───────────────────
 * 1. Single source of truth for the host / header constants. If the
 *    provider's host changes again (we just migrated off
 *    `instagram-scraper-stable-api`), only this file needs to flip.
 * 2. The handle→user-id resolver needs DB cache access (Prisma) — keeping
 *    it adjacent to the fetchers avoids cross-module ping-pong.
 * 3. Easier targeted mocking in tests — vitest tests can `vi.mock` axios
 *    against this module alone without dragging the full
 *    `instagram-inspiration.ts` surface in.
 *
 * Endpoint inventory (all under https://instagram-looter2.p.rapidapi.com)
 * ───────────────────────────────────────────────────────────────────────
 *   GET /post?url=<full-url>            single-post lookup (used for paste-link)
 *   GET /id?username=<handle>           handle → numeric IG user_id
 *   GET /user-feeds?id=<userId>&count=…&max_id=…   creator feed (V1 shape)
 *
 * All responses are wrapped under `body` — e.g. `res.data.body.items` for
 * the feed, `res.data.body.<post-fields>` for /post. The mappers strip
 * the wrapper at the helper boundary so downstream code stays unchanged.
 *
 * Auth: standard RapidAPI headers (`x-rapidapi-key`, `x-rapidapi-host`).
 * The key reuses the project's existing `RAPIDAPI_KEY` env var — looter2
 * subscriptions are per-account on RapidAPI but use the same key string
 * as the other RapidAPI integrations (TikTok-api23, etc.).
 */
import axios, { isAxiosError } from "axios";
import { prisma } from "@/lib/prisma";
import { getProxyConfig } from "./proxy";

/** The single canonical RapidAPI host string for this integration. */
export const LOOTER2_HOST = "instagram-looter2.p.rapidapi.com";
const LOOTER2_BASE = `https://${LOOTER2_HOST}`;

/** Default network timeout for all looter2 calls. */
const TIMEOUT_MS = 30_000;

/**
 * Trim any string-coercible value to a bounded length before logging.
 * Looter2 (and the upstream IG payloads it relays) can echo huge
 * provider error messages or HTML response bodies — passing those
 * directly to `console.warn` pollutes log aggregators and can spill
 * into log-line size limits on Railway. (Codex review P2-4.)
 */
function truncateForLog(value: unknown, maxLen = 200): string {
  if (value == null) return "";
  const s = typeof value === "string" ? value : JSON.stringify(value);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…[${s.length - maxLen} chars elided]`;
}

/**
 * Standard header bag for every looter2 request. Centralized so the
 * `host` string and `key` env var are read in exactly one place — any
 * future provider swap or env-var rename only touches here.
 *
 * Throws when `RAPIDAPI_KEY` is missing so callers can fall back
 * (instead of issuing an unauthenticated call that 401s).
 */
function looter2Headers(): Record<string, string> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) {
    throw new Error("No RAPIDAPI_KEY configured for Instagram looter2.");
  }
  return {
    "x-rapidapi-key": key,
    "x-rapidapi-host": LOOTER2_HOST,
  };
}

// ─── Handle → user-id resolver (cached on PublicCreator) ────────────────────

/**
 * The /id?username=<handle> response is shaped like
 *   { status: true, body: { id: 12345, username: "...", ... } }
 * Per the public looter2 docs. We treat anything other than a numeric
 * `body.id` as a resolution failure.
 */
interface LooterIdResponse {
  status?: boolean;
  body?: {
    id?: number | string;
    username?: string;
  };
}

/**
 * Resolve an Instagram handle to its numeric user_id, cached on the
 * matching {@link PublicCreator.igUserId} row when one exists.
 *
 * Lookup order:
 *   1. DB cache — `PublicCreator.igUserId` for any creator row whose
 *      (platform=INSTAGRAM, username=handle) matches.
 *   2. Looter2 `/id?username=…` — when the cache misses or `forceRefresh`.
 *      On success we backfill the cache (best-effort — failure to write
 *      the cache MUST NOT block the scrape; the user_id is still returned).
 *
 * `forceRefresh: true` is used by the creator-feed call when looter2
 * returns "user not found" — a stale cached id means the handle was
 * recycled (rare but possible per IG's policy). Re-resolving once is
 * cheap and avoids a permanent dead row.
 *
 * Throws when:
 *   - `RAPIDAPI_KEY` is missing (caller handles fallback).
 *   - The /id endpoint returns no usable numeric id after a successful
 *     HTTP response (genuine "user does not exist" — surface to caller).
 *   - The /id endpoint errors out (network / 4xx-5xx with no fallback id).
 */
export async function resolveInstagramUserId(
  handle: string,
  options: { forceRefresh?: boolean } = {},
): Promise<string> {
  // Strip a leading "@" but keep the user-supplied casing for the
  // Prisma lookup — the project stores PublicCreator.username
  // as-passed at upsert time (lib/brand-inspiration.ts &
  // lib/inspiration/popular-creators.ts), so a lower-case lookup
  // would MISS rows created with mixed-case handles. The /id and
  // /user-feeds queries are made with the same string; looter2
  // normalizes case internally.
  const rawHandle = handle.replace(/^@/, "").trim();
  if (!rawHandle) {
    throw new Error("resolveInstagramUserId: empty handle");
  }
  // Lower-case form used ONLY for the post-resolution username-match
  // check (IG normalizes to lower-case on its own side, so the
  // server-echoed username is reliably lower-case).
  const cleanHandle = rawHandle.toLowerCase();

  // 1) DB cache — single index hit on the @@unique(platform, username) key.
  // We deliberately do not look up by `igUserId` here; the auth boundary
  // is "the user typed a handle" and the cache exists to elide the /id
  // call, not the other way around.
  if (!options.forceRefresh) {
    const cached = await prisma.publicCreator
      .findUnique({
        where: { platform_username: { platform: "INSTAGRAM", username: rawHandle } },
        select: { id: true, igUserId: true },
      })
      .catch(() => null);
    if (cached?.igUserId) {
      return cached.igUserId;
    }
  }

  // 2) Hit looter2 /id?username=… — use lower-cased form (looter2
  // normalizes internally but IG's canonical form is lower-case, so
  // passing it explicitly avoids any chance of a mixed-case echo
  // confusing the username-match check below).
  const headers = looter2Headers();
  let res: { data: LooterIdResponse; status: number };
  try {
    res = await axios.get<LooterIdResponse>(`${LOOTER2_BASE}/id`, {
      params: { username: cleanHandle },
      headers,
      timeout: TIMEOUT_MS,
      ...getProxyConfig(),
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    throw new Error(
      `Looter2 /id failed for @${cleanHandle} (status=${status ?? "n/a"}): ${message}`,
    );
  }

  const rawId = res.data?.body?.id;
  // STRICT: only accept a positive integer id. Looter2's contract says
  // body.id is a number, but some upstream IG payloads have been seen
  // to return sentinel strings ("N/A", "null", "", or random hashes)
  // when the user lookup degrades. Caching one of those would
  // permanently poison the cache and cause every subsequent
  // /user-feeds call for the handle to 404. The string-path regex
  // `/^[1-9]\d*$/` rejects "12.5", "1e5", "+10", "0", leading-zero
  // sentinels like "000123", and any non-digit input (none of which
  // are valid IG user_ids per IG's documented BIGINT id space).
  // (Codex review P1-1 + round-2 P2.)
  const userId = (() => {
    if (typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0) {
      return String(rawId);
    }
    if (typeof rawId === "string") {
      const trimmed = rawId.trim();
      // Reject:
      //   - non-digit input ("N/A", "null", "user-not-found", etc.)
      //   - leading-zero strings ("0", "000123") — IG ids never have
      //     leading zeros and parsing them later as numbers via the
      //     fallback path could mask sentinel values.
      //   - the literal "0" — IG user_ids are strictly positive.
      if (/^[1-9]\d*$/.test(trimmed)) {
        return trimmed;
      }
    }
    return null;
  })();

  if (!userId) {
    throw new Error(
      `Looter2 /id returned no numeric user_id for @${cleanHandle} ` +
        `(status=${res.status}, topLevelKeys=[${Object.keys(res.data ?? {}).join(",")}], ` +
        `rawId=${typeof rawId === "string" ? JSON.stringify(rawId.slice(0, 32)) : String(rawId)})`,
    );
  }

  // Cross-check: looter2 echoes the resolved profile's actual
  // username in the response body. If it does NOT match the handle we
  // asked for (case-insensitive — IG normalizes usernames to
  // lower-case server-side), the upstream lookup degraded to a
  // suggestion match or fell back to a stale entry. Refuse to cache
  // (and refuse to return) a mismatched id. Combined with the
  // /user-feeds error retry, this also protects against the
  // handle-recycling edge case where a deleted handle gets reused by
  // a new IG account — the resolver no longer silently swaps the
  // creator under the same row. (Codex review P1-2.)
  const echoedUsername = res.data?.body?.username;
  if (
    typeof echoedUsername === "string" &&
    echoedUsername.trim() !== "" &&
    echoedUsername.trim().toLowerCase() !== cleanHandle
  ) {
    throw new Error(
      `Looter2 /id username mismatch for @${cleanHandle}: ` +
        `returned id=${userId} for username=${JSON.stringify(echoedUsername.slice(0, 64))}`,
    );
  }

  // 3) Best-effort backfill of the cache. A failed UPDATE must not
  // bubble up — the resolved id is the contract; the cache is an
  // optimization only.
  //
  // updateMany (not update) so we also seed any duplicate-cased rows
  // (rare — the @@unique constraint prevents (INSTAGRAM,"MyUser") and
  // (INSTAGRAM,"myuser") from coexisting in practice, but the catch
  // is cheap insurance against historical drift).
  await prisma.publicCreator
    .updateMany({
      where: { platform: "INSTAGRAM", username: rawHandle },
      data: { igUserId: userId, igUserIdResolvedAt: new Date() },
    })
    .catch((err: unknown) => {
      const m = err instanceof Error ? err.message : String(err);
      console.warn(
        `[Looter2 resolver] Cache update failed for @${rawHandle}: ${m}`,
      );
    });

  return userId;
}

// ─── Low-level fetchers (shape: raw looter2 response body) ──────────────────

/**
 * Generic looter2 response envelope. Real responses unwrap differently per
 * endpoint — single-post returns the media object directly under `body`,
 * /user-feeds returns `body.items`, etc. We type the envelope loosely
 * because the downstream mappers (in instagram-inspiration.ts) do the
 * field validation themselves.
 */
interface LooterEnvelope<T = unknown> {
  status?: boolean;
  body?: T;
  error?: string;
  message?: string;
}

/**
 * Fetch a single Instagram post / reel by URL via GET /post?url=…
 *
 * Returns the raw `body` object on success, or `null` on:
 *   - `RAPIDAPI_KEY` missing (caller handles fallback)
 *   - The endpoint returns no `body` / an error envelope
 *   - Network / non-2xx response
 *
 * The mapper in {@link fetchInstagramPostViaRapidApi} (instagram-inspiration.ts)
 * is responsible for translating the body into {@link RapidApiSinglePostResult}.
 */
export async function fetchLooter2Post(
  postUrl: string,
): Promise<Record<string, unknown> | null> {
  let headers: Record<string, string>;
  try {
    headers = looter2Headers();
  } catch {
    console.warn(
      `[Looter2 /post] RAPIDAPI_KEY not set — skipping (${postUrl})`,
    );
    return null;
  }

  let res;
  try {
    res = await axios.get<LooterEnvelope>(`${LOOTER2_BASE}/post`, {
      params: { url: postUrl },
      headers,
      timeout: TIMEOUT_MS,
      ...getProxyConfig(),
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /post] request failed (status=${status ?? "n/a"}): ${message} for ${postUrl}`,
    );
    return null;
  }

  const data = res.data ?? {};
  const body = (data.body ?? null) as Record<string, unknown> | null;
  const topLevelKeys = Object.keys(data);
  console.log(
    `[Looter2 /post] status=${res.status ?? "n/a"} topLevelKeys=[${topLevelKeys.join(",")}] ` +
      `bodyKeys=[${body ? Object.keys(body).slice(0, 16).join(",") : "<none>"}] for ${postUrl}`,
  );

  // Explicit `status: false` — looter2's envelope contract uses this
  // flag to signal "the lookup ran but yielded no usable media"
  // (deleted post, age-gated, etc.). Without an explicit check it can
  // degrade silently to the empty-body branch with less-diagnostic
  // log output. (Codex review P2-5.)
  if (data.status === false) {
    const errSnippet = truncateForLog(data.error ?? data.message ?? "<no error message>");
    console.warn(
      `[Looter2 /post] bail=status-false (${errSnippet}) for ${postUrl}`,
    );
    return null;
  }

  if (data.error || data.message) {
    const apiErr = truncateForLog(data.error ?? data.message);
    console.warn(
      `[Looter2 /post] bail=error-envelope (${apiErr}) for ${postUrl}`,
    );
    return null;
  }

  if (!body || typeof body !== "object") {
    console.warn(
      `[Looter2 /post] bail=empty-body for ${postUrl} (topLevelKeys=[${topLevelKeys.join(",")}])`,
    );
    return null;
  }

  // Some looter2 deployments echo errors inside body as well.
  if (typeof (body as Record<string, unknown>).error === "string") {
    const bodyErr = truncateForLog((body as { error: string }).error);
    console.warn(
      `[Looter2 /post] bail=body-error (${bodyErr}) for ${postUrl}`,
    );
    return null;
  }

  return body;
}

/**
 * Fetch a creator's feed via GET /user-feeds?id=…
 *
 * `userId` is the numeric IG user_id (resolved via
 * {@link resolveInstagramUserId}). `count` is the max items to return
 * (looter2 caps at 50 per call per docs); `maxId` is the pagination
 * cursor returned in the previous response's `body.next_max_id`.
 *
 * Returns the raw `body.items` array on success, or null on failure.
 * The mapper in {@link fetchInstagramCreatorPostsViaRapidApi}
 * (instagram-inspiration.ts) handles per-item normalization +
 * incremental-sync filtering.
 *
 * Network/auth errors throw — the creator-feed path uses an explicit
 * try/catch in the caller and treats any throw as "fall through to
 * the next scraper" (Graph API).
 */
export interface LooterFeedPage {
  /** Raw IG media items, untouched — caller maps to InspirationVideoData. */
  items: Array<Record<string, unknown>>;
  /** Pagination cursor for the next page; null when exhausted. */
  nextMaxId: string | null;
  /** True when looter2 reports more pages are available. */
  hasMore: boolean;
}

export async function fetchLooter2UserFeed(
  userId: string,
  options: { count?: number; maxId?: string } = {},
): Promise<LooterFeedPage> {
  const headers = looter2Headers();
  const params: Record<string, string | number> = {
    id: userId,
    count: Math.max(1, Math.min(options.count ?? 50, 50)),
  };
  if (options.maxId) params.max_id = options.maxId;

  let res;
  try {
    res = await axios.get<LooterEnvelope<Record<string, unknown>>>(
      `${LOOTER2_BASE}/user-feeds`,
      {
        params,
        headers,
        timeout: TIMEOUT_MS,
        ...getProxyConfig(),
      },
    );
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    throw new Error(
      `Looter2 /user-feeds failed (id=${userId}, status=${status ?? "n/a"}): ${message}`,
    );
  }

  const data = res.data ?? {};
  // Explicit `status: false` check — see /post handler for rationale.
  if (data.status === false) {
    const apiErr = truncateForLog(data.error ?? data.message ?? "<no error message>");
    throw new Error(
      `Looter2 /user-feeds returned status=false (id=${userId}): ${apiErr}`,
    );
  }
  if (data.error || data.message) {
    const apiErr = truncateForLog(data.error ?? data.message);
    throw new Error(
      `Looter2 /user-feeds returned error envelope (id=${userId}): ${apiErr}`,
    );
  }

  const body = (data.body ?? {}) as Record<string, unknown>;
  const rawItems = body.items;
  const items: Array<Record<string, unknown>> = Array.isArray(rawItems)
    ? (rawItems as Array<Record<string, unknown>>)
    : [];

  const nextMaxIdRaw = body.next_max_id;
  const nextMaxId =
    typeof nextMaxIdRaw === "string" && nextMaxIdRaw.trim() !== ""
      ? nextMaxIdRaw
      : typeof nextMaxIdRaw === "number"
        ? String(nextMaxIdRaw)
        : null;
  const hasMore = body.more_available === true || Boolean(nextMaxId);

  return { items, nextMaxId, hasMore };
}

/**
 * Convenience wrapper: looter2 returns "user not found" as a distinctive
 * error message — surface it as a tagged class so the creator-feed
 * caller can decide whether to retry with a fresh resolveInstagramUserId
 * call (in case the cached id is stale from a handle re-registration).
 */
export class LooterUserNotFoundError extends Error {
  readonly userId: string;
  constructor(userId: string, originalMessage: string) {
    super(`Looter2 reports user_id=${userId} does not exist: ${originalMessage}`);
    this.name = "LooterUserNotFoundError";
    this.userId = userId;
  }
}

/**
 * Heuristic — looter2's "user not found" payload is not strictly
 * specified, but consistent in practice. Match on a small set of
 * well-known phrases.
 */
export function isUserNotFoundMessage(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("user not found") ||
    m.includes("user_id does not exist") ||
    m.includes("not a valid user") ||
    m.includes("user does not exist")
  );
}

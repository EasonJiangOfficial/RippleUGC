/**
 * PFM connect — pending campaign-attach intent (Redis, ephemeral).
 *
 * THE BUG THIS CLOSES: Post for Me's `social.account.created` webhook is the
 * reliable "account connected" signal, but it's a server-to-server call with no
 * campaign context — so it can only create the ConnectedAccount ORPHANED (no
 * campaignId). Binding the freshly-connected account to the campaign the user
 * started from used to depend entirely on a fragile client-side poll race
 * (sync-from-pfm, ~18s) against PFM's eventually-consistent /social-accounts
 * list, plus a reconcile "new account wins the slot" path gated on `!existing`
 * — which the webhook DEFEATS by pre-creating the row. Net result: the account
 * landed at the user level but not on the campaign, so the campaign showed
 * "nothing" after connect.
 *
 * THE FIX: at OAuth-start we record the intended campaign keyed by
 * `userId + platform` (short TTL). The webhook — which knows the EXACT account
 * that just connected (sa.id) — consumes this intent and attaches that account
 * to the campaign (taking the slot), so the bind no longer races the client.
 *
 * Redis (not the DB) on purpose: the intent is inherently ephemeral (one OAuth
 * round-trip) and Redis is already the shared store for connect-path state
 * (rate limits, feed-sync throttle) — no migration, no durable row to garbage-
 * collect. Every op FAILS OPEN: if Redis is down we simply fall back to the
 * existing client-poll attach, never blocking a connect.
 */
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import IORedis from "ioredis";
import type { Platform } from "@prisma/client";
import { getKeyPrefix } from "@/lib/redis-namespace";

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, {
      maxRetriesPerRequest: 1,
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
      keyPrefix: getKeyPrefix(),
    });
    redis.on("error", () => {}); // suppress connection errors (fail open)
  }
  return redis;
}

/** 15 min — ample for an OAuth round-trip (matches the pfm_return cookie). */
const TTL_SECONDS = 900;

function key(userId: string, platform: Platform): string {
  return `pfm-attach:${userId}:${platform}`;
}

function linkedKey(userId: string, platform: Platform): string {
  return `pfm-linked:${userId}:${platform}`;
}

/**
 * Record that the next `platform` account `userId` connects should attach to
 * `campaignId`. Best-effort — never throws (a Redis blip just degrades to the
 * legacy client-poll attach). No-op (for the ATTACH intent) when there's no
 * campaign (the /accounts connect flow), which must never write a campaignId.
 *
 * ALSO the canonical "a fresh PFM connect is starting" hook: every OAuth-start
 * route calls this (with or without a campaign) right before redirecting to
 * PFM. So it FIRST clears any stale `pfm-linked` marker (see
 * clearPfmLinkedAccount) — a leftover from a PRIOR connect or a background
 * `social.account.updated` for a DIFFERENT account — so the Quickstart callback
 * can only ever read a marker armed by THIS connect's webhook, not scope its
 * reconcile to the wrong account of a multi-account creator. The clear runs
 * unconditionally (even for the /accounts flow) because the marker is not
 * campaign-scoped.
 */
export async function setPfmPendingAttach(
  userId: string,
  platform: Platform,
  campaignId: string | null,
): Promise<void> {
  // Reset the connect-scoped just-linked marker at connect-start (see above).
  await clearPfmLinkedAccount(userId, platform);
  if (!campaignId) return;
  try {
    await getRedis().set(key(userId, platform), campaignId, "EX", TTL_SECONDS);
  } catch {
    /* fail open — connect still works, attach falls back to the client poll */
  }
}

/**
 * Atomically read-and-delete the pending attach for `userId + platform`.
 * GETDEL guarantees only ONE caller (webhook OR reconcile) consumes the intent,
 * so a webhook + a concurrent client poll can't double-attach. Returns the
 * campaignId, or null when there's no pending intent / Redis is unavailable.
 */
export async function consumePfmPendingAttach(
  userId: string,
  platform: Platform,
): Promise<string | null> {
  try {
    // Use the raw command so this works regardless of the ioredis typings'
    // GETDEL coverage (Redis 6.2+; Railway/Upstash both support it).
    const val = (await getRedis().call("GETDEL", key(userId, platform))) as
      | string
      | null;
    return val ?? null;
  } catch {
    return null;
  }
}

/**
 * Read the pending attach WITHOUT deleting it. Facebook only: one approval
 * brings several Pages and PFM sends one event per Page, so every event of the
 * approval must see the intent — a GETDEL would hand it to the first Page alone.
 * Expires on its own TTL. Null when there is none / Redis is unavailable.
 */
export async function peekPfmPendingAttach(
  userId: string,
  platform: Platform,
): Promise<string | null> {
  try {
    return (await getRedis().get(key(userId, platform))) ?? null;
  } catch {
    return null;
  }
}

/**
 * Record the EXACT PFM social-account id the webhook just linked for
 * `userId + platform`, so the Quickstart OAuth callback — which arrives with
 * NO accountIds in its redirect (PFM Quickstart strips per-request params) —
 * can scope its reconcile to this one just-connected identity and thereby
 * surface a case-(c) `bound_elsewhere` outcome (gated on
 * `reconnectIdentityConfirmed`, i.e. non-empty providerAccountIds). The
 * pending-ATTACH marker is GETDEL-consumed by the webhook and so is already
 * gone by callback time — this separate, NON-consumed marker is the record the
 * callback reads instead. Keyed by userId (our PFM external_id) + platform, so
 * it is inherently per-user and one caller's marker can never scope another
 * user's account. Best-effort; a Redis blip just degrades to today's unscoped
 * callback (no false positives — merely no bound_elsewhere surfaced).
 */
export async function recordPfmLinkedAccount(
  userId: string,
  platform: Platform,
  providerAccountId: string,
): Promise<void> {
  if (!providerAccountId) return;
  try {
    await getRedis().set(
      linkedKey(userId, platform),
      providerAccountId,
      "EX",
      TTL_SECONDS,
    );
  } catch {
    /* fail open — callback simply stays unscoped, exactly as before */
  }
}

/**
 * Read (WITHOUT deleting) the just-linked PFM account id for `userId +
 * platform`. Non-destructive on purpose: the callback may need to read it, and
 * an idempotent retry may re-read it, all within the short TTL — a GETDEL here
 * would strand a concurrent reader. Returns the provider account id, or null
 * when there's no marker / Redis is unavailable.
 */
export async function getPfmLinkedAccount(
  userId: string,
  platform: Platform,
): Promise<string | null> {
  try {
    const val = await getRedis().get(linkedKey(userId, platform));
    return val ?? null;
  } catch {
    return null;
  }
}

/**
 * Delete the just-linked marker for `userId + platform`. Called at the START of
 * every PFM connect (via setPfmPendingAttach) so a stale marker — recorded by a
 * PRIOR connect whose callback never consumed it, or by a background
 * `social.account.updated` for a DIFFERENT account on the same platform — can
 * never leak into THIS connect's callback and scope its reconcile to the wrong
 * account. After this clear, only a webhook fired for the in-flight connect can
 * re-arm the marker. Best-effort; a Redis blip just leaves the marker as-is
 * (callback degrades to today's behaviour — no false wrong-account scope beyond
 * what the pre-existing 15-min TTL already allowed).
 */
export async function clearPfmLinkedAccount(
  userId: string,
  platform: Platform,
): Promise<void> {
  try {
    await getRedis().del(linkedKey(userId, platform));
  } catch {
    /* fail open — the marker simply expires on its own TTL */
  }
}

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
import IORedis from "ioredis";
import type { Platform } from "@prisma/client";

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
    redis.on("error", () => {}); // suppress connection errors (fail open)
  }
  return redis;
}

/** 15 min — ample for an OAuth round-trip (matches the pfm_return cookie). */
const TTL_SECONDS = 900;

function key(userId: string, platform: Platform): string {
  return `pfm-attach:${userId}:${platform}`;
}

/**
 * Record that the next `platform` account `userId` connects should attach to
 * `campaignId`. Best-effort — never throws (a Redis blip just degrades to the
 * legacy client-poll attach). No-op when there's no campaign (the /accounts
 * connect flow), which must never write a campaignId.
 */
export async function setPfmPendingAttach(
  userId: string,
  platform: Platform,
  campaignId: string | null,
): Promise<void> {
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

/**
 * ONE environment check for every Redis keyspace this app owns.
 *
 * `988dacee0` namespaced the BullMQ queues (`getQueuePrefix()` in
 * `lib/redis-connection.ts`) but left every NON-BullMQ key shared: `.env.local`
 * points `REDIS_URL` at PRODUCTION Redis, so a laptop's cron locks, rate-limit
 * counters, dedup markers and vendor budget counters all landed in the
 * production keyspace.
 *
 * The sharp one is `withCronLock`. It exists so exactly ONE replica runs a
 * sweep per tick — a laptop taking `lock:cron:<name>` makes the REAL production
 * worker skip its tick and think a sibling replica has it. A silent outage of a
 * scheduled job, caused by `npm run dev`.
 *
 * `isProductionRedisEnv()` is the ONLY environment check; `getQueuePrefix()`
 * (BullMQ) and `getKeyPrefix()` (everything else) both derive from it, so the
 * two namespaces can never disagree about what environment this is.
 *
 * PRODUCTION KEEPS ITS EXISTING, UN-PREFIXED KEY NAMES (`getKeyPrefix()`
 * returns ""). That is not cosmetic: a rename in production would drop live
 * rate-limit counters and — far worse — ORPHAN any lock currently held. A held
 * `lock:cron:<name>` whose key name changed can never be released by the new
 * code, so that sweep would stop until the TTL expired and, for a renewing
 * heartbeat, potentially longer. Every other environment (local dev, Vercel
 * preview, an unrecognised host with neither marker) gets `dev:`.
 *
 * The default is the SAFE one: production is opt-in via a marker only the real
 * platforms set, never a hand-maintained flag.
 *
 * HOW IT IS APPLIED: as ioredis's own `keyPrefix` connection option, not by
 * rewriting call sites. ioredis prepends it to every KEY of every command —
 * including the `KEYS[n]` of `EVAL`, which is what the cron lock's
 * compare-and-delete release and the rate limiter's sliding window use — so a
 * reader and a writer on the same client can never disagree, and no future key
 * site can forget it. TTLs, Lua bodies and key shapes are untouched.
 *
 * NOT covered by `keyPrefix`: pub/sub CHANNEL names, which are not keys. Those
 * are namespaced explicitly by `postEventsChannel()` in `lib/redis-pubsub.ts`.
 */

/** True only on Vercel production or the production Railway worker services. */
export function isProductionRedisEnv(): boolean {
  return (
    process.env.VERCEL_ENV === "production" ||
    process.env.RAILWAY_ENVIRONMENT_NAME === "production"
  );
}

/**
 * ioredis `keyPrefix` for every NON-BullMQ Redis client.
 *
 * `""` in production (keys keep the names they have today — see above);
 * `"dev:"` everywhere else.
 */
export function getKeyPrefix(): string {
  return isProductionRedisEnv() ? "" : "dev:";
}

/**
 * The pub/sub channel a post's live events travel on.
 *
 * ioredis's `keyPrefix` does NOT apply here — a channel is not a key, so
 * PUBLISH/SUBSCRIBE are untouched by it. The channel is therefore namespaced
 * explicitly, by the SAME `getKeyPrefix()` the clients use, and BOTH sides call
 * this function: `publishPostEvent` below and the SSE relay in
 * `app/api/posts/[id]/events/route.ts`. A publisher and a subscriber that
 * disagreed would be a live view that silently never updates.
 *
 * Production keeps today's `post-events:<id>`; every other environment gets
 * `dev:post-events:<id>`, so a laptop's SSE stream cannot pick up production's
 * status changes (or vice versa).
 */
export function postEventsChannel(postId: string): string {
  return `${getKeyPrefix()}post-events:${postId}`;
}

/**
 * The pub/sub channel a reference video's transcript result travels on.
 *
 * Same rule as {@link postEventsChannel} and for the same reason: `keyPrefix`
 * does NOT cover channel names, so BOTH sides must call this function — the
 * worker (`publishTranscriptEvent` in lib/redis-pubsub.ts) and the SSE relay
 * in `app/api/transcribe/events/route.ts`. A publisher and a subscriber that
 * disagreed would be a transcript that silently never arrives, falling back to
 * the 5 s poll and looking exactly like the slowness this replaced.
 *
 * `referenceType` is part of the channel because a PublicCreatorVideo id and a
 * TrendVideo id are drawn from different tables and could collide.
 */
export function transcriptEventsChannel(
  videoId: string,
  referenceType: string,
): string {
  return `${getKeyPrefix()}transcript-events:${referenceType}:${videoId}`;
}

/**
 * Connect-START marker (Redis, ephemeral) — makes abandoned connects countable.
 *
 * THE GAP THIS CLOSES: every OAuth telemetry branch we have is a NUMERATOR
 * emitted at a terminal outcome. The largest failure population has no terminal
 * outcome at all — the user clicks Connect, lands on Meta's screens, and
 * nothing ever comes back. No callback runs, so no server code executes, so no
 * line is logged, so the population is invisible. The user's own report ("I
 * pressed connect and the panel stayed empty") IS that population, and we had
 * literally no way to size it.
 *
 * `setPfmPendingAttach` looks like it could serve as the marker but cannot: it
 * is GETDEL-consumed by the PFM webhook, and it early-returns when there is no
 * campaignId — so the /accounts-level connect writes no key at all.
 *
 * THE MECHANISM: at OAuth-start we write `oauth-start:{userId}:{platform}`.
 * Every callback consumes it. So a marker that is STILL THERE when the same
 * user starts the same platform again is proof the previous start's callback
 * never arrived — emitted as `start_no_callback` with the age of the abandoned
 * attempt.
 *
 * KNOWN LIMITS, stated because they change how the numbers must be read:
 *   - Observed only at RETRY time. A user who abandons and never returns is
 *     still missed; `logOAuthStart`'s `evt=oauth_start` denominator is what
 *     makes that residual computable (starts − callbacks).
 *   - Two concurrent tabs will log one `start_no_callback` that isn't a real
 *     abandonment. This is TELEMETRY, never a gate — over-counting is
 *     acceptable, under-counting is not, and nothing branches on it.
 *
 * Every op FAILS OPEN and never throws. A Redis outage that blocked an OAuth
 * start would be strictly worse than the bug this observes.
 */
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import IORedis from "ioredis";
import type { Platform } from "@prisma/client";
import { logOAuthFailure } from "@/lib/oauth-telemetry";
import type { OAuthTransport } from "@/lib/oauth-transport";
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

/** 15 min — matches the pfm_return / oauth_transport TTL, i.e. the window in
 * which a callback could still legitimately arrive for this start. */
const TTL_SECONDS = 900;

function key(userId: string, platform: Platform): string {
  return `oauth-start:${userId}:${platform}`;
}

/** What a live start marker records. Small on purpose — it is diagnostic
 * context for a log line, never anything the app branches on. */
export interface ConnectStartMarker {
  /** Epoch ms the start was recorded. */
  readonly ts: number;
  readonly transport: OAuthTransport;
  readonly campaignId: string | null;
}

function parseMarker(raw: string | null): ConnectStartMarker | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ConnectStartMarker>;
    if (typeof parsed.ts !== "number") return null;
    return {
      ts: parsed.ts,
      transport: parsed.transport === "redirect" ? "redirect" : "popup",
      campaignId:
        typeof parsed.campaignId === "string" ? parsed.campaignId : null,
    };
  } catch {
    return null;
  }
}

/**
 * Record that `userId` just STARTED a `platform` connect.
 *
 * Recorded UNCONDITIONALLY — unlike `setPfmPendingAttach`, an account-level
 * connect (no campaign) counts exactly as much as a campaign-scoped one; the
 * /accounts page is where the reported failure was actually observed.
 *
 * GETDELs any prior marker first: one still being there means the PREVIOUS
 * start for this user+platform never reached a callback, which is emitted as
 * `start_no_callback` carrying that attempt's age and transport. Best-effort
 * throughout — never throws, never blocks the connect.
 */
export async function recordConnectStart(
  userId: string,
  platform: Platform,
  opts: {
    readonly transport: OAuthTransport;
    readonly campaignId?: string | null;
  },
): Promise<void> {
  const prior = await consumeConnectStart(userId, platform);
  if (prior) {
    logOAuthFailure({
      branch: "start_no_callback",
      platform: platform.toLowerCase(),
      transport: prior.transport,
      userId,
      reason: "prior_start_unfinished",
      detail: `age_s=${Math.max(0, Math.round((Date.now() - prior.ts) / 1000))}`,
    });
  }
  try {
    await getRedis().set(
      key(userId, platform),
      JSON.stringify({
        ts: Date.now(),
        transport: opts.transport,
        campaignId: opts.campaignId ?? null,
      } satisfies ConnectStartMarker),
      "EX",
      TTL_SECONDS,
    );
  } catch {
    /* fail open — we lose one telemetry data point, never a connect */
  }
}

/**
 * Atomically read-and-delete the start marker for `userId + platform`.
 *
 * Called by every OAuth callback: "a callback arrived AT ALL" is the signal
 * that the start was not abandoned, regardless of whether it succeeded — which
 * is why there is one call site per callback route rather than one per terminal
 * branch. GETDEL so a retry can't consume the same marker twice.
 */
export async function consumeConnectStart(
  userId: string,
  platform: Platform,
): Promise<ConnectStartMarker | null> {
  try {
    // Raw command so this works regardless of the ioredis typings' GETDEL
    // coverage (Redis 6.2+; Railway/Upstash both support it).
    const val = (await getRedis().call("GETDEL", key(userId, platform))) as
      | string
      | null;
    return parseMarker(val ?? null);
  } catch {
    return null;
  }
}

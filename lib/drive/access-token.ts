/**
 * Single source of truth for obtaining a valid Google Drive access token for a
 * DriveWatchFolder.
 *
 * Previously three sites refreshed the token independently — the drive-watch
 * poll (worker), the folder-list route (Next.js), and a proactive cron — each
 * with its own copy of the Google exchange + persist. Concurrent refreshes
 * raced: two callers would both POST to Google and both write back, and a
 * future refresh-token rotation could let the loser persist a stale token.
 *
 * All three now go through `getValidDriveAccessToken` / `ensureDriveTokenFresh`,
 * which single-flight per folder behind a short Redis lock: one caller
 * refreshes, the rest wait and read the freshly-persisted token. It FAILS OPEN —
 * any Redis problem falls back to a direct refresh, so it is never worse than
 * refreshing inline. The persist is also guarded so a refresh that started
 * before a Drive reconnect can never clobber the newer credentials.
 */
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import { randomUUID } from "crypto";
import IORedis from "ioredis";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encrypt";
import { getKeyPrefix } from "@/lib/redis-namespace";
import {
  missingOAuthEnvVars,
  OAUTH_CONFIG_FAULT_ERRORS,
  MISSING_CLIENT_CREDENTIALS,
} from "@/lib/oauth/credential-guard";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Refresh when the token expires within this skew (or is already expired). */
const EXPIRY_SKEW_MS = 60_000;
/** Single-flight lock lifetime — comfortably longer than one Google refresh. */
const LOCK_TTL_MS = 30_000;
/** How often a waiting caller re-reads for the leader's fresh token. */
const LOCK_POLL_MS = 300;
/** Max time a waiter blocks before giving up and refreshing itself (fail-open). */
const LOCK_MAX_WAIT_MS = 9_000;

/** Thrown when a folder has no usable Drive credentials (caller → reconnect). */
export class DriveNotConnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveNotConnectedError";
  }
}

let redis: IORedis | null = null;
function getRedis(): IORedis | null {
  if (redis) return redis;
  try {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, {
      maxRetriesPerRequest: 2,
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
      keyPrefix: getKeyPrefix(),
    });
    // Swallow connection-level errors — an unhandled 'error' would crash the
    // process; callers fail open on a rejected command instead.
    redis.on("error", (err: Error) => {
      console.error("[drive-token] Redis connection error:", err.message);
    });
    return redis;
  } catch {
    return null;
  }
}

interface FolderTokens {
  readonly driveAccessToken: string | null;
  readonly driveTokenExpiry: Date | null;
  readonly driveRefreshToken: string | null;
}

/** Exported for unit tests; true when the stored token is safely non-expired. */
export function tokenIsFresh(f: FolderTokens, now: number): boolean {
  return (
    !!f.driveAccessToken &&
    !!f.driveTokenExpiry &&
    f.driveTokenExpiry.getTime() - now > EXPIRY_SKEW_MS
  );
}

async function readFolderTokens(folderId: string): Promise<FolderTokens | null> {
  return prisma.driveWatchFolder.findUnique({
    where: { id: folderId },
    select: {
      driveAccessToken: true,
      driveTokenExpiry: true,
      driveRefreshToken: true,
    },
  });
}

/**
 * An AUTH-class refusal from Google's token endpoint — the refresh will NEVER
 * succeed on retry, so callers must alert rather than treat it as transient.
 *
 * Two kinds, with completely different fixes — do not collapse them:
 *
 *   CONFIG — OUR OAuth client is wrong on THIS process: `invalid_client`,
 *     `unauthorized_client`, or our own missing-env preflight. The stored
 *     refresh token is fine; the deployment's GOOGLE_CLIENT_ID/SECRET are
 *     absent, blank, or from a different Google Cloud project. Fixed by an
 *     OPERATOR (set the env vars / restore the OAuth client). Affects EVERY
 *     folder on the process, so it is CRITICAL and users need do nothing.
 *
 *   GRANT — THIS user's consent is dead: `invalid_grant`. The client config is
 *     fine; the individual refresh token was revoked, expired (unused 6 months
 *     / testing-mode 7 days), or the Google account password changed. Fixed
 *     only by that USER reconnecting Drive. Affects one folder.
 *
 * The distinction matters operationally: a CONFIG fault mass-alerting as
 * "users must reconnect" would send every creator through a needless re-consent
 * that fixes nothing.
 */
export class DriveTokenAuthError extends Error {
  readonly kind: "CONFIG" | "GRANT";
  /** Google's raw `error` field (or `missing_client_credentials` from preflight). */
  readonly googleError: string;

  constructor(kind: "CONFIG" | "GRANT", googleError: string, message: string) {
    super(message);
    this.name = "DriveTokenAuthError";
    this.kind = kind;
    this.googleError = googleError;
  }
}

/** True for an auth-class refusal that retrying can never fix. */
export function isDriveTokenAuthError(err: unknown): err is DriveTokenAuthError {
  return err instanceof DriveTokenAuthError;
}

/**
 * Google `error` codes that mean "the OAuth CLIENT is wrong", not "this grant
 * is dead". `invalid_client` is the one this repo has actually been burned by:
 * a deployment missing GOOGLE_CLIENT_ID sends the literal string "undefined"
 * as the client_id, and Google answers `invalid_client — The OAuth client was
 * not found.` — which reads like a Google Cloud Console problem but is purely
 * a missing env var on that service.
 *
 * Shared with `lib/token-refresh.ts` (YouTube/TikTok) via
 * lib/oauth/credential-guard.ts — the whole point of that module is that a
 * second call site cannot drift away from this table the way it did once.
 */
const CONFIG_FAULT_ERRORS = OAUTH_CONFIG_FAULT_ERRORS;

/**
 * Operator-facing explanation of an auth-class refresh failure. Names the
 * likely cause and who has to fix it, so the alert is actionable without
 * anyone having to re-derive the OAuth semantics from the raw Google code.
 */
export function describeDriveTokenAuthFailure(err: DriveTokenAuthError): string {
  if (err.googleError === MISSING_CLIENT_CREDENTIALS) {
    return (
      "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are missing or blank on this " +
      "service. Every Drive token refresh here fails. Set them to the SAME " +
      "values the web app uses, then redeploy. No user action is required."
    );
  }
  if (err.kind === "CONFIG") {
    return (
      "Google rejected OUR OAuth client, not the user's grant. The stored " +
      "refresh tokens are fine. Check that GOOGLE_CLIENT_ID / " +
      "GOOGLE_CLIENT_SECRET on this service match the Google Cloud project " +
      "that issued them, and that the OAuth client still exists. No user " +
      "action is required."
    );
  }
  return (
    "This user's Google consent is no longer valid (revoked, expired, or the " +
    "Google password changed). Only this user can fix it, by reconnecting " +
    "Google Drive."
  );
}

/** The two env vars every Drive token refresh puts on the wire. */
export const DRIVE_OAUTH_ENV_VARS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
] as const;

/**
 * Names (in fixed order) of Drive OAuth env vars that are missing, empty, or
 * whitespace-only right now — `[]` when both are configured. Pure and
 * side-effect-free so it can be unit-tested and also called at process
 * startup (worker/index.ts), not just from the request-time preflight below,
 * which uses this exact same absent/blank test on `GOOGLE_CLIENT_ID` /
 * `GOOGLE_CLIENT_SECRET`.
 *
 * Delegates to the repo-wide predicate in lib/oauth/credential-guard.ts so
 * Drive, YouTube and TikTok literally cannot disagree about what "configured"
 * means.
 */
export function missingDriveOAuthEnvVars(): string[] {
  return missingOAuthEnvVars(DRIVE_OAUTH_ENV_VARS);
}

/**
 * Raw Google refresh — exchanges an encrypted refresh token for a new access
 * token. Does NOT persist. Exported for tests and any future direct caller.
 *
 * Throws `DriveTokenAuthError` for auth-class refusals (see that class); every
 * other failure stays a plain Error so existing transient/fail-open handling
 * is unchanged.
 */
export async function refreshDriveTokenFromGoogle(
  encryptedRefreshToken: string,
): Promise<{ accessToken: string; expiresAt: Date }> {
  // Preflight: never POST the literal string "undefined" as client_id. Without
  // this, a deployment missing the env vars gets Google's `invalid_client — The
  // OAuth client was not found.`, which points investigators at Google Cloud
  // Console instead of at the unset variable that actually caused it.
  if (missingDriveOAuthEnvVars().length > 0) {
    throw new DriveTokenAuthError(
      "CONFIG",
      MISSING_CLIENT_CREDENTIALS,
      "Google token refresh failed: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET " +
        "are not configured on this service",
    );
  }
  // Past the guard both are non-blank strings; `?? ""` keeps the type `string`
  // WITHOUT a non-null assertion — the very operator that caused this outage.
  const clientId = process.env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? "";

  const refreshToken = decrypt(encryptedRefreshToken);
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json().catch(() => null)) as
    | { access_token?: unknown; expires_in?: unknown; error?: string; error_description?: string }
    | null;
  if (!res.ok) {
    const message = `Google token refresh failed: ${data?.error ?? res.status} — ${data?.error_description ?? ""}`;
    const googleError = data?.error;
    if (typeof googleError === "string") {
      if (CONFIG_FAULT_ERRORS.has(googleError)) {
        throw new DriveTokenAuthError("CONFIG", googleError, message);
      }
      if (googleError === "invalid_grant") {
        throw new DriveTokenAuthError("GRANT", googleError, message);
      }
    }
    throw new Error(message);
  }
  if (
    !data ||
    typeof data.access_token !== "string" ||
    typeof data.expires_in !== "number"
  ) {
    throw new Error("Google token refresh failed: malformed success response");
  }
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
  };
}

/**
 * Refresh + persist for one folder; returns the plaintext access token.
 *
 * The persist is CONDITIONAL on the folder's refresh token still matching the
 * one we exchanged (`updateMany ... where driveRefreshToken = <enc>`). If a
 * Drive reconnect rotated the credentials while we were talking to Google, the
 * write matches 0 rows and we re-resolve against the latest stored token rather
 * than clobbering the newer access token. `attempt` bounds the rotation retry.
 */
async function refreshAndPersist(
  folderId: string,
  encryptedRefreshToken: string,
  attempt = 0,
): Promise<string> {
  const { accessToken, expiresAt } =
    await refreshDriveTokenFromGoogle(encryptedRefreshToken);

  const updated = await prisma.driveWatchFolder.updateMany({
    where: { id: folderId, driveRefreshToken: encryptedRefreshToken },
    data: { driveAccessToken: encrypt(accessToken), driveTokenExpiry: expiresAt },
  });
  if (updated.count === 1) return accessToken;

  // 0 rows updated → the refresh token changed under us (reconnect/rotation).
  // Don't persist over the newer credentials. Re-resolve from what's on disk.
  const latest = await readFolderTokens(folderId);
  if (!latest) {
    throw new DriveNotConnectedError(`Drive watch folder ${folderId} not found`);
  }
  if (tokenIsFresh(latest, Date.now())) return decrypt(latest.driveAccessToken!);
  if (!latest.driveRefreshToken) {
    throw new DriveNotConnectedError(
      "Google Drive not connected for this folder (no refresh token)",
    );
  }
  // The access token we just minted is still valid for this request even though
  // we couldn't persist it; after one retry, return it rather than loop under
  // pathological churn.
  if (attempt >= 1) return accessToken;
  return refreshAndPersist(folderId, latest.driveRefreshToken, attempt + 1);
}

// Token-checked release: only delete the lock if we still own it (mirrors
// lib/cron-lock.ts). Prevents a slow caller whose lock already expired from
// deleting a lock since re-acquired by another flight.
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

function lockKey(folderId: string): string {
  return `lock:drive-token:${folderId}`;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Run `fn` under the per-folder single-flight lock.
 * - `{ ran: true, result }`  — we held the lock (or Redis was unavailable and we
 *   ran fail-open) and `fn` executed.
 * - `{ ran: false }`         — another flight holds the lock; `fn` did NOT run.
 * FAILS OPEN: any Redis error runs `fn` unlocked rather than failing.
 */
async function tryWithFolderLock<T>(
  folderId: string,
  fn: () => Promise<T>,
): Promise<{ ran: true; result: T } | { ran: false }> {
  const client = getRedis();
  if (!client) return { ran: true, result: await fn() }; // no Redis → fail open

  const key = lockKey(folderId);
  const token = `${process.pid}:${randomUUID()}`;

  let acquired = false;
  try {
    acquired = (await client.set(key, token, "PX", LOCK_TTL_MS, "NX")) === "OK";
  } catch {
    return { ran: true, result: await fn() }; // Redis blip → fail open
  }

  if (!acquired) return { ran: false };

  try {
    return { ran: true, result: await fn() };
  } finally {
    try {
      await client.eval(RELEASE_SCRIPT, 1, key, token);
    } catch {
      // Lock auto-expires via its TTL; ignore release errors.
    }
  }
}

/** Lock-wait timing. Overridable mainly so tests don't wait real seconds. */
export interface DriveTokenWaitTiming {
  readonly pollMs?: number;
  readonly maxWaitMs?: number;
}

async function waitForFreshToken(
  folderId: string,
  timing?: DriveTokenWaitTiming,
): Promise<string | null> {
  const pollMs = timing?.pollMs ?? LOCK_POLL_MS;
  const maxWaitMs = timing?.maxWaitMs ?? LOCK_MAX_WAIT_MS;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const f = await readFolderTokens(folderId);
    if (f && tokenIsFresh(f, Date.now())) return decrypt(f.driveAccessToken!);
  }
  return null;
}

/**
 * Return a valid (non-expired) Google Drive access token for a watch folder,
 * refreshing via the refresh token when stale. Refreshes are single-flighted
 * per folder so concurrent callers don't each hit Google. FAILS OPEN.
 */
export async function getValidDriveAccessToken(
  folderId: string,
  timing?: DriveTokenWaitTiming,
): Promise<string> {
  const folder = await readFolderTokens(folderId);
  if (!folder) {
    throw new DriveNotConnectedError(`Drive watch folder ${folderId} not found`);
  }

  if (tokenIsFresh(folder, Date.now())) return decrypt(folder.driveAccessToken!);
  if (!folder.driveRefreshToken) {
    throw new DriveNotConnectedError(
      "Google Drive not connected for this folder (no refresh token)",
    );
  }
  const refreshTokenEnc = folder.driveRefreshToken;

  const outcome = await tryWithFolderLock(folderId, async () => {
    // Re-read inside the lock: a flight that finished between our first read and
    // acquiring the lock may have already written a fresh token.
    const latest = await readFolderTokens(folderId);
    if (latest && tokenIsFresh(latest, Date.now())) {
      return decrypt(latest.driveAccessToken!);
    }
    const enc = latest?.driveRefreshToken ?? refreshTokenEnc;
    return refreshAndPersist(folderId, enc);
  });
  if (outcome.ran) return outcome.result;

  // Another flight holds the lock — wait for it to publish a fresh token.
  const waited = await waitForFreshToken(folderId, timing);
  if (waited) return waited;
  // Leader didn't publish in time (maybe died) → refresh ourselves.
  return refreshAndPersist(folderId, refreshTokenEnc);
}

/**
 * Proactively refresh a folder's Drive token if it expires within
 * `minRemainingMs`, under the SAME per-folder single-flight lock as the
 * on-demand path (so the proactive cron and a concurrent poll/route call never
 * both hit Google). No-op when the token is still fresh enough, the folder has
 * no refresh token, or another flight already holds the lock.
 *
 * Returns true iff this call performed the refresh.
 */
export async function ensureDriveTokenFresh(
  folderId: string,
  minRemainingMs: number,
): Promise<boolean> {
  const f = await readFolderTokens(folderId);
  if (!f?.driveRefreshToken) return false;
  const remaining = f.driveTokenExpiry
    ? f.driveTokenExpiry.getTime() - Date.now()
    : -1;
  if (remaining > minRemainingMs) return false;

  const outcome = await tryWithFolderLock(folderId, async () => {
    const latest = await readFolderTokens(folderId);
    if (!latest?.driveRefreshToken) return false;
    const rem = latest.driveTokenExpiry
      ? latest.driveTokenExpiry.getTime() - Date.now()
      : -1;
    if (rem > minRemainingMs) return false; // another flight already refreshed
    await refreshAndPersist(folderId, latest.driveRefreshToken);
    return true;
  });
  // ran:false → another flight is refreshing; skip (next tick recovers).
  return outcome.ran ? outcome.result : false;
}

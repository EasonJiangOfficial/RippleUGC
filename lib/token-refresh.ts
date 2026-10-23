/**
 * Token refresh utilities for TikTok, Instagram, and YouTube.
 *
 * TikTok access tokens expire after 24 hours; refresh tokens after 365 days.
 * Instagram long-lived tokens expire after 60 days and can be refreshed within that window.
 * YouTube (Google) access tokens expire after 1 hour; refresh tokens are long-lived.
 *
 * ## Credential preflight (the `invalid_client` class)
 *
 * Both the TikTok and the YouTube refresh used to read their OAuth client
 * credentials with a non-null assertion — `process.env.GOOGLE_CLIENT_ID!` —
 * which on a service where the var is unset puts the LITERAL STRING
 * `"undefined"` in the request body. The provider answers `invalid_client`,
 * which reads like a deleted OAuth client in the provider's console but is
 * purely a missing env var on one deployment. Drive was hardened against this
 * in #1087/#1090; these two call sites were not, so the identical bug survived
 * here with NO preflight, NO classification, and NO alert — the refresh just
 * failed per-account and the affected users were emailed "reconnect your
 * account", which is the exact WRONG remediation for an operator-side fault.
 *
 * Every credential now goes through `requireOAuthClientCredentials`, which
 * shares one absent/blank predicate with Drive (lib/oauth/credential-guard.ts)
 * and throws a classified `TokenRefreshAuthError` BEFORE any network call, so
 * `"undefined"` can never reach an outbound body from any path in this file.
 */
import axios from "axios";
import { addDays, addSeconds } from "date-fns";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encrypt";
import type { ConnectedAccount } from "@prisma/client";
import { sendTokenExpiryEmail } from "@/lib/notifications";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  missingOAuthEnvVars,
  readOAuthErrorCode,
  readOAuthErrorDescription,
  MISSING_CLIENT_CREDENTIALS,
  OAUTH_CONFIG_FAULT_ERRORS,
  OAUTH_GRANT_FAULT_ERROR,
} from "@/lib/oauth/credential-guard";
import { holdsPlaceholderToken } from "@/lib/providers/placeholder-token";

// ─── Credential preflight + auth-class classification ────────────────────────

/** Platforms whose refresh puts an OAuth CLIENT credential on the wire. */
export type OAuthRefreshPlatform = "TIKTOK" | "YOUTUBE";

/**
 * The client-credential env vars each refresh sends, `[id, secret]` order.
 *
 * Instagram is deliberately absent: its refresh (`ig_refresh_token`) rotates
 * the user's own long-lived token and carries NO client credentials, so there
 * is nothing for a missing env var to corrupt on that path.
 */
export const REFRESH_OAUTH_ENV_VARS: Record<
  OAuthRefreshPlatform,
  readonly [string, string]
> = {
  TIKTOK: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
  YOUTUBE: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
};

/**
 * An auth-class refusal of a token refresh — retrying can NEVER fix it.
 *
 * Two kinds with OPPOSITE remediations; collapsing them is the expensive
 * mistake, because a CONFIG fault mass-emailed as "reconnect your account"
 * sends every affected creator through a re-consent that fixes nothing while
 * the real cause (an unset env var) stays untouched.
 *
 *   CONFIG — OUR OAuth client is wrong on THIS process: our own missing-env
 *     preflight, or the provider answering `invalid_client` /
 *     `unauthorized_client`. The user's stored refresh token is FINE. Fixed by
 *     an OPERATOR setting the env vars on that service. Affects every account
 *     on the platform, so it is CRITICAL and users must do nothing.
 *
 *   GRANT — THIS user's consent is dead: `invalid_grant`. Our config is fine;
 *     the individual refresh token was revoked or expired. Fixed only by that
 *     USER reconnecting. Affects one account.
 *
 * Mirrors `DriveTokenAuthError` in lib/drive/access-token.ts — same semantics,
 * separate type because these are per-ConnectedAccount, not per-watch-folder.
 */
export class TokenRefreshAuthError extends Error {
  readonly kind: "CONFIG" | "GRANT";
  readonly platform: string;
  /** The provider's raw `error` field, or `missing_client_credentials`. */
  readonly providerError: string;

  constructor(
    kind: "CONFIG" | "GRANT",
    platform: string,
    providerError: string,
    message: string,
  ) {
    super(message);
    this.name = "TokenRefreshAuthError";
    this.kind = kind;
    this.platform = platform;
    this.providerError = providerError;
  }
}

/** True for an auth-class refusal that retrying can never fix. */
export function isTokenRefreshAuthError(
  err: unknown,
): err is TokenRefreshAuthError {
  return err instanceof TokenRefreshAuthError;
}

/**
 * True only for the OPERATOR-fixable half. This is the predicate that decides
 * whether a user gets a "reconnect your account" email — CONFIG failures must
 * never generate one.
 */
export function isTokenRefreshConfigError(err: unknown): boolean {
  return isTokenRefreshAuthError(err) && err.kind === "CONFIG";
}

/**
 * Operator-facing explanation naming the likely cause AND who has to fix it,
 * so the alert is actionable without re-deriving OAuth semantics from a raw
 * provider code.
 */
export function describeTokenRefreshAuthFailure(
  err: TokenRefreshAuthError,
): string {
  const vars =
    err.platform in REFRESH_OAUTH_ENV_VARS
      ? REFRESH_OAUTH_ENV_VARS[err.platform as OAuthRefreshPlatform].join(" / ")
      : "the OAuth client credentials";
  if (err.providerError === MISSING_CLIENT_CREDENTIALS) {
    return (
      `${vars} are missing or blank on this service. Every ${err.platform} ` +
      "token refresh here fails. Set them to the SAME values the web app " +
      "uses, then redeploy. No user action is required."
    );
  }
  if (err.kind === "CONFIG") {
    return (
      `${err.platform} rejected OUR OAuth client, not the user's grant. The ` +
      `stored refresh tokens are fine. Check that ${vars} on this service ` +
      "match the app that issued them, and that the OAuth client still " +
      "exists. No user action is required."
    );
  }
  return (
    `This user's ${err.platform} authorization is no longer valid (revoked, ` +
    "expired, or the password changed). Only this user can fix it, by " +
    "reconnecting the account."
  );
}

/**
 * Read a platform's OAuth client credentials, or throw a CONFIG-class
 * `TokenRefreshAuthError` BEFORE any network call.
 *
 * The whole point: there is no code path from here to an outbound request body
 * that can carry `"undefined"` (or `""`, or `"   "`) as a client credential.
 */
function requireOAuthClientCredentials(
  platform: OAuthRefreshPlatform,
): { clientId: string; clientSecret: string } {
  const names = REFRESH_OAUTH_ENV_VARS[platform];
  const missing = missingOAuthEnvVars(names);
  if (missing.length > 0) {
    throw new TokenRefreshAuthError(
      "CONFIG",
      platform,
      MISSING_CLIENT_CREDENTIALS,
      `${platform} token refresh failed: ${missing.join(" and ")} ` +
        `${missing.length === 1 ? "is" : "are"} not configured on this service`,
    );
  }
  // Past the guard both are non-blank strings; `?? ""` keeps the type `string`
  // WITHOUT the `!` non-null assertion that caused this whole class of bug.
  return {
    clientId: process.env[names[0]] ?? "",
    clientSecret: process.env[names[1]] ?? "",
  };
}

/**
 * Classify a provider's refusal. Returns a `TokenRefreshAuthError` for the
 * auth class (which retrying can never fix) and `null` for everything else, so
 * transient/network failures keep their existing plain-Error handling.
 *
 * Handles BOTH shapes: an axios rejection (`err.response.data.error`) and a
 * 200-with-error-body, which TikTok's token endpoint does emit.
 *
 * NOTE ON LEAKAGE: only the provider's `error` / `error_description` strings
 * are copied into the message. The raw axios error is never embedded — its
 * serialized `config` carries the live refresh token (see the sanitization
 * comment in `refreshExpiringTokens`).
 */
function classifyRefreshFailure(
  platform: OAuthRefreshPlatform,
  candidate: unknown,
): TokenRefreshAuthError | null {
  const code = readOAuthErrorCode(candidate);
  if (!code) return null;
  const description = readOAuthErrorDescription(candidate);
  const message = `${platform} token refresh failed: ${code}${description ? ` — ${description}` : ""}`;
  if (OAUTH_CONFIG_FAULT_ERRORS.has(code)) {
    return new TokenRefreshAuthError("CONFIG", platform, code, message);
  }
  if (code === OAUTH_GRANT_FAULT_ERROR) {
    return new TokenRefreshAuthError("GRANT", platform, code, message);
  }
  return null;
}

// ─── TikTok ──────────────────────────────────────────────────────────────────

export async function refreshTikTokToken(
  account: ConnectedAccount
): Promise<void> {
  if (!account.refreshToken) {
    throw new Error(`No refresh token for TikTok account ${account.id}`);
  }

  // Preflight BEFORE decrypt/network — never POST "undefined" as client_key.
  const { clientId, clientSecret } = requireOAuthClientCredentials("TIKTOK");

  const decryptedRefreshToken = decrypt(account.refreshToken);

  let res;
  try {
    res = await axios.post(
      "https://open.tiktokapis.com/v2/oauth/token/",
      new URLSearchParams({
        client_key: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: decryptedRefreshToken,
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
  } catch (err) {
    throw classifyRefreshFailure("TIKTOK", err) ?? err;
  }
  // TikTok can answer 200 with an error body — classify that too.
  const bodyFault = classifyRefreshFailure("TIKTOK", res.data);
  if (bodyFault) throw bodyFault;

  const { access_token, refresh_token, expires_in } = res.data;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      refreshToken: encrypt(refresh_token),
      tokenExpiresAt: addSeconds(new Date(), expires_in),
    },
  });
}

// ─── Instagram (Instagram Login API) ─────────────────────────────────────────

/**
 * Refreshes a long-lived IG access token for another 60 days.
 *
 * Meta only allows refresh while the existing token still has some life
 * remaining; the cron in `refreshExpiringTokens` sweeps 7 days before expiry.
 */
export async function refreshInstagramToken(
  account: ConnectedAccount
): Promise<void> {
  const decryptedToken = decrypt(account.accessToken);

  const res = await axios.get(
    "https://graph.instagram.com/refresh_access_token",
    {
      params: {
        grant_type: "ig_refresh_token",
        access_token: decryptedToken,
      },
    }
  );

  const { access_token, expires_in } = res.data;
  if (typeof access_token !== "string" || access_token.length === 0) {
    throw new Error(
      `[token-refresh] Empty access_token in IG refresh response: ${JSON.stringify(res.data)}`,
    );
  }

  const ttl: number =
    typeof expires_in === "number" && Number.isFinite(expires_in)
      ? expires_in
      : 60 * 24 * 60 * 60;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: addSeconds(new Date(), ttl),
    },
  });
}

// ─── YouTube (Google OAuth) ──────────────────────────────────────────────────

export async function refreshYouTubeToken(
  account: ConnectedAccount
): Promise<void> {
  if (!account.refreshToken) {
    throw new Error(`No refresh token for YouTube account ${account.id}`);
  }

  // Preflight BEFORE decrypt/network — never POST "undefined" as client_id.
  // This is the line the outage was made of: `process.env.GOOGLE_CLIENT_ID!`
  // stringifies to "undefined" on a service where the var is unset, and Google
  // answers `invalid_client`.
  const { clientId, clientSecret } = requireOAuthClientCredentials("YOUTUBE");

  const decryptedRefreshToken = decrypt(account.refreshToken);

  let res;
  try {
    res = await axios.post(
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: decryptedRefreshToken,
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );
  } catch (err) {
    throw classifyRefreshFailure("YOUTUBE", err) ?? err;
  }
  const bodyFault = classifyRefreshFailure("YOUTUBE", res.data);
  if (bodyFault) throw bodyFault;

  // Google rotates the refresh token only occasionally — keep the existing one if not returned.
  const { access_token, expires_in, refresh_token } = res.data;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: addSeconds(new Date(), expires_in),
      ...(refresh_token ? { refreshToken: encrypt(refresh_token) } : {}),
    },
  });
}

// ─── Dispatcher ──────────────────────────────────────────────────────────────

export async function refreshAccountToken(
  account: ConnectedAccount
): Promise<void> {
  // ⛔ AGGREGATOR ROWS ARE NEVER REFRESHED BY US — the guard `ensureFreshAccountToken`
  // (the sync path, 30 lines down) has always had and this dispatcher never did.
  //
  // POST_FOR_ME / OUTSTAND hold and rotate the real platform credential
  // themselves; our `accessToken` is a marker (lib/providers/placeholder-token.ts)
  // and our `tokenExpiresAt` is meaningless for them. Without this, a PFM row
  // carrying a stale `tokenExpiresAt` (the shape a direct→PFM migration leaves
  // behind) took the publish worker's `tokenExpiresAt < now` branch and:
  //   - TIKTOK threw "No refresh token for TikTok account …" before any provider
  //     call, silently removing the target from an otherwise-healthy publish;
  //   - FACEBOOK fell through the bare `else` below into the INSTAGRAM refresh
  //     flow and threw "Legacy decrypt failed".
  // Both surfaced to the creator as "reconnect your account" — advice that can
  // never fix it, because the next connect writes the same placeholder.
  //
  // A no-op (not a throw): every caller treats a returning refresh as success,
  // which is the truth here — there was nothing of ours to refresh.
  if (holdsPlaceholderToken(account.provider)) return;

  if (account.platform === "TIKTOK") {
    await refreshTikTokToken(account);
  } else if (account.platform === "YOUTUBE") {
    await refreshYouTubeToken(account);
  } else {
    await refreshInstagramToken(account);
  }
}

/**
 * Ensure a direct-provider account has a non-expired access token before a
 * sync, refreshing and re-reading the row when needed. Returns a fresh copy
 * of the account row — never mutates the input.
 *
 * Aggregator rows (POST_FOR_ME, OUTSTAND — lib/providers/placeholder-token.ts)
 * pass through untouched: they refresh the underlying platform token
 * themselves and our tokenExpiresAt is always null for them, so there is
 * nothing here to refresh and their accessToken is a placeholder anyway.
 *
 * Direct YouTube tokens expire after ONE HOUR, so without this every manual
 * refresh outside that window would 401 against the YouTube Data API.
 *
 * Throws when the refresh fails — callers surface "reconnect this account".
 */
export async function ensureFreshAccountToken(
  account: ConnectedAccount
): Promise<ConnectedAccount> {
  if (holdsPlaceholderToken(account.provider)) return account;
  if (!account.tokenExpiresAt || account.tokenExpiresAt > new Date()) {
    return account;
  }
  await refreshAccountToken(account);
  const fresh = await prisma.connectedAccount.findUnique({
    where: { id: account.id },
  });
  return fresh ?? account;
}

/**
 * Refresh all accounts whose tokens expire within the next 7 days.
 * Called by the cron worker daily.
 */
export async function refreshExpiringTokens(): Promise<void> {
  const threshold = addDays(new Date(), 7);

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      tokenExpiresAt: { lte: threshold },
      disconnectedAt: null, // skip disconnected accounts
    },
  });

  const failedAccounts: Array<{ account: ConnectedAccount; error: unknown }> = [];
  // CONFIG-class failures are held SEPARATELY and never reach the email
  // fan-out below: the remediation is an operator setting an env var, so
  // telling the user to reconnect is not merely useless, it is actively
  // misleading (and it burns the one signal we have for a real dead grant).
  const configFailures: Array<{
    account: ConnectedAccount;
    error: TokenRefreshAuthError;
  }> = [];

  for (const account of accounts) {
    try {
      await refreshAccountToken(account);
      console.log(`[token-refresh] Refreshed ${account.platform} @${account.username}`);
    } catch (err) {
      // Sanitize: AxiosError serializes its `config.params` which contains
      // the live access token (TikTok refresh_token, IG access_token, etc).
      // Logging the raw `err` object would leak it to Railway logs. Log
      // err.message only.
      const safeMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `[token-refresh] Failed for ${account.platform} @${account.username}: ${safeMessage}`,
      );
      if (isTokenRefreshAuthError(err) && err.kind === "CONFIG") {
        configFailures.push({ account, error: err });
      } else {
        failedAccounts.push({ account, error: err });
      }
    }
  }

  // ── OPERATOR-fixable config faults ────────────────────────────────────────
  // One CRITICAL alert per affected platform, entity-scoped by platform so a
  // persistent misconfiguration dedupes into occurrenceCount across nightly
  // runs instead of opening a new incident every 24 h.
  if (configFailures.length > 0) {
    const byPlatform = new Map<string, typeof configFailures>();
    for (const failure of configFailures) {
      const list = byPlatform.get(failure.account.platform) ?? [];
      list.push(failure);
      byPlatform.set(failure.account.platform, list);
    }
    for (const [platform, failures] of byPlatform) {
      const first = failures[0].error;
      const cause = describeTokenRefreshAuthFailure(first);
      console.error(
        `[token-refresh] CONFIG FAULT — ${failures.length} ${platform} account(s) could not be ` +
          `refreshed because OUR OAuth client is misconfigured (${first.providerError}). ${cause}`,
      );
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.CRON_TOKEN_REFRESH,
        code: ALERT_CODES.TOKEN_REFRESH_CONFIG_FAILED,
        message:
          `${platform} token refresh is BROKEN for ${failures.length} account(s) — ` +
          `our OAuth client is misconfigured on this service (${first.providerError}). ` +
          `${cause} Affected users were NOT emailed: reconnecting would not fix this.`,
        error: first,
        entityType: "platform",
        entityId: platform,
        context: {
          platform,
          providerError: first.providerError,
          kind: first.kind,
          operatorFixable: true,
          affectedAccounts: failures.length,
          affectedUsers: new Set(failures.map((f) => f.account.userId)).size,
          requiredEnvVars:
            platform in REFRESH_OAUTH_ENV_VARS
              ? REFRESH_OAUTH_ENV_VARS[platform as OAuthRefreshPlatform]
              : [],
          cause,
        },
      }).catch(() => {
        // recordAlert is self-bounded and contractually non-throwing; never let
        // alerting failure abort the rest of the sweep.
      });
    }
  }

  // ── ...and clearing them again ────────────────────────────────────────────
  // The CONFIG alert above says "our OAuth client is misconfigured on this
  // service". The moment a platform gets through a sweep with an account
  // attempted and no CONFIG fault, that statement is false: the env vars were
  // fixed. Nothing else ever closed the row, so a corrected secret left a
  // CRITICAL re-notifying every digest until a human cleared it by hand.
  //
  // The evidence is per PLATFORM, and so is the fingerprint: the raise scopes
  // to entityType "platform" / entityId platform, and this uses the identical
  // tuple. TikTok recovering therefore cannot clear a still-broken Instagram
  // row. `attempted` comes from THIS run's account list, so a platform with no
  // accounts to refresh is silence, not proof, and is skipped.
  const configFailedPlatforms = new Set(configFailures.map((f) => f.account.platform));
  const attemptedPlatforms = new Set(accounts.map((a) => a.platform));
  for (const platform of attemptedPlatforms) {
    if (configFailedPlatforms.has(platform)) continue;
    await resolveAlert({
      source: ALERT_SOURCES.CRON_TOKEN_REFRESH,
      code: ALERT_CODES.TOKEN_REFRESH_CONFIG_FAILED,
      entityType: "platform",
      entityId: platform,
    }).catch(() => {
      // Belt-and-braces. resolveAlert is contractually non-throwing and
      // self-bounded, but alert hygiene must NEVER be able to fail a path
      // that already moved money or already imported a file.
    });
  }

  // Send alert emails for accounts whose refresh failed for a reason the USER
  // can actually act on (dead grant, transient provider failure).
  if (failedAccounts.length > 0) {
    const byUser = new Map<string, { email: string; items: Array<{ platform: string; username: string; daysUntilExpiry: number }> }>();

    for (const { account } of failedAccounts) {
      const user = await prisma.user.findUnique({
        where: { id: account.userId },
        select: { email: true },
      });
      if (!user?.email) continue;

      const entry = byUser.get(account.userId) ?? { email: user.email, items: [] };
      const daysLeft = account.tokenExpiresAt
        ? Math.max(0, Math.ceil((account.tokenExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : 0;
      entry.items.push({
        platform: account.platform,
        username: account.username,
        daysUntilExpiry: daysLeft,
      });
      byUser.set(account.userId, entry);
    }

    for (const [, { email, items }] of byUser) {
      await sendTokenExpiryEmail(email, items).catch((e) =>
        console.error(`[token-refresh] Failed to send alert email to ${email}:`, e)
      );
    }
  }
}

/**
 * Token refresh utilities for TikTok, Instagram, and YouTube.
 *
 * TikTok access tokens expire after 24 hours; refresh tokens after 365 days.
 * Instagram long-lived tokens expire after 60 days and can be refreshed within that window.
 * YouTube (Google) access tokens expire after 1 hour; refresh tokens are long-lived.
 */
import axios from "axios";
import dayjs from "dayjs";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encrypt";
import type { ConnectedAccount } from "@prisma/client";
import { sendTokenExpiryEmail } from "@/lib/notifications";

// ─── TikTok ──────────────────────────────────────────────────────────────────

export async function refreshTikTokToken(
  account: ConnectedAccount
): Promise<void> {
  if (!account.refreshToken) {
    throw new Error(`No refresh token for TikTok account ${account.id}`);
  }

  const decryptedRefreshToken = decrypt(account.refreshToken);

  const res = await axios.post(
    "https://open.tiktokapis.com/v2/oauth/token/",
    new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY!,
      client_secret: process.env.TIKTOK_CLIENT_SECRET!,
      grant_type: "refresh_token",
      refresh_token: decryptedRefreshToken,
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  const { access_token, refresh_token, expires_in } = res.data;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      refreshToken: encrypt(refresh_token),
      tokenExpiresAt: dayjs().add(expires_in, "second").toDate(),
    },
  });
}

// ─── Instagram (Facebook Login for Business) ─────────────────────────────────

/**
 * Re-exchanges a long-lived FB User access token for a fresh long-lived token.
 * Required for the Facebook Login for Business flow — `ig_refresh_token` only
 * works for the legacy Instagram Login path which we no longer use.
 *
 * Meta only allows this exchange while the existing token still has some life
 * remaining; the cron sweeps in `refreshExpiringTokens` 7 days before expiry.
 *
 * See docs/META_API_REFERENCE_2026.md section 2.
 */
export async function refreshInstagramToken(
  account: ConnectedAccount
): Promise<void> {
  const decryptedToken = decrypt(account.accessToken);

  const res = await axios.get(
    "https://graph.facebook.com/v25.0/oauth/access_token",
    {
      params: {
        grant_type: "fb_exchange_token",
        client_id: process.env.INSTAGRAM_APP_ID!,
        client_secret: process.env.INSTAGRAM_APP_SECRET!,
        fb_exchange_token: decryptedToken,
      },
    }
  );

  const { access_token, expires_in } = res.data;
  // Validate response shape — if Meta returned an error body, access_token is
  // undefined; encrypting undefined would corrupt the row for every IG account.
  if (typeof access_token !== "string" || access_token.length === 0) {
    throw new Error(
      `[token-refresh] Empty access_token in IG refresh response: ${JSON.stringify(res.data)}`,
    );
  }

  // Long-lived FB User tokens are 60 days = 5184000s; default if missing
  const ttl: number =
    typeof expires_in === "number" && Number.isFinite(expires_in)
      ? expires_in
      : 60 * 24 * 60 * 60;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: dayjs().add(ttl, "second").toDate(),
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

  const decryptedRefreshToken = decrypt(account.refreshToken);

  const res = await axios.post(
    "https://oauth2.googleapis.com/token",
    new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      grant_type: "refresh_token",
      refresh_token: decryptedRefreshToken,
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  // Google rotates the refresh token only occasionally — keep the existing one if not returned.
  const { access_token, expires_in, refresh_token } = res.data;

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: dayjs().add(expires_in, "second").toDate(),
      ...(refresh_token ? { refreshToken: encrypt(refresh_token) } : {}),
    },
  });
}

// ─── Dispatcher ──────────────────────────────────────────────────────────────

export async function refreshAccountToken(
  account: ConnectedAccount
): Promise<void> {
  if (account.platform === "TIKTOK") {
    await refreshTikTokToken(account);
  } else if (account.platform === "YOUTUBE") {
    await refreshYouTubeToken(account);
  } else {
    await refreshInstagramToken(account);
  }
}

/**
 * Refresh all accounts whose tokens expire within the next 7 days.
 * Called by the cron worker daily.
 */
export async function refreshExpiringTokens(): Promise<void> {
  const threshold = dayjs().add(7, "day").toDate();

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      tokenExpiresAt: { lte: threshold },
      disconnectedAt: null, // skip disconnected accounts
    },
  });

  const failedAccounts: Array<{ account: ConnectedAccount; error: unknown }> = [];

  for (const account of accounts) {
    try {
      await refreshAccountToken(account);
      console.log(`[token-refresh] Refreshed ${account.platform} @${account.username}`);
    } catch (err) {
      // Sanitize: AxiosError serializes its `config.params` which contains the
      // live access token as `fb_exchange_token`. Logging the raw `err` object
      // would leak the token to Railway logs. Log the message string only.
      const safeMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `[token-refresh] Failed for ${account.platform} @${account.username}: ${safeMessage}`,
      );
      failedAccounts.push({ account, error: err });
    }
  }

  // Send alert emails for accounts whose refresh failed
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

/**
 * Token refresh utilities for TikTok and Instagram.
 *
 * TikTok access tokens expire after 24 hours; refresh tokens after 365 days.
 * Instagram long-lived tokens expire after 60 days and can be refreshed within that window.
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

// ─── Instagram ───────────────────────────────────────────────────────────────

export async function refreshInstagramToken(
  account: ConnectedAccount
): Promise<void> {
  const decryptedToken = decrypt(account.accessToken);

  // Instagram Basic Display / Instagram Login API uses ig_refresh_token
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

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: dayjs().add(expires_in, "second").toDate(),
    },
  });
}

// ─── Dispatcher ──────────────────────────────────────────────────────────────

export async function refreshAccountToken(
  account: ConnectedAccount
): Promise<void> {
  if (account.platform === "TIKTOK") {
    await refreshTikTokToken(account);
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
      console.error(
        `[token-refresh] Failed for ${account.platform} @${account.username}:`,
        err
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

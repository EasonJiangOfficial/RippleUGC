/**
 * Save a YOUTUBE_DIRECT connection, converting the creator's Post for Me row
 * for the SAME channel IN PLACE.
 *
 * HOW THE ROW IS MATCHED (measured on production 2026-10-16, read-only): all
 * 154 POST_FOR_ME YouTube rows store `platformUserId` as the `UC…` channel id
 * (PFM's `user_id`, written by lib/providers/pfm-reconcile.ts and the PFM
 * webhook), and their 8,669 PlatformPost rows are keyed on the 11-character
 * YouTube video id. That is exactly what Google's `channels.list?mine=true`
 * returns here, so `(userId, YOUTUBE, channelId)` — the table's own unique key
 * — names the Post for Me row. Updating that row (never a new one) keeps every
 * PostTarget, deferred quota retry, PlatformPost, analytics link and campaign
 * link attached, and the direct sync upserts onto the same PlatformPost rows.
 *
 * ONE TRANSACTION, and it holds a per-channel advisory lock, so two users (or
 * two tabs) connecting the same channel at once cannot both pass the claim
 * check. A channel live on ANOTHER user is refused, inside the lock.
 *
 * KEPT on a converted row, deliberately:
 *   - `providerAccountId` (the PFM `spc_…` id). A target that was mid-publish
 *     on Post for Me at the moment of the switch is settled by the PFM recovery
 *     cron, which reads the TARGET's providerPostId and this id to resolve a
 *     batch (lib/posting/publish-recovery.ts); and a replay on the converted
 *     row asks Post for Me about that target's history before any direct
 *     upload (lib/posts/retry-publish.ts). The in-flight PFM upload is never
 *     cancelled and never re-sent.
 *   - `campaignId` unless the connect names one, exactly as before.
 * Tokens are AES-256-GCM via lib/encrypt.ts, as everywhere.
 */
import type { ConnectedAccount } from "@prisma/client";
import { addSeconds } from "date-fns";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { retireMatchingPublicHandle } from "@/lib/connected-account/public-handle-upgrade";

export type SaveYouTubeDirectResult =
  | {
      ok: true;
      account: ConnectedAccount;
      /** The provider the row had before, when this connect converted it. */
      convertedFrom: string | null;
    }
  | { ok: false; reason: "account_in_use" };

export async function saveYouTubeDirectConnection(args: {
  userId: string;
  channelId: string;
  username: string;
  /**
   * The channel's own handle (`snippet.customUrl`, "@name"), when known. It is
   * stored as the row's `username` (the title moves to `displayName`), because
   * the tracking-only handle rows match login rows on `username`: retiring
   * (public-handle-upgrade.ts), the D11 duplicate check (public-handle.ts) and
   * the feed tick's handlesHeldByLogin skip (public-handle-refresh.ts).
   */
  handle?: string | null;
  accessToken: string;
  refreshToken: string | undefined;
  expiresIn: number;
  campaignId: string | null;
}): Promise<SaveYouTubeDirectResult> {
  const { userId, channelId, campaignId } = args;
  const username = args.handle ?? args.username;
  const displayName = args.handle ? { displayName: args.username } : {};
  const accessToken = encrypt(args.accessToken);
  const refreshToken = args.refreshToken ? encrypt(args.refreshToken) : null;
  const tokenExpiresAt = addSeconds(new Date(), args.expiresIn);

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('youtube-direct-connect'), hashtext(${channelId}))`;

    const otherOwner = await tx.connectedAccount.findFirst({
      where: {
        platform: "YOUTUBE",
        platformUserId: channelId,
        disconnectedAt: null,
        userId: { not: userId },
      },
      select: { id: true },
    });
    if (otherOwner) return { ok: false as const, reason: "account_in_use" as const };

    const where = {
      userId_platform_platformUserId: {
        userId,
        platform: "YOUTUBE" as const,
        platformUserId: channelId,
      },
    };
    const existing = await tx.connectedAccount.findUnique({
      where,
      select: { provider: true },
    });

    const account = await tx.connectedAccount.upsert({
      where,
      create: {
        userId,
        platform: "YOUTUBE",
        platformUserId: channelId,
        username,
        ...displayName,
        provider: "YOUTUBE_DIRECT",
        accessToken,
        refreshToken,
        tokenExpiresAt,
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        username,
        ...displayName,
        provider: "YOUTUBE_DIRECT",
        accessToken,
        // Google may omit a refresh token on a repeat consent; keep ours then.
        ...(refreshToken ? { refreshToken } : {}),
        tokenExpiresAt,
        disconnectedAt: null,
        // A fresh grant on OUR client: any reconnect flag is now stale.
        needsReauthAt: null,
        campaignId: campaignId ?? undefined,
      },
    });

    // Same transaction, under the channel lock: a tracking-only row a coach
    // added for this channel's @handle retires (D10). Its writes run in a
    // savepoint and it never throws, so it cannot fail this connect.
    await retireMatchingPublicHandle(tx, {
      userId,
      platform: "YOUTUBE",
      username,
      loginAccountId: account.id,
    });

    return {
      ok: true as const,
      account,
      convertedFrom:
        existing && existing.provider !== "YOUTUBE_DIRECT" ? existing.provider : null,
    };
  });
}

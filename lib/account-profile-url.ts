/**
 * Server-side resolver for connected-account PROFILE URLs.
 *
 * The stored `ConnectedAccount.username` is NOT always the platform's URL
 * handle: for accounts synced through Post for Me, YouTube's username is the
 * channel TITLE and TikTok's is the DISPLAY NAME (PFM ships display_name, not
 * the @handle). Building `youtube.com/@Title` / `tiktok.com/@Display Name`
 * 404s. This helper produces a WORKING profile URL by using the reliable
 * identifier each platform actually needs:
 *   - YouTube → the channel id in `platformUserId` (`youtube.com/channel/UC…`)
 *   - TikTok  → the real @handle parsed from one of the account's video
 *               permalinks (`tiktok.com/@realhandle/video/…`)
 *   - Instagram / Facebook → the username (already the handle)
 *
 * One batched permalink query for ALL TikTok accounts; everything else is
 * pure. Callers attach the result to their account payloads as `profileUrl`
 * so every leaderboard / roster / detail surface renders the same correct
 * link without re-deriving it client-side.
 */
import { prisma } from "@/lib/prisma";
import { getPlatformProfileUrl } from "@/lib/platform-display";

export interface ProfileUrlAccountRow {
  /** ConnectedAccount.id — the map key. */
  id: string;
  platform: string;
  username: string | null;
  /** ConnectedAccount.platformUserId — the YouTube channel id (`UC…`). */
  platformUserId: string | null;
}

/**
 * Resolve `accountId → working profile URL (or null)` for a set of connected
 * accounts. Runs ONE `platformPost` query (latest permalink per TikTok account
 * via `distinct`); YouTube/IG/FB need no query.
 */
export async function buildProfileUrlMap(
  rows: ReadonlyArray<ProfileUrlAccountRow>,
): Promise<Map<string, string | null>> {
  const tiktokIds = rows
    .filter((r) => r.platform === "TIKTOK")
    .map((r) => r.id);

  // Latest TikTok permalink per account — its @handle is the only reliable
  // source for that account's profile URL.
  const sampleByAccount = new Map<string, string>();
  if (tiktokIds.length > 0) {
    const posts = await prisma.platformPost.findMany({
      where: {
        connectedAccountId: { in: tiktokIds },
        platform: "TIKTOK",
        permalinkUrl: { not: null },
      },
      select: { connectedAccountId: true, permalinkUrl: true },
      orderBy: { createdAt: "desc" },
      distinct: ["connectedAccountId"],
    });
    for (const p of posts) {
      if (p.permalinkUrl) sampleByAccount.set(p.connectedAccountId, p.permalinkUrl);
    }
  }

  const map = new Map<string, string | null>();
  for (const r of rows) {
    map.set(
      r.id,
      getPlatformProfileUrl(r.platform, r.username ?? "", {
        channelId: r.platformUserId,
        sampleVideoUrl: sampleByAccount.get(r.id) ?? null,
      }),
    );
  }
  return map;
}

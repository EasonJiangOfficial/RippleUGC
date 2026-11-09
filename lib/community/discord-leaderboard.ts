import { prisma } from "@/lib/prisma";
import type { DiscordEmbed } from "@/lib/discord/rest";
import { formatCompactCount } from "@/lib/format-views";
import { isProviderPlaceholderUsername } from "@/lib/platform-display";
import { groupSameVideoRows, SAME_VIDEO_SELECT, type SameVideoPostRow } from "@/lib/org/same-video-rows";

const LEADERBOARD_HOUR_UTC = 16;
const LEADERBOARD_LIMIT = 10;

export function getLeaderboardSlot(now: Date): Date | null {
  if (now.getUTCHours() < LEADERBOARD_HOUR_UTC) return null;
  const slot = new Date(now);
  slot.setUTCHours(LEADERBOARD_HOUR_UTC, 0, 0, 0);
  return slot;
}

export interface LeaderboardPostRow extends SameVideoPostRow {
  connectedAccount: SameVideoPostRow["connectedAccount"] & { platformUserId?: string; user: { name: string | null; image?: string | null } };
}

export interface LeaderboardEntry {
  name: string;
  views: number;
  posts: number;
  instagramUrl: string | null;
  imageHandle?: string;
  /** Private render input. Never included in the Discord embed payload. */
  avatar?: { creatorId: string; source: string };
}

/** A public post permalink only. Drop tracking parameters and reject markdown/host injection. */
function instagramPostLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      !["instagram.com", "www.instagram.com"].includes(parsed.host) ||
      parsed.username || parsed.password
    ) return null;
    const match = parsed.pathname.match(/^\/(?:(?:[\w.]+)\/)?(p|reel|reels|tv)\/([\w-]{1,32})\/?$/);
    return match ? `https://www.instagram.com/${match[1] === "reels" ? "reel" : match[1]}/${match[2]}/` : null;
  } catch {
    return null;
  }
}

export function rankLeaderboardPosts(
  posts: readonly LeaderboardPostRow[],
): Array<LeaderboardEntry & { creatorId: string }> {
  const byCreator = new Map<string, LeaderboardPostRow[]>();
  for (const post of posts) {
    const id = post.connectedAccount.userId;
    const current = byCreator.get(id);
    if (current) current.push(post);
    else byCreator.set(id, [post]);
  }
  return [...byCreator].map(([id, rows]) => {
    const videos = groupSameVideoRows(rows);
    let best: { url: string; views: number } | undefined;
    for (const row of rows) {
      if (row.platform !== "INSTAGRAM") continue;
      const url = instagramPostLink(row.permalinkUrl);
      if (!url) continue;
      const views = row.viewCount ?? 0;
      if (!best || views > best.views || (views === best.views && url < best.url)) {
        best = { url, views };
      }
    }
    const avatarSource = rows[0].connectedAccount.user.image;
    return {
      id,
      avatar: avatarSource ? { creatorId: id, source: avatarSource } : undefined,
      name: rows[0].connectedAccount.user.name ?? "Creator",
      views: videos.reduce((sum, video) => sum + video.totals.views, 0),
      posts: videos.length,
      instagramUrl: best?.url ?? null,
      imageHandle: rows
        .flatMap(({ connectedAccount: account }) => {
          const handle = account.username?.trim().replace(/^@+/, "");
          return handle && /^[a-z0-9_.-]{1,50}$/i.test(handle) &&
            handle !== account.platformUserId && !isProviderPlaceholderUsername(handle) ? [handle] : [];
        })
        .sort()[0],
    };
  })
    .sort((a, b) => b.views - a.views || b.posts - a.posts || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .slice(0, LEADERBOARD_LIMIT)
    .map(({ id, ...entry }) => ({ ...entry, creatorId: id }));
}

/**
 * Same window and counting as the Coaching 30-day leaderboard: UTC calendar
 * days (today and 29 prior), cross-campaign for current community members,
 * connected accounts only, a video counted once at its best platform.
 * Read only roster identity, public permalinks and view metrics. Avatar
 * sources stay in the renderer; no signed URLs or object keys go to Discord.
 */
export async function loadDiscordLeaderboard(communityId: string, slot: Date) {
  const start = new Date(slot);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - 29);
  const posts = await prisma.platformPost.findMany({
    where: {
      postedAt: { gte: start, lte: slot },
      connectedAccount: {
        disconnectedAt: null,
        user: { creatorMemberships: { some: { brandId: communityId } } },
      },
    },
    select: {
      ...SAME_VIDEO_SELECT,
      connectedAccount: {
        select: { ...SAME_VIDEO_SELECT.connectedAccount.select, platformUserId: true, user: { select: { name: true, image: true } } },
      },
    },
  });
  return rankLeaderboardPosts(posts);
}

function displayText(value: string, max: number, fallback: string): string {
  // Avoid display-name markup, new lines and mention lookalikes in a shared channel.
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/[\\`*_~|<>\[\]]/gu, "")
    .replaceAll("@", "＠")
    .trim();
  return Array.from(cleaned).slice(0, max).join("") || fallback;
}

export function buildLeaderboardEmbed(
  orgName: string,
  ranked: readonly LeaderboardEntry[],
  slot: Date,
): DiscordEmbed {
  return {
    title: `🏆 Leaderboard · ${displayText(orgName, 90, "Coaching")} · Last 30 days`,
    description: ranked.length === 0 ? "No synced videos from the last 30 days yet." : undefined,
    color: 0x5865f2,
    fields: ranked.slice(0, LEADERBOARD_LIMIT).map((entry, index) => ({
      name: `#${index + 1} ${displayText(entry.name, 80, "Creator")}`,
      value:
        `${formatCompactCount(entry.views)} views · ${entry.posts} ${entry.posts === 1 ? "post" : "posts"}` +
        (entry.instagramUrl ? ` · [Instagram post](${entry.instagramUrl})` : ""),
    })),
    footer: { text: "Views on videos posted in this period · best platform per video" },
    timestamp: slot.toISOString(),
  };
}

/**
 * Gamification system — XP, tiers, streaks, level calculations.
 *
 * Tier table:
 *   1 — Rookie:       0 posts
 *   2 — Creator:      5 posts + 1K views
 *   3 — Rising Star: 20 posts + 25K views
 *   4 — Influencer:  50 posts + 100K views
 *   5 — Viral:      100 posts + 500K views
 *   6 — Legend:      250 posts + 1M views
 *
 * XP rewards:
 *   Schedule a post:   +10 XP
 *   Published:         +25 XP
 *   1K views:          +50 XP
 *   10K views:        +100 XP
 *
 * Level = floor(xp / 100) + 1  (every 100 XP is a new level)
 */

import { prisma } from "@/lib/prisma";
import { differenceInCalendarDays } from "date-fns";

// ─── Tier Definitions ───────────────────────────────────────────────────────

export interface TierDef {
  readonly tier: number;
  readonly name: string;
  readonly emoji: string;
  readonly minPosts: number;
  readonly minViews: number;
  readonly color: string;
}

export const TIERS: readonly TierDef[] = [
  { tier: 1, name: "Rookie",      emoji: "🌱", minPosts: 0,   minViews: 0,       color: "#9ca3af" },
  { tier: 2, name: "Creator",     emoji: "✨", minPosts: 5,   minViews: 1_000,   color: "#60a5fa" },
  { tier: 3, name: "Rising Star", emoji: "🌟", minPosts: 20,  minViews: 25_000,  color: "#a78bfa" },
  { tier: 4, name: "Influencer",  emoji: "🔥", minPosts: 50,  minViews: 100_000, color: "#f472b6" },
  { tier: 5, name: "Viral",       emoji: "🚀", minPosts: 100, minViews: 500_000, color: "#fb923c" },
  { tier: 6, name: "Legend",      emoji: "👑", minPosts: 250, minViews: 1_000_000, color: "#fbbf24" },
] as const;

// ─── XP Constants ───────────────────────────────────────────────────────────

export const XP_REWARDS = {
  SCHEDULE: 10,
  PUBLISH: 25,
  VIEWS_1K: 50,
  VIEWS_10K: 100,
} as const;

export const XP_PER_LEVEL = 100;

// ─── Pure Helpers ───────────────────────────────────────────────────────────

/** Calculate level from XP. Level 1 starts at 0 XP. */
export function calcLevel(xp: number): number {
  return Math.floor(xp / XP_PER_LEVEL) + 1;
}

/** XP needed to complete the current level (progress within level). */
export function xpInCurrentLevel(xp: number): number {
  return xp % XP_PER_LEVEL;
}

/** Calculate tier from total published posts and total views. */
export function calcTier(publishedPosts: number, totalViews: number): number {
  let tier = 1;
  for (const t of TIERS) {
    if (publishedPosts >= t.minPosts && totalViews >= t.minViews) {
      tier = t.tier;
    }
  }
  return tier;
}

/** Get tier definition by tier number. */
export function getTierDef(tier: number): TierDef {
  return TIERS.find((t) => t.tier === tier) ?? TIERS[0];
}

/** Get the next tier def, or null if already at max. */
export function getNextTierDef(tier: number): TierDef | null {
  const next = TIERS.find((t) => t.tier === tier + 1);
  return next ?? null;
}

// ─── Streak Logic ───────────────────────────────────────────────────────────

/**
 * Update streak based on lastActiveDate.
 * Returns { streak, lastActiveDate } to persist.
 */
export function updateStreak(
  currentStreak: number,
  lastActiveDate: Date | null
): { readonly streak: number; readonly lastActiveDate: Date } {
  const now = new Date();

  if (!lastActiveDate) {
    return { streak: 1, lastActiveDate: now };
  }

  // Calendar-day difference (time-of-day ignored), matching the prior
  // dayjs().startOf("day").diff(..., "day") semantics.
  const diffDays = differenceInCalendarDays(now, lastActiveDate);

  if (diffDays === 0) {
    // Already active today — no change
    return { streak: currentStreak, lastActiveDate: now };
  }
  if (diffDays === 1) {
    // Consecutive day — increment
    return { streak: currentStreak + 1, lastActiveDate: now };
  }
  // Gap > 1 day — reset
  return { streak: 1, lastActiveDate: now };
}

// ─── DB Operations ──────────────────────────────────────────────────────────

/**
 * Award XP to a user and recalculate level, tier, streak.
 * Returns the updated gamification data + whether a level-up occurred.
 */
export async function awardXP(
  userId: string,
  xpAmount: number,
  options: { readonly updateStreak?: boolean } = {}
): Promise<{
  readonly xp: number;
  readonly level: number;
  readonly tier: number;
  readonly streak: number;
  readonly leveledUp: boolean;
  readonly tierChanged: boolean;
}> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      xp: true,
      level: true,
      tier: true,
      streak: true,
      lastActiveDate: true,
    },
  });

  if (!user) throw new Error("User not found");

  const newXP = user.xp + xpAmount;
  const newLevel = calcLevel(newXP);
  const leveledUp = newLevel > user.level;

  // Fetch stats for tier calculation
  const [publishedCount, viewStats] = await Promise.all([
    prisma.scheduledPost.count({
      where: { userId, status: "PUBLISHED" },
    }),
    prisma.platformPost.aggregate({
      where: { connectedAccount: { userId } },
      _sum: { viewCount: true },
    }),
  ]);

  const totalViews = viewStats._sum.viewCount ?? 0;
  const newTier = calcTier(publishedCount, totalViews);
  const tierChanged = newTier !== user.tier;

  // Streak update
  const streakData = options.updateStreak
    ? updateStreak(user.streak, user.lastActiveDate)
    : { streak: user.streak, lastActiveDate: user.lastActiveDate ?? new Date() };

  await prisma.user.update({
    where: { id: userId },
    data: {
      xp: newXP,
      level: newLevel,
      tier: newTier,
      streak: streakData.streak,
      lastActiveDate: streakData.lastActiveDate,
    },
  });

  return {
    xp: newXP,
    level: newLevel,
    tier: newTier,
    streak: streakData.streak,
    leveledUp,
    tierChanged,
  };
}

/**
 * Get full gamification state for a user (for API/dashboard).
 */
export async function getGamificationData(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      xp: true,
      level: true,
      tier: true,
      streak: true,
      lastActiveDate: true,
      soundEnabled: true,
    },
  });

  if (!user) return null;

  const tierDef = getTierDef(user.tier);
  const nextTierDef = getNextTierDef(user.tier);

  // Fetch progress toward next tier
  const [publishedCount, viewStats] = await Promise.all([
    prisma.scheduledPost.count({
      where: { userId, status: "PUBLISHED" },
    }),
    prisma.platformPost.aggregate({
      where: { connectedAccount: { userId } },
      _sum: { viewCount: true },
    }),
  ]);

  const totalViews = viewStats._sum.viewCount ?? 0;

  // Check if streak is still valid (not broken)
  const streakValid =
    user.lastActiveDate &&
    differenceInCalendarDays(new Date(), user.lastActiveDate) <= 1;

  return {
    xp: user.xp,
    level: user.level,
    xpInLevel: xpInCurrentLevel(user.xp),
    xpPerLevel: XP_PER_LEVEL,
    tier: user.tier,
    tierName: tierDef.name,
    tierEmoji: tierDef.emoji,
    tierColor: tierDef.color,
    nextTier: nextTierDef
      ? {
          name: nextTierDef.name,
          emoji: nextTierDef.emoji,
          minPosts: nextTierDef.minPosts,
          minViews: nextTierDef.minViews,
        }
      : null,
    streak: streakValid ? user.streak : 0,
    streakActive: !!streakValid,
    soundEnabled: user.soundEnabled,
    publishedPosts: publishedCount,
    totalViews,
  };
}

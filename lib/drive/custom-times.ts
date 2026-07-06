/**
 * Shared helpers for Drive watch-folder custom post times.
 *
 * The planner UI and the worker both need the same "even 9am–9pm spread"
 * when a campaign's videos/day target changes. Keeping one implementation
 * avoids the worker scheduling 3/day while Campaign.dailyVideos says 6.
 */
import { prisma } from "@/lib/prisma";

/** Evenly spaced HH:MM slots from 09:00 toward 21:00 — mirrors create/page.tsx. */
export function buildEvenSpreadCustomTimes(dailyVideos: number): string[] {
  if (dailyVideos <= 0) return [];
  const startHour = 9;
  const endHour = 21;
  const step = Math.max(1, Math.floor((endHour - startHour) / dailyVideos));
  const times: string[] = [];
  for (let i = 0; i < dailyVideos; i++) {
    const hour = Math.min(endHour, startHour + i * step);
    times.push(`${String(hour).padStart(2, "0")}:00`);
  }
  return times;
}

export function customTimesJson(dailyVideos: number): string {
  return JSON.stringify(buildEvenSpreadCustomTimes(dailyVideos));
}

/**
 * When a campaign's dailyVideos changes, refresh saved custom-times folders
 * so the DB matches the target (custom-times mode only — interval mode reads
 * dailyVideos directly). Best-effort: callers swallow errors.
 */
export async function syncDriveCustomTimesForCampaigns(
  campaignIds: readonly string[],
  dailyVideos: number,
): Promise<number> {
  if (campaignIds.length === 0 || dailyVideos <= 0) return 0;
  const result = await prisma.driveWatchFolder.updateMany({
    where: {
      campaignId: { in: [...campaignIds] },
      customTimes: { not: null },
    },
    data: { customTimes: customTimesJson(dailyVideos) },
  });
  return result.count;
}

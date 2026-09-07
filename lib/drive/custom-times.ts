/**
 * Shared helpers for Drive watch-folder custom post times.
 *
 * The planner UI and the worker both need the same "even 9am–9pm spread"
 * when a campaign's videos/day target changes. Keeping one implementation
 * avoids the worker scheduling 3/day while Campaign.dailyVideos says 6.
 */
import { prisma } from "@/lib/prisma";
// The spread itself lives in the PURE window module so the "use client" Drive
// panel can share it without dragging `prisma` (imported above) into the
// browser bundle. Re-exported so every existing caller of this module keeps
// working unchanged.
export { buildEvenSpreadCustomTimes } from "@/lib/drive/post-window";
import { buildEvenSpreadCustomTimes } from "@/lib/drive/post-window";

export function customTimesJson(
  dailyVideos: number,
  windowStartHour?: number | null,
  windowEndHour?: number | null,
): string {
  return JSON.stringify(
    buildEvenSpreadCustomTimes(dailyVideos, windowStartHour, windowEndHour),
  );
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

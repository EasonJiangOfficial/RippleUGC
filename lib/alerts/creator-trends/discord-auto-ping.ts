/**
 * Discord auto-ping bridge for creator-trend WIN alerts.
 */
import { autoPingWin } from "@/lib/alerts/auto-ping";
import type { WinsAlertType } from "@/lib/alerts/alert-routing";
import type { CandidateAlert, CreatorTrendAlertType } from "./types";

export const TREND_WIN_DISCORD_TYPES: Partial<
  Record<CreatorTrendAlertType, WinsAlertType>
> = {
  VIRAL_VELOCITY: "viral-velocity",
};

export async function autoPingTrendWins(
  orgId: string,
  fired: readonly CandidateAlert[],
): Promise<number> {
  let pinged = 0;
  for (const alert of fired) {
    const routable = TREND_WIN_DISCORD_TYPES[alert.alertType];
    if (!routable) continue;
    const postViews =
      typeof alert.context.postViews === "number" ? alert.context.postViews : null;
    const viewsPerHour =
      typeof alert.context.viewsPerHour === "number"
        ? alert.context.viewsPerHour
        : null;
    const fields =
      postViews != null
        ? [
            {
              name: "Views",
              value: postViews.toLocaleString("en-US"),
              inline: true,
            },
            ...(viewsPerHour != null
              ? [
                  {
                    name: "Velocity",
                    value: `${viewsPerHour.toLocaleString("en-US")}/hr`,
                    inline: true,
                  },
                ]
              : []),
          ]
        : undefined;
    if (
      await autoPingWin({
        orgId,
        alertType: routable,
        title: alert.title,
        body: alert.message,
        fields,
      })
    ) {
      pinged += 1;
    }
  }
  return pinged;
}

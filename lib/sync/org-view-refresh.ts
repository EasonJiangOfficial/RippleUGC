import { subDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { resolveViewFreezeDays } from "@/lib/view-freeze";

const ORG_VIEW_REFRESH_MS = 14 * 24 * 60 * 60 * 1000;

/** The sync writers freeze after the configured number of complete local days. */
export function viewCountingLookbackStart(now: Date, freezeDays: number): Date {
  return subDays(now, freezeDays + 1);
}

/** Keep every post whose views can still count, including the last partial day. */
export function orgViewRefreshCutoff(now: Date, freezeDays: number): Date {
  return new Date(Math.min(
    now.getTime() - ORG_VIEW_REFRESH_MS,
    viewCountingLookbackStart(now, freezeDays).getTime(),
  ));
}


/** For providers that can narrow the feed before they read any post details. */
export async function loadOrgViewRefreshCutoff(
  accountId: string,
  now: Date,
  siteFreezeDays?: number,
): Promise<Date> {
  const account = await prisma.connectedAccount.findUnique({
    where: { id: accountId },
    select: { campaign: { select: { viewFreezeDays: true } } },
  });
  return orgViewRefreshCutoff(now, resolveViewFreezeDays(
    account?.campaign?.viewFreezeDays,
    siteFreezeDays ?? (await getSiteSettings()).viewFreezeDays,
  ));
}

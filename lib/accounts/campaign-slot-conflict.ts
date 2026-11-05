/**
 * The one 409 message for "this campaign already has that platform".
 *
 * Written once because it is returned from TWO routes — PATCH
 * /api/accounts/[id] and POST /api/campaigns/[id]/accounts — and they had
 * drifted into identical copies of the same sentence. Both said "a instagram
 * account ... Remove it first": ungrammatical, and it named a control that
 * did not exist (the accounts card rendered Reconnect INSTEAD OF Disconnect
 * for any flagged row, which under the Post for Me cutover is every row). The
 * button is now always rendered, so the instruction is followable — and it
 * names the button's actual label.
 */
import type { Platform, Prisma } from "@prisma/client";
import { formatHandle } from "@/lib/platform-display";
import { platformLabel } from "@/lib/community/platform-labels";
import { sameRailWhere } from "@/lib/connected-account/rails";

/**
 * The live account that holds `platform` on `campaignId` on the SAME rail as
 * the account being bound (`apiRail`: it has an OAuth token), other than that
 * account. A boosted deal's partner handle and the creator's own login account
 * for one platform are two different slots (rails.ts sameRailWhere).
 *
 * The ONE holder predicate: the student's attach and Page switch
 * (app/api/campaigns/[id]/accounts) and a coach's assign
 * (lib/org/member-account-edit.ts) all ask it.
 */
export function campaignPlatformHolderWhere(args: {
  campaignId: string;
  platform: Platform | string;
  accountId: string;
  apiRail: boolean;
}): Prisma.ConnectedAccountWhereInput {
  return {
    campaignId: args.campaignId,
    platform: args.platform as Platform,
    disconnectedAt: null,
    id: { not: args.accountId },
    ...sameRailWhere(args.apiRail),
  };
}

export function campaignPlatformTakenMessage(
  platform: string,
  existingUsername: string,
): string {
  return `This UGC deal already has ${platformLabel(platform)} connected (${formatHandle(existingUsername)}). Disconnect that account first, then try again.`;
}

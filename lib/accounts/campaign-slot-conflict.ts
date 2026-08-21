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
import { formatHandle } from "@/lib/platform-display";
import { platformLabel } from "@/lib/community/platform-labels";

export function campaignPlatformTakenMessage(
  platform: string,
  existingUsername: string,
): string {
  return `This campaign already has ${platformLabel(platform)} connected (${formatHandle(existingUsername)}). Disconnect that account first, then try again.`;
}

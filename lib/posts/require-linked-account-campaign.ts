/**
 * lib/posts/require-linked-account-campaign.ts — THE ACCOUNTS GATE.
 *
 * Owner, 2026-08-14, verbatim: "if theres no connected accounts obviously
 * dont allow posting or planning, there need to be at least 1 camapign with
 * linked accounts."
 *
 * ⚠️ THE PRECONDITION IS THE JOIN, NOT TWO INDEPENDENT COUNTS. A campaign
 * that exists with nothing connected to it, or a connected account that was
 * never attached to any campaign (the raw account-level connect flow —
 * `lib/oauth-pfm-pending-attach.ts` is explicit that it "must never write a
 * campaignId" — is a normal, common state) does NOT satisfy this. Only a
 * `ConnectedAccount` row that is BOTH live (`disconnectedAt: null`) AND bound
 * to a non-archived campaign (`campaignId` set) counts. Do not "simplify"
 * this to `campaignCount > 0 || accountCount > 0` — that is exactly the state
 * that produced the bug below.
 *
 * ⚠️ THIS IS NOT COSMETIC — IT PREVENTS A REAL PRODUCTION BUG. Production
 * holds 1,334 overdue `ScheduledPost` rows with no video and no
 * `PostTarget` at all: planner grid rows that could never publish because
 * nothing was ever linked to the campaign that generated them. This gate is
 * the front door; `lib/posts/ensure-daily-rows.ts` carries the matching
 * per-campaign filter so the daily auto-fill cron cannot manufacture more
 * of the same rows for a campaign nothing is connected to.
 *
 * VIEW vs CREATE (owner directive not to lock out existing users): this gate
 * is called ONLY from creation routes — `POST /api/posts`, `POST
 * /api/posts/draft`, `POST /api/posts/batch-plan`, the draft→real-post
 * transition in `PATCH /api/posts/[id]`, and the Drive batch importer. No GET
 * route calls it — a creator whose only linked account has since
 * disconnected must still be able to see their own planner and existing
 * posts, never be bricked out of viewing their own work.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sameRailWhere } from "@/lib/connected-account/rails";

/**
 * ⚠️ AN ACCOUNT RIPPLE CAN POST FROM (2026-11-03). A tracking-only account (a
 * coach added it by username) is live and bound to a deal but has no login, so
 * it unlocks what READS data and never what POSTS. Asked with
 * `sameRailWhere(true)` — the token, in SQL, never projected.
 */
export async function hasLinkedAccountCampaign(userId: string): Promise<boolean> {
  const count = await prisma.connectedAccount.count({
    where: {
      userId,
      disconnectedAt: null,
      campaignId: { not: null },
      campaign: { archivedAt: null },
      ...sameRailWhere(true),
    },
  });
  return count > 0;
}

/**
 * The refusal body, shared verbatim by every creation route so a creator
 * never reads two different explanations for the same block. `nextHref` is
 * `/campaigns` — the same destination the onboarding roadmap's own
 * "campaign" step already points to
 * (`lib/creator/onboarding-roadmap-shared.ts`).
 */
export const LINKED_ACCOUNT_CAMPAIGN_REFUSAL = Object.freeze({
  error:
    "You need a campaign with a connected account before you can plan or post. Set one up at /campaigns.",
  code: "NO_LINKED_ACCOUNT_CAMPAIGN",
  nextHref: "/campaigns",
} as const);

/**
 * Route-friendly wrapper: `null` when the gate passes, a ready 403 response
 * when it does not. Every creation route calls it the same way:
 *
 *   const refusal = await requireLinkedAccountCampaign(userId);
 *   if (refusal) return refusal;
 */
export async function requireLinkedAccountCampaign(
  userId: string,
): Promise<NextResponse | null> {
  if (await hasLinkedAccountCampaign(userId)) return null;
  return NextResponse.json(LINKED_ACCOUNT_CAMPAIGN_REFUSAL, { status: 403 });
}

/**
 * Tell a creator their remaining credits are held while on an unmetered plan.
 *
 * LITE / FREE hide the ledger on purpose (Q8). That is correct for an account
 * that never held money, and blinding for one that just downgraded with a
 * leftover balance. The fix is a notification at the transition — not a LITE
 * credit UI.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";

export async function notifyHeldCreditsOnUnmeteredPlan(
  userId: string,
  plan: string,
  /** Subscription id (or another one-cycle key). Same sub must not re-notify. */
  cycleKey: string,
): Promise<void> {
  const account = await prisma.creditAccount.findUnique({
    where: { userId },
    select: { balanceCredits: true },
  });
  const balance = account?.balanceCredits.toNumber() ?? 0;
  if (balance <= 0) return;

  await createNotification({
    userId,
    type: "CREDITS_HELD",
    title: "Your credits are held",
    body:
      `${balance} credit${balance === 1 ? "" : "s"} remain on this account but ` +
      `cannot be spent on ${plan}. See Billing for details or contact support about older credits.`,
    linkUrl: "/credits",
    dedupeKey: `credits-held-unmetered:${userId}:${plan}:${cycleKey}`,
  });
}

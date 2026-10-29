/**
 * Tell a creator their remaining credits are held while on an unmetered plan.
 *
 * LITE / FREE hide the ledger on purpose (Q8). That is correct for an account
 * that never held money, and blinding for one that just downgraded with a
 * leftover balance. The fix is a notification at the transition — not a LITE
 * credit UI.
 *
 * Since 2026-10-23 no plan grants credits, so a held balance is purchased
 * credits. They spend again on Pro or Max, and the link goes to Billing.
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
      balance === 1
        ? "1 credit stays on your account. It works again on Pro or Max."
        : `${balance} credits stay on your account. They work again on Pro or Max.`,
    linkUrl: "/billing",
    dedupeKey: `credits-held-unmetered:${userId}:${plan}:${cycleKey}`,
  });
}

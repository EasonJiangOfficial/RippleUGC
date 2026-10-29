/**
 * lib/editor/monthly-edit-budget.ts — THE EDITS PRO AND MAX INCLUDE EACH MONTH.
 *
 * Owner, 2026-10-23: *"Just offer editing services for Pro and Max. Don't
 * offer any credits."* / *"I want the credit packs live so people can buy
 * editing if they want"*. An admin sets the limit per plan
 * (`SiteSettings.proMonthlyEditLimit` / `maxMonthlyEditLimit`, NULL =
 * unlimited, 0 = editing paused). An edit inside it costs nothing; an edit
 * over it is debited from purchased credits by `createEditRequest`.
 *
 * ⚠️ THE COUNT IS ONLY AN AUTHORITY UNDER THE CREATOR'S ADVISORY LOCK.
 * `createEditRequest` calls this AFTER `acquireTrialSubsidyLock`, inside its
 * transaction, so two tabs at limit - 1 cannot both see one edit left. Every
 * other caller (the gate the page renders) is advisory.
 *
 * WHAT COUNTS: this creator's `EditRequest` rows in the current billing period
 * (`billingPeriodStart`, the same anniversary period the credit cycle uses),
 * summed by `videoCount`, EXCEPT:
 *   · CANCELLED — nobody delivered it, so it frees its slot;
 *   · `trialSubsidised` — the free trial's own five edits are a separate cap.
 * A paid over-limit request counts too: it is still one of this month's edits.
 *
 * WORKER-SAFE: Prisma + lib/site-settings constants + pure lib/credits modules.
 */
import type { Plan, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_MONTHLY_EDIT_LIMITS, SITE_SETTINGS_UNIQUE_WHERE } from "@/lib/site-settings";
import { billingPeriodStart } from "@/lib/credits/billing-cycle";
import { isCreditExemptUser } from "@/lib/credits/plans";
import { TRIAL_SUBSIDY_EXEMPT_STATUS } from "@/lib/editor/trial-subsidy";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

export interface MonthlyEditBudgetUser {
  id: string;
  /** The billing anchor (lib/credits/billing-cycle.ts). */
  createdAt: Date;
  /** A full admin (`"ADMIN"`) is never limited. */
  adminRole?: string | null;
}

/**
 * Included edits left in this billing period, `null` when no monthly limit
 * applies (unlimited setting, ADMIN plan, full admin, or a plan without
 * editing), or `"PAUSED"` when the plan's limit is 0 (editing paused: no
 * edit is sent and none is sold). A literal, not an imported const, because
 * many suites replace this module with a `vi.mock` factory.
 */
export async function remainingMonthlyEdits(
  client: PrismaOrTx,
  user: MonthlyEditBudgetUser,
  plan: Plan,
  now: Date = new Date(),
): Promise<number | null | "PAUSED"> {
  if (isCreditExemptUser(user)) return null;
  if (plan !== "PRO" && plan !== "MAX") return null;

  // Fresh (no cache): an admin who changes the limit must see it on the next
  // submit. Read through `client`, not the module prisma: inside
  // createEditRequest's transaction a second pool connection would be held
  // alongside the locked tx connection, and a burst of sends could exhaust
  // the pool.
  const settings =
    (await client.siteSettings.findUnique({
      where: SITE_SETTINGS_UNIQUE_WHERE,
      select: { proMonthlyEditLimit: true, maxMonthlyEditLimit: true },
    })) ?? DEFAULT_MONTHLY_EDIT_LIMITS;
  const limit = plan === "PRO" ? settings.proMonthlyEditLimit : settings.maxMonthlyEditLimit;
  if (limit === null || limit === undefined) return null;
  if (limit === 0) return "PAUSED";

  const rows = await client.editRequest.findMany({
    where: {
      creatorUserId: user.id,
      status: { not: TRIAL_SUBSIDY_EXEMPT_STATUS },
      trialSubsidised: false,
      createdAt: { gte: billingPeriodStart(user, now) },
    },
    select: { videoCount: true },
  });
  const used = rows.reduce((sum, row) => sum + row.videoCount, 0);
  return Math.max(0, limit - used);
}

/**
 * Is this plan's editing paused (its monthly limit is 0)? The pack routes ask
 * this so a paused plan is never sold credits it cannot spend.
 */
export async function monthlyEditingPaused(client: PrismaOrTx, plan: Plan): Promise<boolean> {
  if (plan !== "PRO" && plan !== "MAX") return false;
  const settings =
    (await client.siteSettings.findUnique({
      where: SITE_SETTINGS_UNIQUE_WHERE,
      select: { proMonthlyEditLimit: true, maxMonthlyEditLimit: true },
    })) ?? DEFAULT_MONTHLY_EDIT_LIMITS;
  return (plan === "PRO" ? settings.proMonthlyEditLimit : settings.maxMonthlyEditLimit) === 0;
}

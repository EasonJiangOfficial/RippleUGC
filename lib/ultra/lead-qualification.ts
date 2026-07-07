/**
 * Shared Ultra application qualification + lead persistence.
 */
import { prisma } from "@/lib/prisma";
import { syncUltraWaitlistToResend } from "@/lib/email/resend-waitlist";

export interface UltraLeadInput {
  email: string;
  monthlyRevenue: number;
  deals: number;
  videosPerDay: number;
  userId?: string | null;
}

export interface UltraLeadResult {
  qualified: boolean;
  waitlisted: boolean;
  campaignCount: number;
}

export function formatUltraApplicationNotes(input: UltraLeadInput, qualified: boolean): string {
  return [
    `Monthly UGC revenue: $${input.monthlyRevenue.toLocaleString()}`,
    `Brand deals: ${input.deals}`,
    `Videos per day: ${input.videosPerDay}`,
    `Qualified at apply: ${qualified ? "yes" : "no"}`,
  ].join("\n");
}

export async function resolveUltraCampaignCount(
  userId: string | null | undefined,
  dealsFallback: number,
): Promise<number> {
  if (!userId) return dealsFallback;
  return prisma.campaign.count({
    where: { userId, archivedAt: null },
  });
}

export function isUltraQualified(
  monthlyRevenue: number,
  videosPerDay: number,
  campaignCount: number,
): boolean {
  return monthlyRevenue > 5000 && videosPerDay >= 5 && campaignCount >= 1;
}

export async function persistUltraLead(input: UltraLeadInput): Promise<UltraLeadResult> {
  const campaignCount = await resolveUltraCampaignCount(input.userId, input.deals);
  const qualified = isUltraQualified(
    input.monthlyRevenue,
    input.videosPerDay,
    campaignCount,
  );

  await prisma.ultraLead.create({
    data: {
      email: input.email.trim().toLowerCase(),
      monthlyRevenue: input.monthlyRevenue,
      deals: input.deals,
      videosPerDay: input.videosPerDay,
      qualified,
      userId: input.userId ?? null,
    },
  });

  let waitlisted = false;
  if (qualified) {
    const waitlistEmail = input.email.trim().toLowerCase();
    try {
      await prisma.ultraWaitlist.upsert({
        where: { email: waitlistEmail },
        create: { email: waitlistEmail, userId: input.userId ?? null },
        update: input.userId ? { userId: input.userId } : {},
      });
      waitlisted = true;
      await syncUltraWaitlistToResend({ email: waitlistEmail, userId: input.userId ?? null });
    } catch {
      /* best-effort */
    }
  }

  return { qualified, waitlisted, campaignCount };
}

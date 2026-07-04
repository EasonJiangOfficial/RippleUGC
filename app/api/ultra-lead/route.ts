/**
 * POST /api/ultra-lead — capture an "Apply for Ultra" application.
 *
 * Public (no auth required — prospects may be logged out). If a session
 * exists we stamp userId and use their real campaign count as the "has a
 * campaign" signal; otherwise we trust the form's deal count as a proxy.
 *
 * Qualification (owner 2026-07-02): monthlyRevenue > 5000 AND videosPerDay
 * >= 5 AND at least one deal/campaign. Qualified applicants are added to the
 * Ultra WAITLIST (deduped by email) and see a "you're on the waitlist"
 * confirmation; the rest get a friendly hold message.
 *
 * NOTE (owner 2026-07-03): the Calendly booking redirect is intentionally
 * disabled — qualified applicants now join the waitlist. The owner will
 * re-wire Calendly in a few weeks; the redirect is preserved (commented) below.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { syncUltraWaitlistToResend } from "@/lib/email/resend-waitlist";

// TODO(owner, Calendly — ~few weeks): re-enable the Calendly booking redirect
// for qualified applicants. Until then, qualified applicants join the Ultra
// waitlist (UltraWaitlist) instead of being bounced to this link.
// const CALENDLY_URL = "https://calendly.com/feolaofficial06/60min";

const schema = z
  .object({
    email: z.string().email(),
    monthlyRevenue: z.number().int().min(0).max(100_000_000),
    deals: z.number().int().min(0).max(100_000),
    videosPerDay: z.number().int().min(0).max(1000),
  })
  .strict();

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const { email, monthlyRevenue, deals, videosPerDay } = parsed.data;

  // Logged-in applicants: use their real active-campaign count as the
  // "has at least one campaign" signal; logged-out fall back to the form.
  let userId: string | null = null;
  let campaignCount = deals;
  try {
    const session = await getServerSession(authOptions);
    const sid = (session?.user as { id?: string } | undefined)?.id;
    if (sid) {
      userId = sid;
      campaignCount = await prisma.campaign.count({
        where: { userId: sid, archivedAt: null },
      });
    }
  } catch {
    /* anonymous — keep the form-provided proxy */
  }

  const qualified =
    monthlyRevenue > 5000 && videosPerDay >= 5 && campaignCount >= 1;

  await prisma.ultraLead.create({
    data: { email, monthlyRevenue, deals, videosPerDay, qualified, userId },
  });

  // Qualified applicants join the Ultra waitlist (deduped by email — a repeat
  // application just refreshes the row). We stamp userId when we know it so the
  // team can tie the entry back to an account. Best-effort: the UltraLead row
  // above is the durable source of truth, so a waitlist hiccup never fails the
  // request (which would otherwise duplicate the UltraLead on double-submit).
  let waitlisted = false;
  if (qualified) {
    const waitlistEmail = email.trim().toLowerCase();
    try {
      await prisma.ultraWaitlist.upsert({
        where: { email: waitlistEmail },
        create: { email: waitlistEmail, userId },
        update: userId ? { userId } : {},
      });
      waitlisted = true;
      // Best-effort marketing sync — Postgres waitlist row above is authoritative.
      await syncUltraWaitlistToResend({ email: waitlistEmail, userId });
    } catch {
      /* best-effort — UltraLead is the source of truth */
    }
  }

  // TODO(owner, Calendly — ~few weeks): once Calendly is wired back up, return
  // the booking link again for qualified applicants, e.g.:
  //   return NextResponse.json({ qualified, waitlisted, redirectUrl: qualified ? CALENDLY_URL : null });
  return NextResponse.json({ qualified, waitlisted });
}

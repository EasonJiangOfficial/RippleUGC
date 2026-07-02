/**
 * POST /api/ultra-lead — capture an "Apply for Ultra" application.
 *
 * Public (no auth required — prospects may be logged out). If a session
 * exists we stamp userId and use their real campaign count as the "has a
 * campaign" signal; otherwise we trust the form's deal count as a proxy.
 *
 * Qualification (owner 2026-07-02): monthlyRevenue > 5000 AND videosPerDay
 * >= 5 AND at least one deal/campaign. Qualified applicants get the Calendly
 * booking link back; the rest get a friendly hold message.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

const CALENDLY_URL = "https://calendly.com/feolaofficial06/60min";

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

  return NextResponse.json({
    qualified,
    redirectUrl: qualified ? CALENDLY_URL : null,
  });
}

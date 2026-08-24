/**
 * POST /api/brand/campaigns/[id]/invite
 * Invite creators to a brand campaign by email.
 * (Email delivery will be added in a future iteration.)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";

const inviteSchema = z.object({
  emails: z
    .array(z.string().email("Each entry must be a valid email"))
    .min(1, "At least one email is required")
    .max(50, "Maximum 50 emails per request"),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // MUTATE: owner OR manager may invite creators (platform convention for
  // brand mutations). Campaign ownership is verified against the resolved
  // brandId — NOT the caller's userId (a team member never owns the row).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const { id: campaignId } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true },
  });

  if (!campaign) {
    return NextResponse.json(
      { error: "UGC Deal not found" },
      { status: 404 }
    );
  }

  if (campaign.brandId !== brand.brandId) {
    return NextResponse.json(
      { error: "You do not own this UGC deal" },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { emails } = parsed.data;

  // TODO: Send invitation emails via nodemailer
  // For now, validate and return success

  return NextResponse.json({
    success: true,
    invited: emails.length,
  });
}

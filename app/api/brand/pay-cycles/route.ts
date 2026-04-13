import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createPayCycle } from "@/lib/pay-cycle-service";

const createSchema = z.object({
  campaignId: z.string().min(1),
  frequency: z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY"]),
  periodStart: z.string().transform((s) => new Date(s)),
  periodEnd: z.string().transform((s) => new Date(s)),
});

async function requireBrandAccess(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") return false;
  return true;
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const isBrand = await requireBrandAccess(userId!);
  if (!isBrand) {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

  const campaignId = req.nextUrl.searchParams.get("campaignId");

  const payCycles = await prisma.payCycle.findMany({
    where: {
      brandId: userId!,
      ...(campaignId ? { campaignId } : {}),
    },
    include: {
      campaign: { select: { name: true, color: true } },
      entries: {
        include: { creator: { select: { name: true, image: true } } },
      },
    },
    orderBy: { periodEnd: "desc" },
  });

  return NextResponse.json(payCycles);
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const isBrand = await requireBrandAccess(userId!);
  if (!isBrand) {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { campaignId, frequency, periodStart, periodEnd } = parsed.data;

  if (periodEnd <= periodStart) {
    return NextResponse.json({ error: "Period end must be after period start" }, { status: 400 });
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true },
  });

  if (!campaign || campaign.brandId !== userId!) {
    return NextResponse.json({ error: "Campaign not found or access denied" }, { status: 404 });
  }

  const overlapping = await prisma.payCycle.findFirst({
    where: {
      campaignId,
      status: "OPEN",
      periodStart: { lte: periodEnd },
      periodEnd: { gte: periodStart },
    },
  });

  if (overlapping) {
    return NextResponse.json({ error: "An overlapping open pay cycle exists" }, { status: 409 });
  }

  const payCycle = await createPayCycle({
    campaignId,
    brandId: userId!,
    frequency,
    periodStart,
    periodEnd,
  });

  return NextResponse.json(payCycle, { status: 201 });
}

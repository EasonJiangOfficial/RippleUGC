/**
 * POST /api/ultra-lead — capture an "Apply for Ultra" application.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { persistUltraLead } from "@/lib/ultra/lead-qualification";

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

  let userId: string | null = null;
  try {
    const session = await getServerSession(authOptions);
    const sid = (session?.user as { id?: string } | undefined)?.id;
    if (sid) userId = sid;
  } catch {
    /* anonymous */
  }

  const { qualified, waitlisted } = await persistUltraLead({
    email,
    monthlyRevenue,
    deals,
    videosPerDay,
    userId,
  });

  return NextResponse.json({ qualified, waitlisted });
}

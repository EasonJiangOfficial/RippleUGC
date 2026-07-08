/**
 * POST /api/va/profile/request-change — NOTIFY-ONLY shift-change request (Inc 5,
 * plan §2.4). The VA cannot write their own shift (admin is the single writer);
 * this just fans an in-app notification out to every admin. No state machine, no
 * VaProfile write, nothing persisted beyond the notification.
 *
 * Session-gated by the /api/va/* middleware blanket + `requireVa`. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { notifyAdminsInApp } from "@/lib/notify-admins";

const bodySchema = z.object({
  message: z.string().trim().max(1000).optional(),
});

export async function POST(req: Request): Promise<NextResponse> {
  const { vaUserId, error } = await requireVa();
  if (error) return error;

  const rl = await checkRateLimit(`va-shift-change:${vaUserId}`, {
    maxRequests: 5,
    windowSec: 300,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  // Body is optional (the button may send nothing). An empty/invalid body → {}.
  let parsed: z.infer<typeof bodySchema>;
  try {
    const raw = await req.json().catch(() => ({}));
    parsed = bodySchema.parse(raw ?? {});
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const va = await prisma.user.findUnique({
    where: { id: vaUserId },
    select: { name: true, email: true },
  });
  const who = va?.name ?? va?.email ?? "A VA";
  const detail = parsed.message ? `: "${parsed.message}"` : ".";

  await notifyAdminsInApp({
    type: "VA_SHIFT_CHANGE_REQUEST",
    title: "VA shift change request",
    body: `${who} requested a change to their shift${detail}`,
    linkUrl: "/admin",
  });

  return NextResponse.json({ ok: true });
}

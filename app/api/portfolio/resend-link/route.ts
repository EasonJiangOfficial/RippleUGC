/**
 * POST /api/portfolio/resend-link
 *
 * Public, no-auth. Re-sends a status-page magic link to the email on a
 * portfolio. ALWAYS returns 200 with a generic message — it must never reveal
 * whether an email has a portfolio (no account enumeration).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/rate-limit";
import { limitResendLink } from "@/lib/portfolio/rate-limit";
import { createMagicLink, buildStatusUrl } from "@/lib/portfolio/magic-link";
import { sendMagicLinkEmail } from "@/lib/portfolio/email";

const schema = z.object({
  email: z.string().email().max(254),
});

const GENERIC_OK = {
  message:
    "If a portfolio exists for that email, a secure link is on its way.",
};

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await limitResendLink(ip);
  if (!rl.allowed) {
    // Still generic — but signal slow-down.
    return NextResponse.json(
      { error: "Too many requests. Please try again later." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // Invalid email shape — still no enumeration; respond generic 200.
    return NextResponse.json(GENERIC_OK);
  }
  const email = parsed.data.email.toLowerCase();

  try {
    // Most recent non-deleted portfolio for this email.
    const portfolio = await prisma.portfolio.findFirst({
      where: { email, status: { not: "DELETED" } },
      orderBy: { createdAt: "desc" },
      select: { id: true, formData: true },
    });

    if (portfolio) {
      const displayName =
        (portfolio.formData as { displayName?: string } | null)?.displayName ??
        "there";
      const link = await createMagicLink({
        portfolioId: portfolio.id,
        email,
        purpose: "MANAGE",
      });
      await sendMagicLinkEmail({
        to: email,
        displayName,
        statusUrl: buildStatusUrl(link.rawToken),
      });
    }
  } catch (err) {
    // Log, but never surface — the response stays generic 200.
    console.error("[portfolio/resend-link] failed:", err);
  }

  return NextResponse.json(GENERIC_OK);
}

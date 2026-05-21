/**
 * POST /api/portfolio/[id]/regenerate?token=<raw>
 *
 * Public, no-auth — authorized by a MANAGE magic-link token. Re-runs the
 * generation pipeline against the *same* Vercel project, applying only the
 * supplied feedback.
 *
 * Soft cap: at `regenerationCount >= regenLimit` (default 5) the request is
 * NOT enqueued — a REGENERATION job is created with status `NEEDS_APPROVAL`
 * for an admin to release instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyManageLink } from "@/lib/portfolio/magic-link";
import { regenerationFeedbackSchema } from "@/lib/portfolio/schema";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import { limitRegenerate } from "@/lib/portfolio/rate-limit";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401 });
  }
  const verified = await verifyManageLink(token);
  if (!verified || verified.portfolioId !== id) {
    return NextResponse.json(
      { error: "Invalid or expired link" },
      { status: 401 },
    );
  }

  const rl = await limitRegenerate(id);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many regeneration requests. Please slow down." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = regenerationFeedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid feedback" },
      { status: 400 },
    );
  }
  const { feedback } = parsed.data;

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    portfolio.status === "PENDING" ||
    portfolio.status === "GENERATING"
  ) {
    return NextResponse.json(
      { error: "A generation is already in progress" },
      { status: 409 },
    );
  }

  // Soft cap → route to admin approval rather than enqueueing.
  if (portfolio.regenerationCount >= portfolio.regenLimit) {
    await prisma.portfolioJob.create({
      data: {
        portfolioId: portfolio.id,
        type: "REGENERATION",
        status: "NEEDS_APPROVAL",
        feedback,
      },
    });
    return NextResponse.json(
      {
        queued: false,
        needsApproval: true,
        message:
          "You've reached the self-serve regeneration limit. Our team will review this request.",
      },
      { status: 202 },
    );
  }

  try {
    const { jobId } = await prisma.$transaction(async (tx) => {
      const updated = await tx.portfolio.update({
        where: { id: portfolio.id },
        data: {
          briefVersion: { increment: 1 },
          regenerationCount: { increment: 1 },
          status: "GENERATING",
        },
      });
      const job = await tx.portfolioJob.create({
        data: {
          portfolioId: updated.id,
          type: "REGENERATION",
          status: "QUEUED",
          feedback,
        },
      });
      return { jobId: job.id };
    });

    const bullJobId = await enqueuePortfolioJob({
      portfolioId: portfolio.id,
      jobId,
      type: "REGENERATION",
    });
    await prisma.portfolioJob.update({
      where: { id: jobId },
      data: { bullJobId },
    });

    return NextResponse.json({ queued: true });
  } catch (err) {
    console.error("[portfolio/regenerate] failed:", err);
    return NextResponse.json(
      { error: "Could not queue regeneration. Please try again." },
      { status: 500 },
    );
  }
}

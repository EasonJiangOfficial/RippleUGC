/**
 * POST /api/admin/portfolio-builder/portfolios/[id]/regenerate
 *
 * Admin-initiated regeneration. Re-runs the Claude Code generation pipeline
 * against the SAME Vercel project, applying the admin's edit instructions via
 * the `brief.feedback` path the worker already supports.
 *
 * UNLIMITED for admins — this deliberately bypasses the per-user
 * `regenLimit` soft cap and never routes through NEEDS_APPROVAL.
 * `regenerationCount` is still incremented so the history stays accurate.
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { adminRegenerationFeedbackSchema } from "@/lib/portfolio/schema";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;

  const body = await req.json().catch(() => null);
  const parsed = adminRegenerationFeedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid feedback" },
      { status: 400 },
    );
  }
  const { feedback, forceFreshGenerate } = parsed.data;

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Portfolio not found" }, { status: 404 });
  }
  if (portfolio.status === "PENDING" || portfolio.status === "GENERATING") {
    return NextResponse.json(
      { error: "A generation is already in progress for this portfolio" },
      { status: 409 },
    );
  }

  try {
    // No regenLimit check — admin regeneration is unlimited by design. The
    // job is created QUEUED (never NEEDS_APPROVAL) and enqueued immediately.
    const { jobId } = await prisma.$transaction(async (tx) => {
      const updated = await tx.portfolio.update({
        where: { id: portfolio.id },
        data: {
          briefVersion: { increment: 1 },
          regenerationCount: { increment: 1 },
          status: "GENERATING",
          generationError: null,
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
      // Admin escape hatch: bypass the skill-output cache so a skill-source
      // change can be verified end-to-end on a one-off retry. Default false.
      forceFreshGenerate: forceFreshGenerate === true,
    });
    await prisma.portfolioJob.update({
      where: { id: jobId },
      data: { bullJobId },
    });

    return NextResponse.json({ queued: true, jobId });
  } catch (err) {
    console.error(
      "[admin/portfolio-builder/regenerate] failed:",
      err,
    );
    return NextResponse.json(
      { error: "Could not queue regeneration. Please try again." },
      { status: 500 },
    );
  }
}

/**
 * Admin dashboard API for portfolios.
 *
 *  GET   /api/admin/portfolios?status=<status>  — list portfolios + recent jobs
 *  POST  /api/admin/portfolios                  — admin actions on a portfolio
 *        body: { id, action: "requeue" | "approve-regeneration" | "take-down"
 *                            | "delete", jobId? }
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { PortfolioStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import { computePurgeAfter } from "@/lib/portfolio/lifecycle";

const VALID_STATUSES: PortfolioStatus[] = [
  "PENDING",
  "GENERATING",
  "LIVE_TRIAL",
  "PAID",
  "GENERATION_FAILED",
  "TAKEN_DOWN",
  "DELETED",
];

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const statusParam = req.nextUrl.searchParams.get("status");
  const where =
    statusParam && VALID_STATUSES.includes(statusParam as PortfolioStatus)
      ? { status: statusParam as PortfolioStatus }
      : {};

  const portfolios = await prisma.portfolio.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      jobs: { orderBy: { createdAt: "desc" }, take: 5 },
      _count: { select: { assets: true } },
    },
  });

  return NextResponse.json({ portfolios });
}

const actionSchema = z.object({
  id: z.string().min(1),
  action: z.enum([
    "requeue",
    "approve-regeneration",
    "take-down",
    "delete",
  ]),
  jobId: z.string().min(1).optional(),
});

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { id, action, jobId } = parsed.data;

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio) {
    return NextResponse.json({ error: "Portfolio not found" }, { status: 404 });
  }

  try {
    switch (action) {
      case "requeue": {
        const job = await prisma.portfolioJob.create({
          data: { portfolioId: id, type: "INITIAL", status: "QUEUED" },
        });
        const bullJobId = await enqueuePortfolioJob({
          portfolioId: id,
          jobId: job.id,
          type: "INITIAL",
        });
        await prisma.portfolioJob.update({
          where: { id: job.id },
          data: { bullJobId },
        });
        await prisma.portfolio.update({
          where: { id },
          data: { status: "GENERATING", generationError: null },
        });
        return NextResponse.json({ requeued: true });
      }

      case "approve-regeneration": {
        if (!jobId) {
          return NextResponse.json(
            { error: "jobId is required to approve a regeneration" },
            { status: 400 },
          );
        }
        const job = await prisma.portfolioJob.findUnique({
          where: { id: jobId },
        });
        if (!job || job.portfolioId !== id || job.status !== "NEEDS_APPROVAL") {
          return NextResponse.json(
            { error: "No pending regeneration to approve" },
            { status: 409 },
          );
        }
        await prisma.portfolio.update({
          where: { id },
          data: {
            briefVersion: { increment: 1 },
            regenerationCount: { increment: 1 },
            status: "GENERATING",
          },
        });
        const bullJobId = await enqueuePortfolioJob({
          portfolioId: id,
          jobId: job.id,
          type: "REGENERATION",
        });
        await prisma.portfolioJob.update({
          where: { id: job.id },
          data: { status: "QUEUED", bullJobId },
        });
        return NextResponse.json({ approved: true });
      }

      case "take-down": {
        // Admin take-down is a moderation action — it applies to any live or
        // failed portfolio (not just expired trials), so it does NOT use the
        // narrow `recordTakeDown` lifecycle helper. Vercel alias removal is
        // performed by the worker's lifecycle sweep (it owns the deploy env).
        const now = new Date();
        await prisma.portfolio.update({
          where: { id },
          data: {
            status: "TAKEN_DOWN",
            takenDownAt: now,
            purgeAfter: computePurgeAfter(now),
          },
        });
        return NextResponse.json({ takenDown: true });
      }

      case "delete": {
        // Soft-mark DELETED — the worker purge sweep removes the Vercel
        // project + S3 assets before hard-deleting the row.
        await prisma.portfolio.update({
          where: { id },
          data: { status: "DELETED", purgeAfter: new Date() },
        });
        return NextResponse.json({ marked: true });
      }
    }
  } catch (err) {
    console.error(`[admin/portfolios] action ${action} failed:`, err);
    return NextResponse.json(
      { error: "Action failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

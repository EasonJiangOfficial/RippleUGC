/**
 * GET /api/admin/portfolio-builder/overview
 *
 * Monitoring snapshot for the Portfolio Builder admin dashboard:
 *   - portfolio counts by status
 *   - generation-job counts by status
 *   - BullMQ queue depth (best-effort — Redis may be down)
 *   - the most recent failed jobs, with their error message + portfolio
 *
 * Admin-only.
 */
import { NextResponse } from "next/server";
import type { PortfolioJobStatus, PortfolioStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { portfolioQueue } from "@/lib/portfolio/queue";

export interface PortfolioBuilderOverview {
  portfolioTotal: number;
  portfoliosByStatus: Record<string, number>;
  jobsByStatus: Record<string, number>;
  queueDepth: {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    available: boolean;
  };
  recentFailures: {
    jobId: string;
    portfolioId: string;
    slug: string;
    type: string;
    errorMessage: string | null;
    finishedAt: string | null;
    createdAt: string;
  }[];
}

const PORTFOLIO_STATUSES: PortfolioStatus[] = [
  "PENDING",
  "GENERATING",
  "LIVE_TRIAL",
  "PAID",
  "GENERATION_FAILED",
  "TAKEN_DOWN",
  "DELETED",
];

const JOB_STATUSES: PortfolioJobStatus[] = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "NEEDS_APPROVAL",
];

export async function GET() {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const [portfolioTotal, portfolioGroups, jobGroups, failedJobs] =
    await Promise.all([
      prisma.portfolio.count(),
      prisma.portfolio.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.portfolioJob.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.portfolioJob.findMany({
        where: { status: "FAILED" },
        orderBy: { createdAt: "desc" },
        take: 15,
        include: {
          portfolio: { select: { id: true, slug: true } },
        },
      }),
    ]);

  const portfoliosByStatus: Record<string, number> = {};
  for (const s of PORTFOLIO_STATUSES) portfoliosByStatus[s] = 0;
  for (const g of portfolioGroups) {
    portfoliosByStatus[g.status] = g._count._all;
  }

  const jobsByStatus: Record<string, number> = {};
  for (const s of JOB_STATUSES) jobsByStatus[s] = 0;
  for (const g of jobGroups) {
    jobsByStatus[g.status] = g._count._all;
  }

  // Queue depth is best-effort — Redis may be unavailable.
  let queueDepth: PortfolioBuilderOverview["queueDepth"] = {
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    available: false,
  };
  try {
    const counts = await portfolioQueue.getJobCounts(
      "waiting",
      "active",
      "delayed",
      "failed",
    );
    queueDepth = {
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
      available: true,
    };
  } catch (err) {
    console.error("[portfolio-builder/overview] queue counts failed:", err);
  }

  const overview: PortfolioBuilderOverview = {
    portfolioTotal,
    portfoliosByStatus,
    jobsByStatus,
    queueDepth,
    recentFailures: failedJobs.map((j) => ({
      jobId: j.id,
      portfolioId: j.portfolioId,
      slug: j.portfolio.slug,
      type: j.type,
      errorMessage: j.errorMessage,
      finishedAt: j.finishedAt?.toISOString() ?? null,
      createdAt: j.createdAt.toISOString(),
    })),
  };

  return NextResponse.json(overview);
}

/**
 * GET /api/admin/portfolio-builder/portfolios/[id]/logs?since=<ISO>&jobId=<id>
 *
 * Admin-only — returns the full log stream for a portfolio's most-recent
 * generation job by default, or for the specific `jobId` if provided.
 * Sister of /api/portfolio/[id]/logs but unrestricted to the creator's
 * latest job (admins debug failed historical jobs too).
 *
 * Also surfaces `errorPhase` + `errorContext` so the Portfolio Detail panel
 * can render the structured failure view without a second round-trip.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";

/** Admin polling can fetch more rows per request than the creator side. */
const MAX_ROWS = 1000;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;

  // Job selection: explicit `?jobId` wins; otherwise the most-recent job.
  const explicitJobId = req.nextUrl.searchParams.get("jobId");
  const job = explicitJobId
    ? await prisma.portfolioJob.findUnique({
        where: { id: explicitJobId },
        select: {
          id: true,
          portfolioId: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          durationMs: true,
          errorPhase: true,
          errorMessage: true,
          errorContext: true,
        },
      })
    : await prisma.portfolioJob.findFirst({
        where: { portfolioId: id },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          portfolioId: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          durationMs: true,
          errorPhase: true,
          errorMessage: true,
          errorContext: true,
        },
      });

  if (!job) {
    return NextResponse.json({ logs: [], job: null });
  }
  // Ownership scoping — an explicit jobId must belong to the requested portfolio.
  if (job.portfolioId !== id) {
    return NextResponse.json(
      { error: "Job does not belong to portfolio" },
      { status: 404 },
    );
  }

  const sinceParam = req.nextUrl.searchParams.get("since");
  const sinceIdParam = req.nextUrl.searchParams.get("sinceId");
  let since: Date | null = null;
  if (sinceParam) {
    const parsed = new Date(sinceParam);
    if (!Number.isNaN(parsed.getTime())) since = parsed;
  }

  // Tuple-cursor — see the creator route for the rationale. Same-ms rows
  // would otherwise be skipped on the next poll under chatty Claude output.
  const cursorWhere: Record<string, unknown> = !since
    ? {}
    : sinceIdParam
      ? {
          OR: [
            { timestamp: { gt: since } },
            { AND: [{ timestamp: since }, { id: { gt: sinceIdParam } }] },
          ],
        }
      : { timestamp: { gt: since } };

  const logs = await prisma.portfolioJobLog.findMany({
    where: {
      portfolioJobId: job.id,
      ...cursorWhere,
    },
    orderBy: [{ timestamp: "asc" }, { id: "asc" }],
    take: MAX_ROWS,
    select: { id: true, timestamp: true, level: true, message: true },
  });

  return NextResponse.json({
    job: {
      id: job.id,
      status: job.status,
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
      durationMs: job.durationMs,
      errorPhase: job.errorPhase,
      errorMessage: job.errorMessage,
      errorContext: job.errorContext,
    },
    logs: logs.map((l) => ({
      id: l.id,
      timestamp: l.timestamp.toISOString(),
      level: l.level,
      message: l.message,
    })),
  });
}

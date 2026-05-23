/**
 * GET /api/portfolio/[id]/logs?token=<raw>&since=<ISO>
 *
 * Public — authorized solely by a magic-link token whose `portfolioId`
 * matches `[id]` (same model as /api/portfolio/[id]). Streams the
 * portfolio's generation logs in chronological order. Used by the creator
 * status page to render Claude Code's work live while a generation runs.
 *
 * Auth model: magic-link OWNS the row. `since` lets the poll pick up only
 * the rows it has not seen yet (the page sends back the latest `timestamp`
 * it received). Hard-capped to keep a long-running build with thousands of
 * log lines from over-fetching.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyMagicLink } from "@/lib/portfolio/magic-link";

/** Hard cap on rows returned per poll — keeps payloads bounded. */
const MAX_ROWS = 500;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Light per-IP limit — log polling runs every ~2s while a build is active.
  const rl = await checkRateLimit(`pf:logs:${getClientIp(req)}`, {
    maxRequests: 240,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing token" }, { status: 401 });
  }

  const verified = await verifyMagicLink(token);
  if (!verified || verified.portfolioId !== id) {
    return NextResponse.json(
      { error: "Invalid or expired link" },
      { status: 401 },
    );
  }

  // Parse `?since` (ISO date) — invalid input falls through to "from the start".
  // `?sinceId` is the tuple-cursor companion: rows that share the exact same
  // ms `timestamp` as `since` are kept iff their `id` is lexically greater
  // than `sinceId`. This guards against the multi-row-same-millisecond skip
  // bug under high-throughput Claude output (a 1000-line burst easily lands
  // multiple rows in one ms; `timestamp { gt: lastTs }` would drop the
  // boundary rows on the next poll).
  const sinceParam = req.nextUrl.searchParams.get("since");
  const sinceIdParam = req.nextUrl.searchParams.get("sinceId");
  let since: Date | null = null;
  if (sinceParam) {
    const parsed = new Date(sinceParam);
    if (!Number.isNaN(parsed.getTime())) since = parsed;
  }

  // Pull the latest job — admin can spawn regenerations, but the creator only
  // ever wants to see logs of the *current* generation attempt.
  const job = await prisma.portfolioJob.findFirst({
    where: { portfolioId: id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      errorPhase: true,
      errorMessage: true,
    },
  });
  if (!job) {
    return NextResponse.json({ logs: [], job: null });
  }

  const cursorWhere = buildLogCursorWhere(since, sinceIdParam);
  const logs = await prisma.portfolioJobLog.findMany({
    where: {
      portfolioJobId: job.id,
      ...cursorWhere,
    },
    // Stable order: timestamp ASC, then id ASC as a tie-breaker so the
    // tuple-cursor advances deterministically even when many rows share a ms.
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
    },
    logs: logs.map((l) => ({
      id: l.id,
      timestamp: l.timestamp.toISOString(),
      level: l.level,
      message: l.message,
    })),
  });
}

/**
 * Build the Prisma `where` clause for paging by `(timestamp, id)`.
 *
 * - No `since` → return everything (initial poll).
 * - `since` only → `timestamp > since` (legacy clients).
 * - `since` + `sinceId` → `timestamp > since OR (timestamp == since AND
 *   id > sinceId)`. Strictly correct under high-throughput bursts: same-ms
 *   rows are reliably advanced through without skipping the boundary.
 */
function buildLogCursorWhere(
  since: Date | null,
  sinceId: string | null,
): Record<string, unknown> {
  if (!since) return {};
  if (!sinceId) return { timestamp: { gt: since } };
  return {
    OR: [
      { timestamp: { gt: since } },
      { AND: [{ timestamp: since }, { id: { gt: sinceId } }] },
    ],
  };
}

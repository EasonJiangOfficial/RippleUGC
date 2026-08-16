/**
 * GET    /api/inspiration/ask/[id] — poll the status of an async Ask query.
 * DELETE /api/inspiration/ask/[id] — delete a past Ask query (owner-only).
 *
 * The Ask RAG chat is answered asynchronously by the Railway worker (the
 * metered LLM call runs for minutes, well past any Vercel function budget).
 * The client POSTs a question, gets a row id, then polls this route until
 * `status` is `done` or `failed`.
 *
 * This route is polled for a LONG time — the worker's lock duration is 18
 * minutes and the client's poll deadline is derived from it (see
 * lib/inspiration/ask-budgets.ts). Two properties the panel depends on:
 *  - `citations` is served even while `status` is still `pending`, so a
 *    resumed ask (page reloaded mid-answer) can populate its Sources rail
 *    without ever having seen the POST response.
 *  - 404 is the response for a row that is gone OR belongs to someone else,
 *    and the client treats it as terminal — it stops polling immediately
 *    rather than retrying, unlike a 5xx/network blip.
 *
 * Owner-only: a query can only be read or deleted by the user who created it.
 * Both operations return 404 (not 403) for rows that don't exist or belong
 * to another user, so a row's existence is never leaked.
 */
import { NextRequest, NextResponse } from "next/server";
// PRO-OR-ABOVE, not Max-only (2026-08) — mirrors app/api/inspiration/ask/route.ts.
// See that file's import note; the two gates must always agree, or a PRO user
// could create an Ask row it can never poll.
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { sanitizeAskCitations } from "@/lib/inspiration/ask-citations";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id } = await params;

  const row = await prisma.trendAskQuery.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      question: true,
      answer: true,
      status: true,
      createdAt: true,
      citations: true,
    },
  });

  // Owner-only — return 404 (not 403) so a row's existence isn't leaked.
  if (!row || row.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    id: row.id,
    question: row.question,
    status: row.status,
    answer: row.answer,
    createdAt: row.createdAt,
    // The Json column is untrusted input (null on legacy/no-data rows, or
    // theoretically malformed) — sanitize before it crosses the wire.
    citations: sanitizeAskCitations(row.citations),
  });
}

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id } = await params;

  // Load first so we can enforce ownership before deleting.
  const row = await prisma.trendAskQuery.findUnique({
    where: { id },
    select: { userId: true },
  });

  // Owner-only — 404 so a row's existence isn't leaked.
  if (!row || row.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.trendAskQuery.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("inspiration/ask/[id] DELETE", deleteHandler);

/**
 * GET /api/inspiration/ask/[id] — poll the status of an async Ask query.
 *
 * The Ask RAG chat is answered asynchronously by the Railway worker (the
 * Claude Code CLI can't run in a Vercel function). The client POSTs a
 * question, gets a row id, then polls this route until `status` is
 * `done` or `failed`.
 *
 * Owner-only: a query can only be read by the user who created it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireMaxUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireMaxUser();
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
  });
}

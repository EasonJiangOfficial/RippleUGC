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
import { getClientIp } from "@/lib/rate-limit";
import { verifyManageLink } from "@/lib/portfolio/magic-link";
import { regenerationFeedbackSchema } from "@/lib/portfolio/schema";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import {
  limitRegenerate,
  limitTokenVerify,
} from "@/lib/portfolio/rate-limit";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Per-IP throttle BEFORE token verification — stops invalid-token sprays
  // from forcing DB lookups + hashing without any route-level limit.
  const ipRl = await limitTokenVerify(getClientIp(req));
  if (!ipRl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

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
  // Creator self-serve regeneration uses the base feedback schema — NOT
  // the admin extension. The `forceFreshGenerate` cache bypass is an
  // operator escape hatch (each invocation costs an additional 10-15 min
  // of Claude CLI time) and is intentionally NOT exposed to magic-link
  // creators. Any `forceFreshGenerate` field a creator sends is silently
  // ignored by `regenerationFeedbackSchema` (zod's default unknown-key
  // stripping).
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
    // Compare-and-set the PENDING/GENERATING guard: the read above happens
    // OUTSIDE any lock and `limitRegenerate` is a sliding window, not a
    // mutex, so two concurrent regenerate calls can both pass that read.
    // `updateMany` with the SAME status precondition re-checked atomically
    // is the only authoritative gate — `count === 0` means another call won
    // the race and already flipped this portfolio, so THIS call must not
    // enqueue a second job.
    const result = await prisma.$transaction(async (tx) => {
      const won = await tx.portfolio.updateMany({
        where: {
          id: portfolio.id,
          status: { notIn: ["PENDING", "GENERATING"] },
        },
        data: {
          briefVersion: { increment: 1 },
          regenerationCount: { increment: 1 },
          status: "GENERATING",
        },
      });
      if (won.count === 0) {
        return { won: false as const };
      }
      const job = await tx.portfolioJob.create({
        data: {
          portfolioId: portfolio.id,
          type: "REGENERATION",
          status: "QUEUED",
          feedback,
        },
      });
      return { won: true as const, jobId: job.id };
    });

    if (!result.won) {
      // Loser of the race — the CAS matched zero rows. Never enqueue.
      return NextResponse.json(
        { error: "A generation is already in progress" },
        { status: 409 },
      );
    }
    const { jobId } = result;

    const bullJobId = await enqueuePortfolioJob({
      portfolioId: portfolio.id,
      jobId,
      type: "REGENERATION",
      // No `forceFreshGenerate` — creator retries always hit cache if
      // possible. The admin route exposes the cache-bypass override
      // for skill-source bumps (see admin regenerate route).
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

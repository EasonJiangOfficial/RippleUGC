/**
 * POST /api/portfolio/[id]/keep            — email-confirmed
 * POST /api/portfolio/[id]/keep?token=<raw> — MANAGE magic-link authorized
 *
 * "Keep this portfolio online permanently." FREE, on every plan, and for a
 * creator with no Ripple account at all — the creator portfolio has been
 * included at no cost since 2026-08-08 (owner: "For the free portfolio just
 * include that in the plans. It shouldn't cost anything. Remove the $50 or
 * payment thing."). This route touches NO Stripe API, needs NO price id, and
 * cannot charge anybody.
 *
 * TWO OWNERSHIP PROOFS, ONE OUTCOME:
 *   - `?token=` — a MANAGE magic-link, used by the signed status page
 *     (components/portfolio/StatusView). It already proves ownership, so the
 *     email body is not required. This replaces the deleted
 *     `/api/portfolio/[id]/checkout` route, which existed only to open a Stripe
 *     Checkout session.
 *   - `{ email }` — the public relay at `/portfolio/[id]/keep`, reached from the
 *     deployed static site's banner. That site is PUBLIC, so it cannot carry a
 *     magic-link token in its HTML without leaking credentials to every
 *     visitor; instead the creator re-confirms the email the portfolio was
 *     registered with and we verify it server-side.
 *
 * Security (unchanged from the paid flow — free does not mean unauthenticated;
 * anyone could otherwise make another creator's abandoned site permanent, or
 * probe which emails are on file):
 *   - Enumeration-safe: WRONG-EMAIL and MISSING-PORTFOLIO return the SAME
 *     generic 401.
 *   - Rate-limited per-IP AND per-portfolio (failClosed).
 *   - Email comparison is timing-safe.
 *   - Already-permanent portfolios get a friendly 200, not an error — the
 *     press is idempotent and there is nothing left to buy.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { grantFreePortfolio } from "@/lib/portfolio/grant-free";
import { getClientIp } from "@/lib/rate-limit";
import {
  limitKeepLiveByIp,
  limitKeepLiveByPortfolio,
} from "@/lib/portfolio/rate-limit";
import { verifyManageLink } from "@/lib/portfolio/magic-link";

const bodySchema = z.object({
  email: z.string().email().max(254),
});

/** Generic 401 used for every ownership-failure branch (no enumeration). */
const GENERIC_UNAUTHORIZED = {
  error:
    "We couldn't verify that email. Double-check the address you used when creating this portfolio.",
};

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Cheap input-shape guard before touching the DB — see the page-level
  // check for the same regex; portfolio ids are cuid-shaped.
  if (!isWellFormedPortfolioId(id)) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  // Per-IP rate limit — failClosed protects against Redis outages.
  const ip = getClientIp(req);
  const ipRl = await limitKeepLiveByIp(ip);
  if (!ipRl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 },
    );
  }

  // Per-portfolio rate limit — caps distributed brute-force email guesses.
  const pfRl = await limitKeepLiveByPortfolio(id);
  if (!pfRl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 },
    );
  }

  // ── Ownership proof #1: a MANAGE magic-link token ──────────────────────────
  // Checked FIRST and independently of the body: the status page has no email
  // to submit, and a valid token is a strictly stronger proof than an address
  // an attacker could guess.
  const token = req.nextUrl.searchParams.get("token");
  let tokenAuthorized = false;
  if (token) {
    const verified = await verifyManageLink(token);
    if (!verified || verified.portfolioId !== id) {
      return NextResponse.json(
        { error: "Invalid or expired link" },
        { status: 401 },
      );
    }
    tokenAuthorized = true;
  }

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, email: true, status: true },
  });

  // Missing / deleted: generic 401 (enumeration-safe).
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  // ── Ownership proof #2: the confirmed email ────────────────────────────────
  if (!tokenAuthorized) {
    const body = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
    }
    // Timing-safe email compare. The stored email is always lowercased on
    // submit (lib/portfolio/schema), so case-fold the input and direct
    // length-mismatched comparisons never reach timingSafeEqual.
    const submittedEmail = parsed.data.email.toLowerCase().trim();
    if (!emailsEqualConstantTime(submittedEmail, portfolio.email.toLowerCase())) {
      return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
    }
  }

  const outcome = await grantFreePortfolio(portfolio.id);

  if (!outcome.granted) {
    if (outcome.reason === "not-found") {
      return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
    }
    // "not-ready" — PENDING / GENERATING / GENERATION_FAILED. Not an error the
    // creator has to act on: the worker grants it for free itself as soon as
    // the build succeeds, so say that rather than dead-ending them.
    return NextResponse.json(
      {
        free: true,
        kept: false,
        message:
          "Your portfolio is still building. It's included free — nothing to pay, and it stays online once it's live.",
      },
      { status: 202 },
    );
  }

  return NextResponse.json({
    free: true,
    kept: true,
    restored: outcome.restored,
    message: outcome.restored
      ? "Your portfolio is included free. We're putting it back online now — this takes a few minutes."
      : "Your portfolio is included free and stays online permanently. Nothing to pay.",
  });
}

/** Constant-time email comparison — see magic-link.ts for the same pattern. */
function emailsEqualConstantTime(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Portfolio ids are cuid-shaped (alphanumeric, 24-30 chars in practice).
 * Mirrors the page-level guard so the API can be reached directly without
 * leaking the absence of a portfolio.
 */
function isWellFormedPortfolioId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(id);
}

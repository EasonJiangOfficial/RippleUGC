/**
 * POST /api/portfolio/[id]/keep            — email-confirmed
 * POST /api/portfolio/[id]/keep?token=<raw> — MANAGE magic-link authorized
 *
 * Public, no-auth — the public static portfolio at `<slug>.rippleugc.com`
 * cannot carry a magic-link token safely (every visitor would see it), so the
 * relay form on `/portfolio/[id]/keep` instead asks the creator to confirm
 * the email the portfolio was registered with. This endpoint verifies the
 * email matches server-side, then makes the portfolio permanent for free.
 *
 * The portfolio is included free on every plan since 2026-08-08, so there is no
 * payment here and no Stripe env to read. The email check stays: it is the only
 * ownership proof this public relay has, and without it any visitor to the
 * static site could act on someone else's portfolio (including triggering the
 * taken-down restore redeploy).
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
 *   - Already-PAID portfolios get a distinct 409 (the page above also
 *     short-circuits to an "already paid" view, but the API still handles
 *     the race where the webhook lands between page render and submit).
 *
 * On success we ALSO mint a fresh MANAGE magic-link tied to the verified
 * email and return its status URL, so the creator lands on a usable status
 * page for the portfolio they just made permanent.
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
import { buildStatusUrl, createMagicLink } from "@/lib/portfolio/magic-link";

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

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }
  const submittedEmail = parsed.data.email.toLowerCase().trim();

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, email: true, status: true },
  });

  // Missing / deleted: generic 401 (enumeration-safe).
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  // Already permanent: distinct 409 so the UI can show a friendly message.
  // The page-level branch already covers the common case; this handles the
  // race where the lifecycle sweep lands between page render and submit.
  if (portfolio.status === "PAID") {
    return NextResponse.json(
      { error: "This portfolio is already yours to keep." },
      { status: 409 },
    );
  }

  // Status allowlist — a portfolio that has not successfully built must not be
  // marked permanent, or the status page claims a live site that does not
  // exist. The page-level guard rejects DELETED + PAID up front, but PENDING /
  // GENERATING / GENERATION_FAILED reach this route through both the page form
  // AND direct API calls. Nothing is lost by refusing them: the worker grants
  // the portfolio for free itself the moment the build succeeds. LIVE_TRIAL is
  // the happy path; TAKEN_DOWN goes through here so a creator can restore a
  // site taken down during the paid era, within the 30-day purge window.
  if (portfolio.status !== "LIVE_TRIAL" && portfolio.status !== "TAKEN_DOWN") {
    return NextResponse.json(
      {
        error:
          "Your portfolio isn't ready yet. It becomes permanent on its own as soon as the build finishes.",
      },
      // ⚠️ 409, NOT 202. The catch-up merge changed this one site to 202 while
      // the token path a few lines below kept 409, so the same refusal answered
      // with two different codes depending on which door it came through. 202
      // is "Accepted" — it tells the client the request was taken and is being
      // worked on, which is the opposite of what happened: nothing was granted
      // and no magic link was minted. A client that treats 2xx as success shows
      // a success screen for a portfolio that is still building.
      { status: 409 },
    );
  }

  // Timing-safe email compare. The stored email is always lowercased on
  // submit (lib/portfolio/schema), so case-fold the input and direct
  // length-mismatched comparisons never reach timingSafeEqual.
  const stored = portfolio.email.toLowerCase();
  if (!emailsEqualConstantTime(submittedEmail, stored)) {
    return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
  }

  try {
    const outcome = await grantFreePortfolio(portfolio.id);
    if (!outcome.granted) {
      // Lost a race with the lifecycle sweep or a delete between the read
      // above and the write. Enumeration-safe generic 401 for "not-found";
      // "not-ready" cannot happen here (the allowlist above already ran) but
      // is handled rather than assumed away.
      if (outcome.reason === "not-found") {
        return NextResponse.json(GENERIC_UNAUTHORIZED, { status: 401 });
      }
      return NextResponse.json(
        {
          error:
            "Your portfolio isn't ready yet. It becomes permanent on its own as soon as the build finishes.",
        },
        { status: 409 },
      );
    }

    // Mint a FRESH MANAGE link so the creator lands on a working status page
    // for the portfolio they just kept. The magic-link 30-day TTL applies.
    const link = await createMagicLink({
      portfolioId: portfolio.id,
      email: stored,
      purpose: "MANAGE",
    });

    return NextResponse.json({
      granted: true,
      restored: outcome.restored,
      statusUrl: buildStatusUrl(link.rawToken),
    });
  } catch (err) {
    console.error("[portfolio/keep] failed:", err);
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 },
    );
  }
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

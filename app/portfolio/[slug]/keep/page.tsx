/**
 * ⛔ RETIRED — OLD PORTFOLIO BUILDER (owner, 2026-08-27:
 * "comment out the whole portoflio builder code now theres a differnet ripple
 * portofolio feaure" / "commeted out for old portfolio maker").
 *
 * This file is kept, not deleted. The middleware 404s every route below while
 * PORTFOLIO_BUILDER_ENABLED is false. THE SWITCH LIVES IN
 * lib/portfolio/builder-enabled.ts — flip it to bring this back.
 */
/**
 * Public relay page reached from the deployed portfolio's
 * `TrialCountdownBanner` "Keep this site live" button.
 *
 * The deployed portfolio is a PUBLIC static site (`https://<slug>.rippleugc.com`),
 * so we cannot bake a magic-link token into its HTML without leaking
 * credentials to every visitor. Instead, this server-rendered Ripple-side
 * page:
 *
 *   1. Looks up the portfolio by id (path param — not a secret).
 *   2. Renders a tiny "confirm your email" form so only the creator can
 *      proceed (mirrors the resend-link enumeration-safe pattern: the
 *      backend always responds the same way for unknown emails).
 *   3. The form POSTs to `/api/portfolio/[id]/keep`, which verifies the
 *      email matches the portfolio, makes the portfolio permanent for free,
 *      and returns a fresh MANAGE status URL.
 *   4. The client lands on its own status page.
 *
 * The portfolio is included free on every plan since 2026-08-08, so there is
 * no payment step here at all.
 *
 * Status branches:
 *   - DELETED / missing  → friendly 404-style "not available" copy.
 *   - PAID               → "already yours" copy, links to a fresh
 *                          status-link request via /portfolio-maker/check-email.
 *   - LIVE_TRIAL /        → the email confirmation form.
 *     TAKEN_DOWN /         (TAKEN_DOWN also restores the site.)
 *     GENERATING /
 *     PENDING /
 *     GENERATION_FAILED
 */
import Link from "next/link";
import { Suspense } from "react";
import { AlertTriangle, CheckCircle2, Mail } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { KeepLiveForm } from "@/components/portfolio/KeepLiveForm";

// Reads the portfolio row for `slug` from Postgres. A dynamic segment with no
// `generateStaticParams` is not prerendered today, but that is an implicit
// property of the route shape — stated explicitly so adding
// `generateStaticParams` later cannot silently move this query into
// `next build`. See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export default async function KeepLivePage({ params }: PageProps) {
  // Path param is the portfolio row id (cuid). The folder is [slug] so it can
  // sit next to the public /portfolio/[slug] profile page without a second
  // dynamic segment at this level.
  const { slug: id } = await params;

  // Cheap input-shape check: portfolio ids are short alphanumeric strings.
  // Reject obvious junk before touching the DB so the public endpoint never
  // burns Postgres on attacker-supplied paths.
  if (!isWellFormedPortfolioId(id)) {
    return <NotFoundShell />;
  }

  // Public read of just what the page needs — never expose internal fields.
  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, status: true, slug: true },
  });

  if (!portfolio || portfolio.status === "DELETED") {
    return <NotFoundShell />;
  }

  if (portfolio.status === "PAID") {
    return <AlreadyPaidShell slug={portfolio.slug} />;
  }

  // LIVE_TRIAL and TAKEN_DOWN are the keepable statuses. PENDING,
  // GENERATING, and GENERATION_FAILED still render the same form because
  // the creator may have followed an emailed link before the status
  // settled — the form's POST answers with a friendly 202 when the API
  // status allowlist (LIVE_TRIAL | TAKEN_DOWN only) rejects the submit,
  // telling them it is free and the worker keeps it automatically once the
  // build lands. Keeping the form visible means a creator never hits a hard
  // dead-end here while their portfolio finishes building.
  return (
    <Shell>
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]">
        <Mail className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">Keep your portfolio live</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        Confirm the email this portfolio was created with and it is yours to
        keep. Your portfolio is included on your plan, so it costs nothing.
      </p>
      <div className="mt-8 w-full">
        <Suspense fallback={null}>
          <KeepLiveForm portfolioId={portfolio.id} />
        </Suspense>
      </div>
      <p className="mt-6 text-xs text-[var(--glass-text-muted)]">
        Lost the link?{" "}
        <Link
          href="/portfolio-maker/check-email"
          className="text-[var(--color-primary)] hover:underline"
        >
          Get a fresh status link
        </Link>
        .
      </p>
    </Shell>
  );
}

// ─── Shell components ────────────────────────────────────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      {children}
    </main>
  );
}

function NotFoundShell() {
  return (
    <Shell>
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-secondary)] text-[var(--glass-text-dim)]">
        <AlertTriangle className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">Portfolio not available</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        This portfolio link is no longer active. If you think this is a
        mistake, contact us at hello@rippleugc.com.
      </p>
      <Link
        href="/portfolio-maker"
        className="mt-6 text-sm text-[var(--color-primary)] hover:underline"
      >
        Back to Portfolio Maker
      </Link>
    </Shell>
  );
}

function AlreadyPaidShell({ slug }: { slug: string }) {
  return (
    <Shell>
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]">
        <CheckCircle2 className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">This one is already yours</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        Your portfolio is permanently online, at no cost.
      </p>
      <Link
        href={`https://${slug}.rippleugc.com`}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-6 text-sm text-[var(--color-primary)] hover:underline"
      >
        Open your portfolio
      </Link>
    </Shell>
  );
}

/**
 * Portfolio ids are cuid-shaped (alphanumeric, 24-30 chars in practice).
 * Reject anything obviously not a row id to keep the public endpoint cheap.
 */
function isWellFormedPortfolioId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(id);
}

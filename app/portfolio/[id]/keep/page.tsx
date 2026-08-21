/**
 * Public relay page for "keep this site live", reached from a deployed
 * portfolio or from the status page of a taken-down one.
 *
 * The portfolio is free on every plan, so there is no payment here. What is
 * left is the ownership proof: the deployed portfolio is a PUBLIC static site
 * (`https://<slug>.rippleugc.com`), so we cannot bake a magic-link token into
 * its HTML without leaking credentials to every visitor. Instead, this
 * server-rendered Ripple-side page:
 *
 *   1. Looks up the portfolio by id (path param — not a secret).
 *   2. Renders a tiny "confirm your email" form so only the creator can
 *      proceed (mirrors the resend-link enumeration-safe pattern: the
 *      backend always responds the same way for unknown emails).
 *   3. The form POSTs to `/api/portfolio/[id]/keep`, which verifies the email
 *      matches the portfolio and grants it permanently, for free — redeploying
 *      it if it had been taken down.
 *
 * Status branches:
 *   - DELETED / missing  → friendly 404-style "not available" copy.
 *   - PAID               → "already yours" copy, links to a fresh
 *                          status-link request via /portfolio-maker/check-email.
 *   - LIVE_TRIAL /        → the email confirmation form.
 *     TAKEN_DOWN /
 *     GENERATING /
 *     PENDING /
 *     GENERATION_FAILED
 */
import Link from "next/link";
import { Suspense } from "react";
import { AlertTriangle, CheckCircle2, Mail } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { KeepLiveForm } from "@/components/portfolio/KeepLiveForm";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function KeepLivePage({ params }: PageProps) {
  const { id } = await params;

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

  // LIVE_TRIAL and TAKEN_DOWN are the grantable statuses. PENDING,
  // GENERATING, and GENERATION_FAILED still render the same form because
  // the creator may have followed an emailed link before the status
  // settled — the form's POST returns a 409 with friendly copy when the
  // API status allowlist (LIVE_TRIAL | TAKEN_DOWN only) rejects the
  // submit. Keeping the form visible means a creator never hits a hard
  // dead-end here while their portfolio finishes building.
  return (
    <Shell>
      <div
        className="flex h-14 w-14 items-center justify-center rounded-2xl text-[var(--color-primary)]"
        style={{
          background:
            "color-mix(in srgb, var(--color-primary) 10%, transparent)",
        }}
      >
        <Mail className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">Keep your portfolio live</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        Your portfolio is included free on every plan. Confirm the email this
        portfolio was created with and it is yours to keep. No payment.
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
      <div
        className="flex h-14 w-14 items-center justify-center rounded-2xl text-[var(--color-success)]"
        style={{
          background:
            "color-mix(in srgb, var(--color-success) 10%, transparent)",
        }}
      >
        <CheckCircle2 className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">This one is already yours</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        Your portfolio is permanently online. Nothing to pay, now or later.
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

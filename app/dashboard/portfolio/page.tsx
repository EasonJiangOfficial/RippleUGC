"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * ⚠️ TEMPORARILY DISABLED (UI cleanup batch 2): the Portfolio feature's UI
 * entry points are closed pending re-enable — this route now redirects to
 * /posts/create (see MyPortfolioPage at the bottom; the original mount is
 * commented out, NOT deleted). The portfolio API routes and worker keep
 * running for existing jobs. PortfolioContent below is kept intact (still
 * typechecked) so re-enabling is a one-line revert.
 *
 * /dashboard/portfolio — the creator's in-app "My Portfolio".
 *
 * Auth-gated by middleware (the /dashboard prefix). If the signed-in creator
 * already built a portfolio (matched by their account email), this shows MANAGE
 * options — visit the live site, edit & regenerate, status & billing — instead
 * of a blank form. If they have none, it shows the build CTA. Backed by
 * /api/portfolio/mine (which mints a MANAGE magic link on demand so the existing
 * token-authed manage flows work from a session).
 */
import { useEffect, useState } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import {
  Sparkles,
  ExternalLink,
  Pencil,
  Settings2,

  Globe,
} from "lucide-react";

interface Portfolio {
  slug: string;
  status: string;
  liveUrl: string | null;
  isLive: boolean;
  paid: boolean;
  trialEndsAt: string | null;
  regenerationCount: number;
  regenLimit: number;
}

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Queued",
  GENERATING: "Building…",
  LIVE_TRIAL: "Live · free trial",
  PAID: "Live",
  GENERATION_FAILED: "Build failed",
  TAKEN_DOWN: "Taken down",
};

export function PortfolioContent() {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState<"edit" | "status" | null>(null);

  useEffect(() => {
    fetch("/api/portfolio/mine")
      .then((r) => r.json())
      .then((d) => setPortfolio(d.portfolio))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  async function openManage(which: "edit" | "status") {
    setOpening(which);
    try {
      const res = await fetch("/api/portfolio/mine", { method: "POST" });
      if (!res.ok) throw new Error("mint-failed");
      const { editUrl, statusUrl } = await res.json();
      window.location.href = which === "edit" ? editUrl : statusUrl;
    } catch {
      setOpening(null);
      alert("Couldn't open your portfolio manager. Please try again.");
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <h1 className="text-heading-3 text-themed">Portfolio</h1>
        <p className="mt-1.5 text-body-sm text-themed-muted">
          Your bespoke UGC portfolio website.
        </p>
      </header>

      {portfolio ? (
        <ManageCard portfolio={portfolio} opening={opening} onOpen={openManage} />
      ) : (
        <EmptyState />
      )}
    </div>
  );
}

function ManageCard({
  portfolio,
  opening,
  onOpen,
}: {
  portfolio: Portfolio;
  opening: "edit" | "status" | null;
  onOpen: (which: "edit" | "status") => void;
}) {
  const host = portfolio.liveUrl?.replace(/^https?:\/\//, "");
  return (
    <div className="surface-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-themed pb-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{
                background: portfolio.isLive
                  ? "var(--color-success)"
                  : "var(--color-warning)",
              }}
              aria-hidden="true"
            />
            <span className="text-body-sm font-medium text-themed">
              {STATUS_LABEL[portfolio.status] ?? portfolio.status}
            </span>
          </div>
          {host ? (
            <a
              href={portfolio.liveUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 truncate text-caption text-[var(--link)] hover:underline"
            >
              <Globe className="h-3.5 w-3.5 shrink-0" /> {host}
            </a>
          ) : (
            <p className="mt-1 text-sm text-themed-muted">
              Your site is still being built — check back shortly.
            </p>
          )}
        </div>
        {portfolio.liveUrl && (
          <a
            href={portfolio.liveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-[var(--color-primary)] px-4 text-control font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
          >
            Visit <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <OptionButton
          icon={<Pencil className="h-4 w-4" />}
          title="Edit & regenerate"
          body="Adjust your brief, swap example videos, and rebuild the site."
          loading={opening === "edit"}
          onClick={() => onOpen("edit")}
        />
        <OptionButton
          icon={<Settings2 className="h-4 w-4" />}
          title="Status & billing"
          body="Deployment status, keep it live, and your custom domain."
          loading={opening === "status"}
          onClick={() => onOpen("status")}
        />
      </div>

      <p className="mt-4 text-label text-themed-dim">
        {portfolio.regenerationCount}/{portfolio.regenLimit} regenerations used
        {portfolio.paid
          ? " · kept forever"
          : portfolio.trialEndsAt
            ? ` · free trial ends ${new Date(portfolio.trialEndsAt).toLocaleDateString()}`
            : ""}
      </p>
    </div>
  );
}

function OptionButton({
  icon,
  title,
  body,
  loading,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      /* `hover:border-[var(--color-primary)]/40` compiled to ZERO CSS
         (Tailwind 3.4 cannot put an opacity modifier on a var-backed colour),
         so this tile had no hover at all AND no border to change. */
      className="flex items-start gap-3 rounded-md border border-themed bg-[var(--surface-secondary)] p-4 text-left transition-colors duration-state ease-state hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] disabled:opacity-60"
    >
      <span className="mt-0.5 text-[var(--color-primary)]">
        {loading ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> : icon}
      </span>
      <span className="min-w-0">
        <span className="block text-body-sm font-medium text-themed">{title}</span>
        <span className="mt-0.5 block text-caption leading-relaxed text-themed-muted">
          {body}
        </span>
      </span>
    </button>
  );
}

function EmptyState() {
  return (
    <div className="surface-card p-8 text-center">
      {/* `bg-[var(--color-primary)]/10` was dead CSS too — the chip had no
          plate at all. `.bg-primary-tint` (globals.css) is the color-mix()
          replacement. */}
      <div className="bg-primary-tint mx-auto inline-flex h-10 w-10 items-center justify-center rounded-md text-[var(--color-primary)]">
        <Sparkles className="h-5 w-5" aria-hidden="true" />
      </div>
      <h2 className="mt-4 text-body-sm font-medium text-themed">
        Build your UGC portfolio
      </h2>
      <p className="mx-auto mt-1.5 max-w-md text-caption leading-relaxed text-themed-muted">
        An AI designer builds a bespoke site from your brief — your niches,
        handles, viral videos, and brand work — live at your own subdomain.
      </p>
      <Link
        href="/portfolio-maker/create"
        className="mt-5 inline-flex min-h-9 items-center rounded-md bg-[var(--color-primary)] px-4 text-control font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
      >
        Build my portfolio
      </Link>
    </div>
  );
}

export default function MyPortfolioPage() {
  // Disabled pending re-enable — restore the original mount below when the
  // Portfolio feature comes back.
  redirect("/posts/create");
  // return <PortfolioContent />;
}

"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {

  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Sparkles,
  Clock,
  Pencil,
  Link2,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { PublicPortfolioView } from "@/lib/portfolio/serialize";
import { LiveLogStream } from "@/components/portfolio/LiveLogStream";

/** Poll interval while a portfolio is still generating. */
const POLL_MS = 8000;

interface StatusResponse {
  portfolio: PublicPortfolioView;
  canManage: boolean;
}

/**
 * Public status page body. Reads the magic-link `token` from the URL, polls
 * the generation status, and exposes the keep-forever, regenerate and
 * custom-domain actions. The portfolio is included free on every plan, so
 * "keep" is a grant, not a purchase — nothing here shows a price.
 */
export function StatusView({ token }: { token: string | null }) {
  const [data, setData] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<void> => {
    if (!token) {
      setError("This link is missing its token.");
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(
        `/api/portfolio/status?token=${encodeURIComponent(token)}`,
      );
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setError(d.error ?? "Could not load your portfolio.");
        setData(null);
        return;
      }
      setData((await res.json()) as StatusResponse);
      setError(null);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while generating.
  useEffect(() => {
    const status = data?.portfolio.status;
    if (status !== "PENDING" && status !== "GENERATING") return;
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [data?.portfolio.status, load]);

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <AlertTriangle className="mx-auto h-10 w-10 text-[var(--color-warning)]" />
        <h1 className="mt-4 text-heading-2 text-themed">
          Something went wrong
        </h1>
        <p className="mt-2 text-body text-themed-muted">{error}</p>
      </div>
    );
  }

  return (
    <StatusBody data={data} token={token} onRefresh={load} />
  );
}

function StatusBody({
  data,
  token,
  onRefresh,
}: {
  data: StatusResponse;
  token: string | null;
  onRefresh: () => Promise<void>;
}) {
  const { portfolio, canManage } = data;
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const keepForever = async (): Promise<void> => {
    if (!token) return;
    setBusy("keep");
    setActionMsg(null);
    try {
      const res = await fetch(
        `/api/portfolio/${portfolio.id}/keep-forever?token=${encodeURIComponent(token)}`,
        { method: "POST" },
      );
      const d = (await res.json().catch(() => ({}))) as {
        granted?: boolean;
        restored?: boolean;
        error?: string;
      };
      if (res.ok && d.granted) {
        setActionMsg(
          d.restored
            ? "Your portfolio is yours to keep. We are putting it back online now."
            : "Your portfolio is yours to keep, permanently.",
        );
        await onRefresh();
      } else {
        setActionMsg(d.error ?? "Could not keep your portfolio. Please try again.");
      }
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async (): Promise<void> => {
    if (!token || feedback.trim().length < 4) {
      setActionMsg("Tell us what to change first.");
      return;
    }
    setBusy("regenerate");
    setActionMsg(null);
    try {
      const res = await fetch(
        `/api/portfolio/${portfolio.id}/regenerate?token=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedback }),
        },
      );
      const d = (await res.json().catch(() => ({}))) as {
        queued?: boolean;
        needsApproval?: boolean;
        message?: string;
        error?: string;
      };
      if (res.ok && d.queued) {
        setFeedback("");
        setActionMsg("Regeneration started. This page will update shortly.");
        await onRefresh();
      } else if (d.needsApproval) {
        setActionMsg(d.message ?? "Sent to our team for review.");
      } else {
        setActionMsg(d.error ?? "Could not start regeneration.");
      }
    } finally {
      setBusy(null);
    }
  };

  const generating =
    portfolio.status === "PENDING" || portfolio.status === "GENERATING";
  const failed = portfolio.status === "GENERATION_FAILED";
  // Full-brief editing is available whenever the creator can manage and a
  // build isn't already running (any non-generating, non-removed state — incl.
  // a failed build, so they can fix the inputs and rebuild).
  const canEditBrief =
    canManage && !generating && portfolio.status !== "DELETED";

  return (
    <main className="mx-auto max-w-xl px-6 py-12">
      {/* Status header */}
      <div className="surface-card p-6">
        <StatusHeader status={portfolio.status} />

        {portfolio.liveUrl && (
          <a
            href={portfolio.liveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 flex items-center justify-between border border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-3 text-body-sm font-medium text-themed transition-[border-color,box-shadow] duration-state ease-state hover:border-[var(--border-strong)] hover:shadow-[inset_0_2px_0_0_var(--color-primary)]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Globe className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
              <span className="truncate font-mono">
                {portfolio.liveUrl.replace("https://", "")}
              </span>
            </span>
            <ExternalLink className="h-4 w-4 shrink-0 text-themed-dim" />
          </a>
        )}

        {/* Legacy trial countdown. New portfolios are made permanent the moment
            they deploy, so this only renders for a row created during the paid
            era whose hourly sweep has not promoted it yet — and it must NOT
            read as a deadline to pay, because there is nothing to pay. */}
        {portfolio.status === "LIVE_TRIAL" && (
          <div className="mt-4 flex items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-4 py-3 text-sm text-[var(--color-warning)]">
            <Clock className="h-4 w-4" />
            {formatTrialRemaining(portfolio.trialMsRemaining)} in your free
            preview
          </div>
        )}
      </div>

      {/* Live Claude Code build log — shown while building or after a failure */}
      {(generating || failed) && token && (
        <div className="surface-card mt-4 p-5">
          <BuildLogPanel
            portfolioId={portfolio.id}
            token={token}
            startOpen={generating}
            failed={failed}
          />
        </div>
      )}

      {/* Keep it forever — free on every plan, no payment. */}
      {canManage &&
        (portfolio.status === "LIVE_TRIAL" ||
          portfolio.status === "TAKEN_DOWN") && (
          <div className="surface-card mt-4 p-6">
            <h2 className="text-heading-3 text-themed">
              {portfolio.status === "TAKEN_DOWN"
                ? "Restore your portfolio"
                : "Keep it forever"}
            </h2>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Your portfolio is included on your plan. It costs nothing and it
              stays online permanently.
            </p>
            <Button
              type="button"
              onClick={keepForever}
              disabled={busy === "keep"}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--color-primary)] px-6 py-3 text-sm font-semibold text-[var(--color-primary-foreground)] disabled:opacity-60"
            >
              {busy === "keep" && (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              )}
              Keep my portfolio
            </button>
          </div>
        )}

      {/* Claim — link this anonymously-created portfolio to a Ripple account. */}
      {!generating && portfolio.status !== "DELETED" && (
        <ClaimCard
          portfolioId={portfolio.id}
          claimed={portfolio.claimed}
          onClaimed={onRefresh}
        />
      )}

      {/* Edit details & media — full brief edit (add videos, change brands,
          settings) then rebuild. Distinct from the quick AI-tweak below. */}
      {canEditBrief && token && (
        <div className="surface-card mt-4 p-6">
          <h2 className="flex items-center gap-2 text-heading-3 text-themed">
            <Pencil className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            Edit your portfolio
          </h2>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            Add or remove videos, change your brands, update your niches,
            handles and other details, then rebuild your site.
          </p>
          <Link
            href={`/portfolio-maker/edit?token=${encodeURIComponent(token)}&id=${encodeURIComponent(portfolio.id)}`}
            className="glass-button-primary mt-4 inline-flex h-9 items-center gap-2 px-5 text-body-sm font-semibold"
          >
            <Pencil className="h-4 w-4" />
            Edit details &amp; media
          </Link>
        </div>
      )}

      {/* Regenerate */}
      {canManage && !generating && portfolio.status !== "TAKEN_DOWN" && (
        <div className="surface-card mt-4 p-6">
          <h2 className="flex items-center gap-2 text-heading-3 text-themed">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            Quick AI tweak
          </h2>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            <span className="font-mono tabular-nums">
              {portfolio.regenerationCount}/{portfolio.regenLimit}
            </span>{" "}
            regenerations used. Describe a styling change and our AI will
            adjust it.
          </p>
          <textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={3}
            maxLength={2000}
            aria-label="Describe the change you want"
            placeholder="e.g. make the hero bolder, use a darker palette…"
            className="glass-input mt-3 w-full resize-y px-3 py-2 text-sm outline-none"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={regenerate}
            isLoading={busy === "regenerate"}
            /* `.glass-button` draws its edge with `--glass-border`, the
               DECORATIVE hairline (~1.4:1). A control boundary has to clear
               3:1, so the load-bearing token is pinned locally — see the
               primitive gap noted in this unit's report. */
            className="mt-3 border-[var(--border-strong)] px-5"
          >
            Regenerate
          </Button>
        </div>
      )}

      {actionMsg && (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 border-l-2 border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-2.5 text-body-sm text-themed"
        >
          {actionMsg}
        </p>
      )}

      {portfolio.isPaid && portfolio.customDomain && (
        <p className="mt-4 text-center text-body-sm text-themed-muted">
          Custom domain:{" "}
          <span className="font-mono">{portfolio.customDomain}</span>{" "}
          {portfolio.customDomainVerified ? "(verified)" : "(pending DNS)"}
        </p>
      )}
    </main>
  );
}

/**
 * Claim card — links this anonymously-created portfolio to a logged-in Ripple
 * account whose email matches. The status page itself is token-authorized (no
 * session), so this reads the session client-side: signed-in → a claim button
 * (server re-checks the email match); signed-out → a sign-in prompt that
 * returns here. Once claimed it shows a confirmation and no button.
 */
function ClaimCard({
  portfolioId,
  claimed,
  onClaimed,
}: {
  portfolioId: string;
  claimed: boolean;
  onClaimed: () => Promise<void>;
}) {
  const { status } = useSession();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (claimed) {
    return (
      <div className="surface-card mt-4 flex items-center gap-2 px-6 py-4 text-body-sm text-themed-muted">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-success)]" />
        Linked to a Ripple account.
      </div>
    );
  }

  const claim = async (): Promise<void> => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/portfolio/${portfolioId}/claim`, {
        method: "POST",
      });
      const d = (await res.json().catch(() => ({}))) as {
        claimed?: boolean;
        error?: string;
      };
      if (res.ok && d.claimed) {
        setMsg("Claimed! This portfolio is now linked to your account.");
        await onClaimed();
      } else {
        setMsg(d.error ?? "Could not claim this portfolio.");
      }
    } catch {
      setMsg("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="surface-card mt-4 p-6">
      <h2 className="flex items-center gap-2 text-heading-3 text-themed">
        <Link2 className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
        Link to your Ripple account
      </h2>
      <p className="mt-1.5 text-body-sm text-themed-muted">
        Connect this portfolio to your Ripple account so you can manage it when
        signed in, no magic link needed.
      </p>

      {status === "authenticated" ? (
        <Button
          type="button"
          size="sm"
          onClick={claim}
          isLoading={busy}
          className="mt-4 px-5"
        >
          Claim to my account
        </Button>
      ) : status === "loading" ? (
        <div className="mt-4 flex items-center gap-2 text-body-sm text-themed-dim">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Checking your session…
        </div>
      ) : (
        <Link
          href={`/login?callbackUrl=${encodeURIComponent(
            // Login only honors RELATIVE callbacks (startsWith "/"), so return
            // the path+query of this status page, not the absolute href.
            typeof window !== "undefined"
              ? `${window.location.pathname}${window.location.search}`
              : "/",
          )}`}
          className="glass-button mt-4 inline-flex h-9 items-center gap-2 border-[var(--border-strong)] px-5 text-body-sm font-semibold text-themed"
        >
          <Link2 className="h-4 w-4" />
          Sign in to claim
        </Link>
      )}

      {msg && (
        <p
          role="status"
          aria-live="polite"
          className="mt-3 border-l-2 border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-2.5 text-body-sm text-themed"
        >
          {msg}
        </p>
      )}
    </div>
  );
}

/**
 * Live build-log panel shown to the creator. While the portfolio is still
 * generating, the log opens automatically; on failure, it stays collapsed
 * behind a "show full log" disclosure so the friendly summary leads. The
 * structured `errorPhase` is rendered as a categorized banner so the user
 * sees "Generation timed out" instead of a raw stack trace.
 */
function BuildLogPanel({
  portfolioId,
  token,
  startOpen,
  failed,
}: {
  portfolioId: string;
  token: string;
  startOpen: boolean;
  failed: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [phase, setPhase] = useState<string | null>(null);
  const [phaseSummary, setPhaseSummary] = useState<{
    title: string;
    body: string;
  } | null>(null);

  // Lightweight one-shot fetch of the structured error context for the banner
  // — the LiveLogStream itself polls separately.
  useEffect(() => {
    if (!failed) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/portfolio/${portfolioId}/logs?token=${encodeURIComponent(token)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const d = (await res.json()) as {
          job: { errorPhase: string | null } | null;
        };
        if (cancelled) return;
        if (d.job?.errorPhase) {
          setPhase(d.job.errorPhase);
          setPhaseSummary(friendlySummaryForPhase(d.job.errorPhase));
        }
      } catch {
        /* ignore — the summary banner is best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [failed, portfolioId, token]);

  return (
    <div>
      {failed && phaseSummary && (
        <div className="mb-3 border-l-2 border-[var(--color-danger)] bg-[var(--surface-secondary)] px-3 py-2">
          <p className="text-body-sm font-semibold text-[var(--color-danger)]">
            {phaseSummary.title}
          </p>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            {phaseSummary.body}
          </p>
          {phase && (
            <p className="mt-1 font-mono text-micro uppercase text-themed-dim">
              phase: {phase}
            </p>
          )}
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2 text-body-sm font-medium text-themed transition-colors duration-state ease-state hover:border-[var(--border-strong)]"
      >
        <span>{failed ? "Show full log" : "Live build log"}</span>
        {open ? (
          <ChevronUp className="h-4 w-4" />
        ) : (
          <ChevronDown className="h-4 w-4" />
        )}
      </button>
      {open && (
        <div className="mt-3">
          <LiveLogStream
            endpoint={`/api/portfolio/${portfolioId}/logs?token=${encodeURIComponent(token)}`}
          />
        </div>
      )}
    </div>
  );
}

/**
 * User-facing summary per phase. Kept inline (and short) so the public bundle
 * isn't pulled into the generation worker import graph.
 */
function friendlySummaryForPhase(phase: string): {
  title: string;
  body: string;
} {
  switch (phase) {
    case "BRIEF_BUILD":
      return {
        title: "Preparing your brief",
        body: "Something went wrong while preparing your portfolio brief. Our team has been notified.",
      };
    case "ASSET_SIGNING":
      return {
        title: "Asset access failed",
        body: "We couldn't access one of your uploaded assets. Please re-upload and try again.",
      };
    case "CLI_SPAWN":
      return {
        title: "Build worker failed to start",
        body: "Our AI designer couldn't start. We're investigating.",
      };
    case "CLI_TIMEOUT":
      return {
        title: "Generation timed out",
        body: "Your portfolio took longer than expected. Retry from your status page.",
      };
    case "CLI_NONZERO":
      return {
        title: "AI designer hit an error",
        body: "The AI step exited unexpectedly. Our team has been notified.",
      };
    case "OUT_MISSING":
      return {
        title: "Skill output missing",
        body: "The AI designer ran but didn't produce a site directory. Our team has been notified.",
      };
    case "BUILD":
      return {
        title: "Build failed",
        body: "Your generated site didn't compile. Our team has been notified.",
      };
    case "DEPLOY":
      return {
        title: "Deploy failed",
        body: "Your site built successfully but couldn't be published. Our team is investigating.",
      };
    default:
      return {
        title: "Generation hit a snag",
        body: "Something unexpected happened. Our team has been notified.",
      };
  }
}

/**
 * Status is typographic (spec § Components → Status): a 7px SQUARE dot plus a
 * micro-caps mono label in the status colour — never a filled pill and never a
 * 24px status icon. The two waiting states keep `RippleLoader` in place of the
 * dot, because waiting is exactly what the motif is for.
 */
const STATUS_TONE: Record<
  PublicPortfolioView["status"],
  { label: string; title: string; body: string; color: string; waiting?: true }
> = {
  PENDING: {
    label: "Queued",
    title: "Queued",
    body: "Your portfolio is in the queue. Generation starts shortly.",
    color: "var(--color-primary)",
    waiting: true,
  },
  GENERATING: {
    label: "Building",
    title: "Building your portfolio",
    body: "Our AI designer is crafting your site. This can take a few minutes.",
    color: "var(--color-primary)",
    waiting: true,
  },
  LIVE_TRIAL: {
    label: "Live",
    title: "Your portfolio is live",
    body: "Included free on your plan. Keep it online permanently, no payment.",
    color: "var(--color-success)",
  },
  PAID: {
    label: "Live",
    title: "Portfolio active",
    body: "Thanks! Your portfolio is permanently online.",
    color: "var(--color-success)",
  },
  GENERATION_FAILED: {
    label: "Failed",
    title: "Generation hit a snag",
    body: "We're on it. Our team will retry your portfolio automatically.",
    color: "var(--color-danger)",
  },
  TAKEN_DOWN: {
    label: "Taken down",
    title: "Portfolio taken down",
    body: "Restore it free within 30 days: your portfolio is included on your plan.",
    color: "var(--color-warning)",
  },
  DELETED: {
    label: "Removed",
    title: "Portfolio removed",
    body: "This portfolio is no longer available.",
    color: "var(--glass-text-dim)",
  },
};

function StatusHeader({
  status,
}: {
  status: PublicPortfolioView["status"];
}) {
  const map: Record<
    PublicPortfolioView["status"],
    { icon: React.ReactNode; title: string; body: string }
  > = {
    PENDING: {
      icon: <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-[var(--color-primary)]" />,
      title: "Queued",
      body: "Your portfolio is in the queue. Generation starts shortly.",
    },
    GENERATING: {
      icon: <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-[var(--color-primary)]" />,
      title: "Building your portfolio",
      body: "Our AI designer is crafting your site. This can take a few minutes.",
    },
    LIVE_TRIAL: {
      icon: <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />,
      title: "Your portfolio is live",
      body: "Included on your plan. Press keep to make it permanent.",
    },
    PAID: {
      icon: <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />,
      title: "Portfolio active",
      body: "Your portfolio is permanently online, free on your plan.",
    },
    GENERATION_FAILED: {
      icon: <AlertTriangle className="h-6 w-6 text-[var(--color-danger)]" />,
      title: "Generation hit a snag",
      body: "We're on it. Our team will retry your portfolio automatically.",
    },
    TAKEN_DOWN: {
      icon: <AlertTriangle className="h-6 w-6 text-[var(--color-warning)]" />,
      title: "Portfolio taken down",
      body: "Your preview ended before we made portfolios free. Restore it within 30 days at no cost.",
    },
    DELETED: {
      icon: <AlertTriangle className="h-6 w-6 text-[var(--glass-text-dim)]" />,
      title: "Portfolio removed",
      body: "This portfolio is no longer available.",
    },
  };
  const s = map[status];
  return (
    <div>
      <p
        className="flex items-center gap-2 font-mono text-micro uppercase"
        style={{ color: s.color }}
      >
        {s.waiting ? (
          <RippleLoader variant="inline" hideLabel color="current" label="Building" size={14} />
        ) : (
          <span
            aria-hidden="true"
            className="h-[7px] w-[7px] shrink-0"
            style={{ background: s.color }}
          />
        )}
        {s.label}
      </p>
      <h1 className="mt-2.5 text-heading-2 text-themed">{s.title}</h1>
      <p className="mt-1.5 text-body text-themed-muted">{s.body}</p>
    </div>
  );
}

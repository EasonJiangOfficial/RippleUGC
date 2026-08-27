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
import type { PublicPortfolioView } from "@/lib/portfolio/serialize";
import { formatTrialRemaining } from "@/lib/portfolio/lifecycle";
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
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-[var(--glass-text-dim)]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <AlertTriangle className="mx-auto h-10 w-10 text-[var(--color-warning)]" />
        <h1 className="mt-4 text-xl font-semibold">Something went wrong</h1>
        <p className="mt-2 text-sm text-[var(--glass-text-muted)]">{error}</p>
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
      <div className="rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
        <StatusHeader status={portfolio.status} />

        {portfolio.liveUrl && (
          <a
            href={portfolio.liveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 flex items-center justify-between rounded-lg border border-[var(--input-border)] bg-[var(--surface-secondary)] px-4 py-3 text-sm font-medium hover:border-[var(--color-primary)]"
          >
            <span className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--color-primary)]" />
              {portfolio.liveUrl.replace("https://", "")}
            </span>
            <ExternalLink className="h-4 w-4 text-[var(--glass-text-dim)]" />
          </a>
        )}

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
        <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-5">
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
          <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
            <h2 className="font-semibold">
              {portfolio.status === "TAKEN_DOWN"
                ? "Restore your portfolio"
                : "Keep it forever"}
            </h2>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Your portfolio is included on your plan. It costs nothing and it
              stays online permanently.
            </p>
            <button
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
        <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Pencil className="h-4 w-4 text-[var(--color-primary)]" />
            Edit your portfolio
          </h2>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Add or remove videos, change your brands, update your niches,
            handles and other details — then rebuild your site.
          </p>
          <Link
            href={`/portfolio-maker/edit?token=${encodeURIComponent(token)}&id=${encodeURIComponent(portfolio.id)}`}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[var(--color-primary)] px-5 py-2.5 text-sm font-semibold text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)]"
          >
            <Pencil className="h-4 w-4" />
            Edit details &amp; media
          </Link>
        </div>
      )}

      {/* Regenerate */}
      {canManage && !generating && portfolio.status !== "TAKEN_DOWN" && (
        <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Sparkles className="h-4 w-4 text-[var(--color-primary)]" />
            Quick AI tweak
          </h2>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            {portfolio.regenerationCount}/{portfolio.regenLimit} regenerations
            used. Describe a styling change and our AI will adjust it.
          </p>
          <textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="e.g. make the hero bolder, use a darker palette…"
            className="mt-3 w-full resize-y rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm outline-none focus:border-[var(--color-primary)]"
          />
          <button
            type="button"
            onClick={regenerate}
            disabled={busy === "regenerate"}
            className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--input-border)] px-5 py-2.5 text-sm font-semibold hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:opacity-60"
          >
            {busy === "regenerate" && (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
            )}
            Regenerate
          </button>
        </div>
      )}

      {actionMsg && (
        <p className="mt-4 rounded-lg bg-[var(--surface-secondary)] px-4 py-2.5 text-sm">
          {actionMsg}
        </p>
      )}

      {portfolio.isPaid && portfolio.customDomain && (
        <p className="mt-4 text-center text-sm text-[var(--glass-text-muted)]">
          Custom domain: {portfolio.customDomain}{" "}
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
      <div className="mt-4 flex items-center gap-2 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] px-6 py-4 text-sm text-[var(--glass-text-muted)]">
        <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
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
    <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <Link2 className="h-4 w-4 text-[var(--color-primary)]" />
        Link to your Ripple account
      </h2>
      <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
        Connect this portfolio to your Ripple account so you can manage it when
        signed in — no magic link needed.
      </p>

      {status === "authenticated" ? (
        <button
          type="button"
          onClick={claim}
          disabled={busy}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[var(--color-primary)] px-5 py-2.5 text-sm font-semibold text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
        >
          {busy && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />}
          Claim to my account
        </button>
      ) : status === "loading" ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-[var(--glass-text-dim)]">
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
          className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[var(--input-border)] px-5 py-2.5 text-sm font-semibold transition hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
        >
          <Link2 className="h-4 w-4" />
          Sign in to claim
        </Link>
      )}

      {msg && (
        <p className="mt-3 rounded-lg bg-[var(--surface-secondary)] px-4 py-2.5 text-sm">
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
        <div className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-sm">
          <p className="font-semibold text-[var(--color-danger)]">{phaseSummary.title}</p>
          <p className="mt-0.5 text-[13px] text-[var(--glass-text-muted)]">
            {phaseSummary.body}
          </p>
          {phase && (
            <p className="mt-1 text-[11px] uppercase tracking-wide text-[color-mix(in_srgb,var(--color-danger)_70%,transparent)]">
              phase: {phase}
            </p>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between rounded-lg bg-[var(--surface-secondary)] px-3 py-2 text-sm font-medium hover:bg-[var(--surface-tertiary)]"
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
    <div className="flex items-start gap-3">
      <div>{s.icon}</div>
      <div>
        <h1 className="text-lg font-bold">{s.title}</h1>
        <p className="mt-0.5 text-sm text-[var(--glass-text-muted)]">{s.body}</p>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Globe,
  Sparkles,
  Clock,
} from "lucide-react";
import type { PublicPortfolioView } from "@/lib/portfolio/serialize";
import { formatTrialRemaining } from "@/lib/portfolio/lifecycle";

/** Poll interval while a portfolio is still generating. */
const POLL_MS = 8000;

interface StatusResponse {
  portfolio: PublicPortfolioView;
  canManage: boolean;
}

/**
 * Public status page body. Reads the magic-link `token` from the URL, polls
 * the generation status, and exposes the keep ($50), regenerate and
 * custom-domain actions.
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
        <Loader2 className="h-6 w-6 animate-spin text-[var(--glass-text-dim)]" />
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

  const checkout = async (): Promise<void> => {
    if (!token) return;
    setBusy("checkout");
    setActionMsg(null);
    try {
      const res = await fetch(
        `/api/portfolio/${portfolio.id}/checkout?token=${encodeURIComponent(token)}`,
        { method: "POST" },
      );
      const d = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        error?: string;
      };
      if (d.checkoutUrl) {
        window.location.href = d.checkoutUrl;
      } else {
        setActionMsg(d.error ?? "Could not start checkout.");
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
        setActionMsg("Regeneration started — this page will update shortly.");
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
          <div className="mt-4 flex items-center gap-2 rounded-lg bg-[var(--color-warning)]/10 px-4 py-3 text-sm text-[var(--color-warning)]">
            <Clock className="h-4 w-4" />
            {formatTrialRemaining(portfolio.trialMsRemaining)} in your free
            preview
          </div>
        )}
      </div>

      {/* Keep ($50) */}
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
              A single $50 payment — no subscription. Your portfolio stays
              online permanently.
            </p>
            <button
              type="button"
              onClick={checkout}
              disabled={busy === "checkout"}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--color-primary)] px-6 py-3 text-sm font-semibold text-white disabled:opacity-60"
            >
              {busy === "checkout" && (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              Keep my portfolio — $50
            </button>
          </div>
        )}

      {/* Regenerate */}
      {canManage && !generating && portfolio.status !== "TAKEN_DOWN" && (
        <div className="mt-4 rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Sparkles className="h-4 w-4 text-[var(--color-primary)]" />
            Request changes
          </h2>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            {portfolio.regenerationCount}/{portfolio.regenLimit} regenerations
            used. Describe what you&apos;d like changed.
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
              <Loader2 className="h-4 w-4 animate-spin" />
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
      icon: <Loader2 className="h-6 w-6 animate-spin text-[var(--color-primary)]" />,
      title: "Queued",
      body: "Your portfolio is in the queue. Generation starts shortly.",
    },
    GENERATING: {
      icon: <Loader2 className="h-6 w-6 animate-spin text-[var(--color-primary)]" />,
      title: "Building your portfolio",
      body: "Our AI designer is crafting your site. This can take a few minutes.",
    },
    LIVE_TRIAL: {
      icon: <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />,
      title: "Your portfolio is live",
      body: "Free to preview for 3 days. Keep it for a one-time $50.",
    },
    PAID: {
      icon: <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />,
      title: "Portfolio active",
      body: "Thanks — your portfolio is permanently online.",
    },
    GENERATION_FAILED: {
      icon: <AlertTriangle className="h-6 w-6 text-[var(--color-danger)]" />,
      title: "Generation hit a snag",
      body: "We're on it — our team will retry your portfolio automatically.",
    },
    TAKEN_DOWN: {
      icon: <AlertTriangle className="h-6 w-6 text-[var(--color-warning)]" />,
      title: "Portfolio taken down",
      body: "Your free preview ended. Pay $50 within 30 days to restore it.",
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

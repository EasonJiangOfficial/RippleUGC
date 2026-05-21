"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { PfPortfolioDetail } from "./types";

/** Portfolio detail view — brief, status, live URL, revision history,
 *  and the admin (unlimited) regenerate control. */
export default function PortfolioDetail({
  portfolioId,
  onBack,
}: {
  portfolioId: string;
  onBack: () => void;
}) {
  const [data, setData] = useState<PfPortfolioDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  const [regenMsg, setRegenMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/admin/portfolio-builder/portfolios/${portfolioId}`,
      );
      if (res.ok) {
        const d = (await res.json()) as { portfolio: PfPortfolioDetail };
        setData(d.portfolio);
      }
    } finally {
      setLoading(false);
    }
  }, [portfolioId]);

  useEffect(() => {
    void load();
  }, [load]);

  const regenerate = async (): Promise<void> => {
    if (feedback.trim().length < 4) {
      setRegenMsg("Enter at least a few words of edit instructions.");
      return;
    }
    setRegenerating(true);
    setRegenMsg(null);
    try {
      const res = await fetch(
        `/api/admin/portfolio-builder/portfolios/${portfolioId}/regenerate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedback }),
        },
      );
      const d = (await res.json().catch(() => ({}))) as {
        queued?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setRegenMsg(d.error ?? "Could not queue regeneration.");
        return;
      }
      setRegenMsg("Regeneration queued.");
      setFeedback("");
      await load();
    } finally {
      setRegenerating(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-themed-muted" />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4">
        <BackBtn onBack={onBack} />
        <p className="py-12 text-center text-sm text-themed-muted">
          Portfolio not found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackBtn onBack={onBack} />
        <button
          type="button"
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm text-themed-muted hover:text-themed"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      {/* Header */}
      <GlassCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-themed">{data.slug}</h2>
            <p className="text-sm text-themed-muted">{data.email}</p>
          </div>
          <span className="rounded-full surface-secondary px-3 py-1 text-xs font-medium text-themed">
            {data.status}
          </span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Meta label="Brief version" value={`v${data.briefVersion}`} />
          <Meta
            label="Regenerations"
            value={`${data.regenerationCount} / ${data.regenLimit}`}
          />
          <Meta
            label="Created"
            value={new Date(data.createdAt).toLocaleDateString()}
          />
          <Meta
            label="Trial ends"
            value={
              data.trialEndsAt
                ? new Date(data.trialEndsAt).toLocaleDateString()
                : "—"
            }
          />
        </div>
        {data.liveUrl && (
          <a
            href={data.liveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-blue-500 hover:underline"
          >
            <ExternalLink className="h-4 w-4" />
            {data.liveUrl}
          </a>
        )}
        {data.generationError && (
          <p className="mt-3 break-words rounded bg-red-500/10 px-2 py-1.5 text-xs text-red-500">
            {data.generationError.slice(0, 600)}
          </p>
        )}
      </GlassCard>

      {/* Admin regenerate — unlimited */}
      <GlassCard>
        <h3 className="flex items-center gap-2 text-sm font-medium text-themed">
          <Sparkles className="h-4 w-4 text-blue-500" />
          Edit &amp; regenerate (admin — unlimited)
        </h3>
        <p className="mt-1 text-xs text-themed-dim">
          Enter edit instructions. This runs a Claude Code regeneration against
          the same site. The per-user revision cap does not apply.
        </p>
        <textarea
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="e.g. Make the hero headline punchier and swap the accent color to teal."
          className="glass-input mt-3 w-full px-3 py-2 text-sm"
          disabled={data.status === "GENERATING" || data.status === "PENDING"}
        />
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={regenerate}
            disabled={
              regenerating ||
              data.status === "GENERATING" ||
              data.status === "PENDING"
            }
            className="flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-600 disabled:opacity-50"
          >
            {regenerating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            Regenerate
          </button>
          {regenMsg && (
            <span className="text-sm text-themed-muted">{regenMsg}</span>
          )}
        </div>
        {(data.status === "GENERATING" || data.status === "PENDING") && (
          <p className="mt-2 text-xs text-amber-500">
            A generation is already in progress.
          </p>
        )}
      </GlassCard>

      {/* Revision / job history */}
      <GlassCard>
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
          Revision history
        </h3>
        <div className="space-y-2">
          {data.jobs.length === 0 && (
            <p className="text-sm text-themed-muted">No jobs yet.</p>
          )}
          {data.jobs.map((j) => (
            <div
              key={j.id}
              className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-themed">
                  {j.type}
                </span>
                <span className="text-xs text-themed-dim">
                  {j.status} ·{" "}
                  {new Date(j.createdAt).toLocaleString()}
                  {j.durationMs
                    ? ` · ${Math.round(j.durationMs / 1000)}s`
                    : ""}
                </span>
              </div>
              {j.feedback && (
                <p className="mt-1.5 text-xs text-themed-muted">
                  “{j.feedback}”
                </p>
              )}
              {j.errorMessage && (
                <p className="mt-1.5 break-words rounded bg-red-500/10 px-2 py-1 text-xs text-red-500">
                  {j.errorMessage.slice(0, 300)}
                </p>
              )}
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Brief */}
      <GlassCard>
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
          Brief
        </h3>
        <pre className="max-h-96 overflow-auto rounded-lg bg-[var(--surface-secondary)] p-3 text-xs text-themed-muted">
          {JSON.stringify(data.formData, null, 2)}
        </pre>
      </GlassCard>
    </div>
  );
}

function BackBtn({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="flex items-center gap-1.5 text-sm font-medium text-themed-muted hover:text-themed"
    >
      <ArrowLeft className="h-4 w-4" /> Back to list
    </button>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wide text-themed-dim">
        {label}
      </p>
      <p className="text-sm font-medium text-themed">{value}</p>
    </div>
  );
}

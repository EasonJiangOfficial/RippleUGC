"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ExternalLink,
  Link2,

  Pencil,
  RefreshCw,
  Sparkles,
  Unlink,
  UserRound,
} from "lucide-react";
import { LiveLogStream } from "@/components/portfolio/LiveLogStream";
import PortfolioEditForm from "./PortfolioEditForm";
import type { PfPortfolioDetail, PfPortfolioOwner, PfJob } from "./types";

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
  const [editing, setEditing] = useState(false);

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
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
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

  // Full-settings editor: same multi-step builder the creator uses, in admin
  // (unlimited) mode. On save it returns here and reloads to show GENERATING.
  if (editing) {
    return (
      <PortfolioEditForm
        portfolioId={portfolioId}
        onCancel={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void load();
        }}
      />
    );
  }

  const busy = data.status === "GENERATING" || data.status === "PENDING";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackBtn onBack={onBack} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setEditing(true)}
            disabled={busy}
            title={
              busy ? "Wait for the current generation to finish" : undefined
            }
            className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-semibold text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
          >
            <Pencil className="h-4 w-4" /> Edit full settings
          </button>
          <button
            type="button"
            onClick={load}
            className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm text-themed-muted hover:text-themed"
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </div>

      {/* Header */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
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
                : "-"
            }
          />
        </div>
        {data.liveUrl && (
          <a
            href={data.liveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-primary)] hover:underline"
          >
            <ExternalLink className="h-4 w-4" />
            {data.liveUrl}
          </a>
        )}
        {data.generationError && (
          <p className="mt-3 break-words rounded bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-1.5 text-xs text-[var(--color-danger)]">
            {data.generationError.slice(0, 600)}
          </p>
        )}
      </div>

      {/* Account owner — link/unlink to a Ripple account */}
      <OwnerCard
        portfolioId={data.id}
        portfolioEmail={data.email}
        owner={data.owner}
        onChanged={load}
      />

      {/* Live Claude Code build log */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-themed-muted">
          <Sparkles className="h-4 w-4 text-[var(--color-primary)]" />
          Claude Code: live build log
        </h3>
        <LiveLogStream
          endpoint={`/api/admin/portfolio-builder/portfolios/${data.id}/logs`}
          // Admin sessions can blip — don't permanently stop polling on a
          // 401/403; let the page recover once the session refreshes.
          stopOnAuthFailure={false}
        />
      </div>

      {/* Admin regenerate — unlimited */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h3 className="flex items-center gap-2 text-sm font-medium text-themed">
          <Sparkles className="h-4 w-4 text-[var(--color-primary)]" />
          Edit &amp; regenerate (admin, unlimited)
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
          className="mt-3 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed"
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
            className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
          >
            {regenerating ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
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
          <p className="mt-2 text-xs text-[var(--color-warning)]">
            A generation is already in progress.
          </p>
        )}
      </div>

      {/* Revision / job history */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
          Revision history
        </h3>
        <div className="space-y-2">
          {data.jobs.length === 0 && (
            <p className="text-sm text-themed-muted">No jobs yet.</p>
          )}
          {data.jobs.map((j) => (
            <JobHistoryRow key={j.id} job={j} portfolioId={data.id} />
          ))}
        </div>
      </div>

      {/* Brief */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-themed-muted">
          Brief
        </h3>
        <pre className="max-h-96 overflow-auto rounded-lg bg-[var(--surface-secondary)] p-3 text-xs text-themed-muted">
          {JSON.stringify(data.formData, null, 2)}
        </pre>
      </div>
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

/**
 * Account-owner card — links this portfolio to a Ripple user account, or
 * unlinks it. Admin override: unlike the self-serve claim flow, the account
 * email does NOT have to match the portfolio's email. On success it reloads the
 * detail so the displayed owner reflects the change.
 */
function OwnerCard({
  portfolioId,
  portfolioEmail,
  owner,
  onChanged,
}: {
  portfolioId: string;
  portfolioEmail: string;
  owner: PfPortfolioOwner | null;
  onChanged: () => Promise<void> | void;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<"link" | "unlink" | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );

  const link = async (): Promise<void> => {
    const target = email.trim();
    if (target.length < 3 || !target.includes("@")) {
      setMsg({ kind: "err", text: "Enter the account's email address." });
      return;
    }
    setBusy("link");
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/portfolio-builder/portfolios/${portfolioId}/owner`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: target }),
        },
      );
      const d = (await res.json().catch(() => ({}))) as {
        owner?: PfPortfolioOwner | null;
        error?: string;
      };
      if (!res.ok) {
        setMsg({ kind: "err", text: d.error ?? "Could not link account." });
        return;
      }
      setMsg({ kind: "ok", text: `Linked to ${d.owner?.email ?? target}.` });
      setEmail("");
      await onChanged();
    } catch {
      setMsg({ kind: "err", text: "Connection error." });
    } finally {
      setBusy(null);
    }
  };

  const unlink = async (): Promise<void> => {
    setBusy("unlink");
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/portfolio-builder/portfolios/${portfolioId}/owner`,
        { method: "DELETE" },
      );
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg({ kind: "err", text: d.error ?? "Could not unlink." });
        return;
      }
      setMsg({ kind: "ok", text: "Owner unlinked." });
      await onChanged();
    } catch {
      setMsg({ kind: "err", text: "Connection error." });
    } finally {
      setBusy(null);
    }
  };

  const emailMismatch =
    owner != null &&
    owner.email.trim().toLowerCase() !== portfolioEmail.trim().toLowerCase();

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
      <h3 className="flex items-center gap-2 text-sm font-medium text-themed">
        <UserRound className="h-4 w-4 text-[var(--color-primary)]" />
        Account owner
      </h3>
      <p className="mt-1 text-xs text-themed-dim">
        Link this portfolio to a Ripple account so it shows up in that user’s
        dashboard and marketplace profile. The account email does not have to
        match the portfolio email.
      </p>

      <div className="mt-3 rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm">
        {owner ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium text-themed">
                {owner.name?.trim() || owner.email}
              </p>
              {owner.name?.trim() && (
                <p className="text-xs text-themed-muted">{owner.email}</p>
              )}
              {emailMismatch && (
                <p className="mt-1 text-xs text-[var(--color-warning)]">
                  Note: linked account email differs from the portfolio email (
                  {portfolioEmail}).
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={unlink}
              disabled={busy !== null}
              className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm text-themed-muted hover:text-themed disabled:opacity-50"
            >
              {busy === "unlink" ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              ) : (
                <Unlink className="h-4 w-4" />
              )}
              Unlink
            </button>
          </div>
        ) : (
          <p className="text-themed-muted">
            Not linked to any account (unclaimed).
          </p>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void link();
          }}
          placeholder={
            owner ? "Re-link to a different email…" : portfolioEmail
          }
          className="min-w-0 flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed"
          disabled={busy !== null}
        />
        <button
          type="button"
          onClick={link}
          disabled={busy !== null || email.trim().length === 0}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
        >
          {busy === "link" ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
          ) : (
            <Link2 className="h-4 w-4" />
          )}
          {owner ? "Re-link" : "Link account"}
        </button>
      </div>

      {msg && (
        <p
          className={`mt-2 text-sm ${
            msg.kind === "ok" ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"
          }`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}

/**
 * One row in the revision history. Collapsed by default; expands to show the
 * structured failure context (phase, stdout/stderr tails, workdir snapshot)
 * and a button to load that specific job's full log stream.
 */
function JobHistoryRow({
  job,
  portfolioId,
}: {
  job: PfJob;
  portfolioId: string;
}) {
  const [showLogs, setShowLogs] = useState(false);
  const isFailed = job.status === "FAILED";
  const ctx = (job.errorContext ?? null) as
    | {
        exitCode?: number | null;
        durationMs?: number;
        stdoutTail?: string;
        stderrTail?: string;
        workdirEntries?: string[];
        workdirChecks?: Record<string, boolean>;
        briefHash?: string;
        notes?: string;
      }
    | null;

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-themed">{job.type}</span>
        <span className="text-xs text-themed-dim">
          {job.status} · {new Date(job.createdAt).toLocaleString()}
          {job.durationMs ? ` · ${Math.round(job.durationMs / 1000)}s` : ""}
        </span>
      </div>
      {job.feedback && (
        <p className="mt-1.5 text-xs text-themed-muted">“{job.feedback}”</p>
      )}
      {isFailed && job.errorPhase && (
        <p className="mt-1.5 inline-block rounded bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-danger)]">
          phase: {job.errorPhase}
        </p>
      )}
      {job.errorMessage && (
        <p className="mt-1.5 break-words rounded bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-1 text-xs text-[var(--color-danger)]">
          {job.errorMessage}
        </p>
      )}
      {isFailed && ctx && (
        <div className="mt-2 space-y-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-2 text-[11px] text-themed-muted">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {typeof ctx.exitCode === "number" && (
              <span>
                <span className="text-themed-dim">exit:</span> {ctx.exitCode}
              </span>
            )}
            {typeof ctx.durationMs === "number" && (
              <span>
                <span className="text-themed-dim">duration:</span>{" "}
                {Math.round(ctx.durationMs / 1000)}s
              </span>
            )}
            {ctx.briefHash && (
              <span>
                <span className="text-themed-dim">brief:</span> {ctx.briefHash}
              </span>
            )}
          </div>
          {ctx.workdirEntries && ctx.workdirEntries.length > 0 && (
            <div>
              <p className="text-themed-dim">workdir entries at failure:</p>
              <p className="mt-0.5 break-all font-mono text-[10px]">
                {ctx.workdirEntries.join(" · ")}
              </p>
            </div>
          )}
          {ctx.workdirChecks && (
            <div>
              <p className="text-themed-dim">expected output dirs:</p>
              <p className="mt-0.5 font-mono text-[10px]">
                {Object.entries(ctx.workdirChecks)
                  .map(([k, v]) => `${k}=${v ? "yes" : "no"}`)
                  .join(" · ")}
              </p>
            </div>
          )}
          {ctx.stdoutTail && (
            <details>
              <summary className="cursor-pointer text-themed-dim">
                stdout tail ({ctx.stdoutTail.length} chars)
              </summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-black/40 p-2 font-mono text-[10px] text-themed">
                {ctx.stdoutTail}
              </pre>
            </details>
          )}
          {ctx.stderrTail && (
            <details>
              <summary className="cursor-pointer text-themed-dim">
                stderr tail ({ctx.stderrTail.length} chars)
              </summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-black/40 p-2 font-mono text-[10px] text-[var(--color-danger)]">
                {ctx.stderrTail}
              </pre>
            </details>
          )}
          {ctx.notes && (
            <p className="text-themed-dim">
              <span className="font-semibold">notes:</span> {ctx.notes}
            </p>
          )}
        </div>
      )}
      <div className="mt-2">
        <button
          type="button"
          onClick={() => setShowLogs((s) => !s)}
          className="text-[11px] font-medium text-[var(--color-primary)] hover:underline"
        >
          {showLogs ? "Hide logs" : "Show this job's logs"}
        </button>
      </div>
      {showLogs && (
        <div className="mt-2">
          <LiveLogStream
            endpoint={`/api/admin/portfolio-builder/portfolios/${portfolioId}/logs?jobId=${job.id}`}
            alwaysPoll={false}
            // Admin: don't permanently stop on a transient 401/403.
            stopOnAuthFailure={false}
          />
        </div>
      )}
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wide text-themed-dim">
        {label}
      </p>
      <p className="text-sm font-medium font-mono tabular-nums text-themed">
        {value}
      </p>
    </div>
  );
}

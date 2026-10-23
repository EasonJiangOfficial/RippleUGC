"use client";
/**
 * ⛔ RETIRED — OLD PORTFOLIO BUILDER (owner, 2026-08-27:
 * "comment out the whole portoflio builder code now theres a differnet ripple
 * portofolio feaure" / "commeted out for old portfolio maker").
 *
 * This file is kept, not deleted. The middleware 404s every route below while
 * PORTFOLIO_BUILDER_ENABLED is false. THE SWITCH LIVES IN
 * lib/portfolio/builder-enabled.ts — flip it to bring this back.
 */
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

/** Admin dashboard — portfolio list + lifecycle actions. */

interface AdminJob {
  id: string;
  type: string;
  status: string;
  feedback: string | null;
  errorMessage: string | null;
  createdAt: string;
}

interface AdminPortfolio {
  id: string;
  slug: string;
  email: string;
  status: string;
  subdomain: string | null;
  regenerationCount: number;
  regenLimit: number;
  createdAt: string;
  trialEndsAt: string | null;
  jobs: AdminJob[];
  _count: { assets: number };
}

const STATUSES = [
  "ALL",
  "PENDING",
  "GENERATING",
  "LIVE_TRIAL",
  "PAID",
  "GENERATION_FAILED",
  "TAKEN_DOWN",
  "DELETED",
];

export default function AdminPortfoliosPage() {
  const [portfolios, setPortfolios] = useState<AdminPortfolio[]>([]);
  const [filter, setFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = filter === "ALL" ? "" : `?status=${filter}`;
      const res = await fetch(`/api/admin/portfolios${q}`);
      if (res.ok) {
        const d = (await res.json()) as { portfolios: AdminPortfolio[] };
        setPortfolios(d.portfolios);
      }
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (
    id: string,
    action: string,
    jobId?: string,
  ): Promise<void> => {
    setBusy(`${id}:${action}`);
    try {
      await fetch("/api/admin/portfolios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, jobId }),
      });
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <div className="flex items-center justify-between">
        <h1 className="text-heading-3">Portfolios</h1>
        <button
          type="button"
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-[var(--input-border)] px-3 py-1.5 text-sm"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              filter === s
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "border border-[var(--input-border)]"
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-20">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} />
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          {portfolios.length === 0 && (
            <p className="py-12 text-center text-sm text-[var(--glass-text-muted)]">
              No portfolios.
            </p>
          )}
          {portfolios.map((p) => {
            const pendingRegen = p.jobs.find(
              (j) => j.status === "NEEDS_APPROVAL",
            );
            return (
              <div
                key={p.id}
                className="rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{p.slug}</p>
                    <p className="text-xs text-[var(--glass-text-muted)]">
                      {p.email} ·{" "}
                      <span className="font-mono tabular-nums">
                        {p._count.assets}
                      </span>{" "}
                      assets · regen{" "}
                      <span className="font-mono tabular-nums">
                        {p.regenerationCount}/{p.regenLimit}
                      </span>
                    </p>
                  </div>
                  <span className="rounded-full bg-[var(--surface-secondary)] px-2.5 py-1 text-xs font-medium">
                    {p.status}
                  </span>
                </div>

                {p.jobs[0]?.errorMessage && (
                  <p className="mt-2 rounded bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-1 text-xs text-[var(--color-danger)]">
                    {p.jobs[0].errorMessage.slice(0, 200)}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  <AdminBtn
                    label="Requeue"
                    onClick={() => act(p.id, "requeue")}
                    busy={busy === `${p.id}:requeue`}
                  />
                  {pendingRegen && (
                    <AdminBtn
                      label="Approve regeneration"
                      onClick={() =>
                        act(p.id, "approve-regeneration", pendingRegen.id)
                      }
                      busy={busy === `${p.id}:approve-regeneration`}
                    />
                  )}
                  {(p.status === "LIVE_TRIAL" || p.status === "PAID") && (
                    <AdminBtn
                      label="Take down"
                      onClick={() => act(p.id, "take-down")}
                      busy={busy === `${p.id}:take-down`}
                    />
                  )}
                  <AdminBtn
                    label="Delete"
                    danger
                    onClick={() => act(p.id, "delete")}
                    busy={busy === `${p.id}:delete`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}

function AdminBtn({
  label,
  onClick,
  busy,
  danger,
}: {
  label: string;
  onClick: () => void;
  busy: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
        danger
          ? "border border-[var(--color-danger)] text-[var(--color-danger)]"
          : "border border-[var(--input-border)]"
      }`}
    >
      {busy && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />}
      {label}
    </button>
  );
}

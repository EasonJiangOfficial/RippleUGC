"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import PortfolioDetail from "./PortfolioDetail";
import type { PfPortfolioListItem } from "./types";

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

/** Browsable portfolio list — click into any to open its detail view. */
export default function PortfolioListSection() {
  const [items, setItems] = useState<PfPortfolioListItem[]>([]);
  const [filter, setFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = filter === "ALL" ? "" : `?status=${filter}`;
      const res = await fetch(`/api/admin/portfolios${q}`);
      if (res.ok) {
        const d = (await res.json()) as { portfolios: PfPortfolioListItem[] };
        setItems(d.portfolios);
      }
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  if (selectedId) {
    return (
      <PortfolioDetail
        portfolioId={selectedId}
        onBack={() => {
          setSelectedId(null);
          void load();
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-themed">All portfolios</h2>
        <button
          type="button"
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm text-themed-muted hover:text-themed"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              filter === s
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "border border-themed text-themed-muted hover:text-themed"
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-20">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
        </div>
      ) : items.length === 0 ? (
        <p className="py-12 text-center text-sm text-themed-muted">
          No portfolios.
        </p>
      ) : (
        <div className="space-y-2">
          {items.map((p) => (
            <div
              key={p.id}
              onClick={() => setSelectedId(p.id)}
              className="cursor-pointer rounded-xl border border-themed bg-[var(--surface)] p-4 transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-themed">
                    {p.slug}
                  </p>
                  <p className="truncate text-xs text-themed-muted">
                    {p.email} · <span className="font-mono tabular-nums">{p._count.assets}</span> assets · regen{" "}
                    <span className="font-mono tabular-nums">{p.regenerationCount}/{p.regenLimit}</span>
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="rounded-full surface-secondary px-2.5 py-1 text-xs font-medium text-themed">
                    {p.status}
                  </span>
                  <ChevronRight className="h-4 w-4 text-themed-dim" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

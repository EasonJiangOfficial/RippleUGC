"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Cost-per-download tile for the brand analytics dashboard.
 *
 * Shows **Cost per download = Total Paid ÷ downloads** for the period being
 * viewed (the hero 30d / 90d window). The brand enters downloads PER CALENDAR
 * MONTH; this tile sums BOTH sides over the SAME calendar months the active
 * window covers (`monthsForWindow`): the stored downloads (`sumDownloadsForWindow`)
 * AND the brand's accrued spend (`sumPaidForMonths` over the server-computed
 * `paidByMonth`). Summing the paid numerator and downloads denominator over the
 * identical calendar-month set keeps the ratio period-coherent — earlier this
 * tile divided trailing-30/90-DAY paid by calendar-MONTH downloads, an
 * incoherent mismatch.
 *
 * Graceful when no downloads are entered: it renders "—" with an "Add downloads"
 * affordance that reveals a small inline editor (defaulting to the current
 * month) which PUTs to `/api/brand/monthly-downloads`. After a save it refetches
 * so the metric updates immediately.
 *
 * Brand-scoped end-to-end: the endpoint resolves the brand from the session, so
 * this component never sends a brandId and can only ever touch its own rows.
 *
 * Client-safe: imports only React/lucide + the pure cpm/period helpers + the
 * client-safe `DashboardWindow` type — never the `@/lib/community` server barrel.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Download, Plus, Check, X } from "lucide-react";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import { costPerDownload, fmtCpm } from "@/lib/brand/cpm";
import {
  sumDownloadsForWindow,
  monthsForWindow,
  monthsInWindow,
  type DownloadsRow,
} from "@/lib/brand/monthly-downloads";
import { sumPaidForMonths, type PaidByMonth } from "@/lib/brand/monthly-paid";

interface CostPerDownloadTileProps {
  /** The active dashboard window — selects which calendar months to sum. */
  window: DashboardWindow;
}

const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

interface DownloadsState {
  rows: DownloadsRow[];
  current: { year: number; month: number };
  /** This brand's accrued spend per calendar month — the paid numerator. */
  paidByMonth: PaidByMonth[];
}

export function CostPerDownloadTile({ window }: CostPerDownloadTileProps) {
  const [state, setState] = useState<DownloadsState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editYear, setEditYear] = useState<number | null>(null);
  const [editMonth, setEditMonth] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  const fetchRows = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/brand/monthly-downloads");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: DownloadsState = await res.json();
      setState(json);
      setError("");
    } catch {
      setError("Could not load downloads");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  // Numerator + denominator both summed across the SAME calendar months the
  // active window covers — paid(those months) ÷ downloads(those same months) —
  // so the cost-per-download ratio is period-coherent.
  const windowDownloads = useMemo(() => {
    if (!state) return 0;
    return sumDownloadsForWindow(state.rows, window);
  }, [state, window]);

  const windowPaid = useMemo(() => {
    if (!state) return 0;
    return sumPaidForMonths(state.paidByMonth, monthsForWindow(window));
  }, [state, window]);

  const cpd = costPerDownload(windowPaid, windowDownloads);
  const periodLabel = window === "90d" ? "last 90 days" : "last 30 days";
  const monthsCount = monthsInWindow(window);

  const openEditor = () => {
    if (state) {
      setEditYear(state.current.year);
      setEditMonth(state.current.month);
      // Prefill with the current month's stored value if present.
      const existing = state.rows.find(
        (r) => r.year === state.current.year && r.month === state.current.month,
      );
      setDraft(existing ? String(existing.downloads) : "");
    }
    setEditing(true);
  };

  const save = async () => {
    if (editYear === null || editMonth === null) return;
    const downloads = Math.max(0, Math.floor(Number(draft) || 0));
    setIsSaving(true);
    try {
      const res = await fetch("/api/brand/monthly-downloads", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: editYear, month: editMonth, downloads }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditing(false);
      await fetchRows();
    } catch {
      setError("Could not save downloads");
    } finally {
      setIsSaving(false);
    }
  };

  const hasDownloads = windowDownloads > 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      className="chart-card relative overflow-hidden p-5 sm:p-6"
    >
      <span
        aria-hidden
        className="absolute inset-x-0 top-0 h-[3px]"
        style={{ background: "var(--chart-earnings)" }}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                background:
                  "color-mix(in srgb, var(--chart-earnings) 14%, transparent)",
                color: "var(--chart-earnings)",
              }}
            >
              <Download className="h-[18px] w-[18px]" />
            </span>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
              Cost per download
            </p>
          </div>
          <p className="nums mt-3 text-[40px] font-bold leading-none tracking-tight text-themed">
            {isLoading ? "…" : fmtCpm(cpd)}
          </p>
          <p className="mt-2 text-[11px] font-medium text-themed-dim">
            {hasDownloads
              ? `${windowDownloads.toLocaleString()} downloads · ${periodLabel}`
              : isLoading
                ? "Loading…"
                : `No downloads entered for the ${periodLabel}`}
          </p>
          {error && (
            <p className="mt-1 text-[11px] font-medium text-[var(--color-danger)]">{error}</p>
          )}
        </div>

        {/* Editor / add affordance */}
        {!editing ? (
          <button
            type="button"
            onClick={openEditor}
            className="inline-flex items-center gap-1.5 rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            {hasDownloads ? "Update downloads" : "Add downloads"}
          </button>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[11px] text-themed-dim">
              <span>Month</span>
              <Select value={(editMonth) || "__empty__"} onValueChange={(v) => setEditMonth(Number(v))} disabled={isSaving}>
                <SelectTrigger className="rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60" aria-label="Downloads month">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                {MONTH_LABELS.map((label, i) => (
                  <SelectItem key={label} value={i + 1}>
                    {label} {editYear ?? ""}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-themed-dim">
              <span>Downloads</span>
              <input
                type="number"
                min={0}
                inputMode="numeric"
                aria-label="Downloads count"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={isSaving}
                placeholder="0"
                className="w-28 rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60"
              />
            </label>
            <button
              type="button"
              onClick={() => void save()}
              disabled={isSaving}
              className="inline-flex h-[26px] items-center gap-1 rounded-md bg-[var(--chart-earnings)] px-2.5 text-xs font-medium text-[var(--accent-fill-label)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <Check className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={isSaving}
              aria-label="Cancel"
              className="inline-flex h-[26px] items-center rounded-md surface-secondary px-2 text-xs text-themed-muted hover:bg-[var(--surface-hover)] disabled:opacity-60"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
      <p className="mt-3 text-[11px] text-themed-dim">
        Total Paid ÷ downloads, summed across the {monthsCount === 1 ? "current" : `trailing ${monthsCount}`}{" "}
        {monthsCount === 1 ? "month" : "calendar months"} for this window.
      </p>
    </motion.div>
  );
}

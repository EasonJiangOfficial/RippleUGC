"use client";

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
import { Download, Plus, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { SECONDARY_BUTTON } from "./card-chrome";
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

/** Input/select chrome: raised fill, load-bearing 1px edge (≥3:1), radius 0. */
const FIELD_CLASS =
  "h-[30px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-body-sm text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60";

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
    // Flat card, hairline, radius 0 — the ui/StatCard grammar. The 3px accent
    // bar and the tinted rounded icon chip are gone (V2.1: the icon is the
    // only colour), as is the framer-motion mount fade (motion is an event).
    <div className="chart-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="shrink-0"
              style={{ color: "var(--chart-earnings)" }}
            >
              <Download className="h-4 w-4" />
            </span>
            <p className="font-mono text-micro uppercase text-themed-muted">
              Cost per download
            </p>
          </div>
          <p className="nums mt-3 font-mono text-[34px] font-semibold leading-none tracking-tight text-themed">
            {isLoading ? "…" : fmtCpm(cpd)}
          </p>
          <p className="mt-2 text-micro normal-case text-themed-muted">
            {hasDownloads
              ? `${windowDownloads.toLocaleString()} downloads · ${periodLabel}`
              : isLoading
                ? "Loading…"
                : `No downloads entered for the ${periodLabel}`}
          </p>
          {error && (
            <p className="mt-1 text-micro normal-case text-[var(--color-danger)]">
              {error}
            </p>
          )}
        </div>

        {/* Editor / add affordance */}
        {!editing ? (
          <button
            type="button"
            onClick={openEditor}
            className={SECONDARY_BUTTON}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {hasDownloads ? "Update downloads" : "Add downloads"}
          </button>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 font-mono text-micro uppercase text-themed-muted">
              <span>Month</span>
              <select
                aria-label="Downloads month"
                value={editMonth ?? ""}
                onChange={(e) => setEditMonth(Number(e.target.value))}
                disabled={isSaving}
                className={FIELD_CLASS}
              >
                {MONTH_LABELS.map((label, i) => (
                  <option key={label} value={i + 1}>
                    {label} {editYear ?? ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 font-mono text-micro uppercase text-themed-muted">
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
                className={cn(FIELD_CLASS, "nums w-28")}
              />
            </label>
            {/* The one Klein primary on this tile. */}
            <button
              type="button"
              onClick={() => void save()}
              disabled={isSaving}
              className="inline-flex h-[30px] items-center gap-1 border border-transparent bg-[var(--color-primary)] px-2.5 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={isSaving}
              aria-label="Cancel"
              className="inline-flex h-[30px] items-center border border-[var(--border-strong)] px-2 text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-60"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      <p className="mt-3 text-micro normal-case text-themed-muted">
        Total Paid ÷ downloads, summed across the {monthsCount === 1 ? "current" : `trailing ${monthsCount}`}{" "}
        {monthsCount === 1 ? "month" : "calendar months"} for this window.
      </p>
    </div>
  );
}

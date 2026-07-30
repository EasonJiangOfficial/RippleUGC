"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * AdminUltraOpsPanel — the admin "Today's operations" card (Inc 9, plan §299).
 * Pilot-minimal: one row per Ultra creator with next post time, assigned VA,
 * today's PRE/POST warmup chips, missed-count badge, and amber config
 * warnings (incl. "READY folder not configured"). Mounted at the top of
 * AdminUltraTab (ops is the daily surface); follows the Inc 5
 * AdminVaShiftCard pattern: separate child component + dedicated admin route.
 */
import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, RefreshCw } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Badge } from "@/components/ui/Badge";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";
import type { OpsCreatorRow } from "@/lib/ultra/ops-panel";

const TASK_CHIP: Record<string, string> = {
  PENDING: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  DONE: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  MISSED: "bg-red-500/15 text-red-400 border-red-500/30",
};

function formatNextPost(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function AdminUltraOpsPanel() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<OpsCreatorRow[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/ultra/operations");
      const data = await readAdminApiResponse<{ creators: OpsCreatorRow[] }>(res);
      if (!data) return;
      setRows(data.creators);
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card className="p-5 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={<><em>Today&rsquo;s</em> operations</>}
        description="Per Ultra creator: next post, assigned VA, today's warmup tasks, and config gaps that would hold imports or dispatch."
        icon={Activity}
        accent="blue"
        meta={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted hover:text-themed disabled:opacity-50"
          >
            {loading ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Refresh
          </button>
        }
      />

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300"
        >
          {error}
        </p>
      )}

      {loading && rows.length === 0 ? (
        <p className="text-sm text-themed-muted">Loading operations…</p>
      ) : rows.length === 0 && !error ? (
        <p className="text-sm text-themed-muted">No Ultra creators yet.</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <div
              key={row.creatorId}
              className="space-y-2 rounded-lg border border-themed p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-sm font-medium text-themed">
                    {row.creatorName || row.creatorEmail}
                  </span>
                  <p className="text-xs text-themed-dim">{row.creatorEmail}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-themed-muted">
                  <span>
                    Next post:{" "}
                    <span className="font-medium text-themed tabular-nums">
                      {formatNextPost(row.nextPostAt)}
                    </span>
                  </span>
                  <span>
                    VA:{" "}
                    <span className="font-medium text-themed">
                      {row.va ? row.va.name || row.va.email : "—"}
                    </span>
                  </span>
                  {row.missedCount > 0 && (
                    <Badge variant="error" className="tabular-nums">
                      {row.missedCount} missed
                    </Badge>
                  )}
                </div>
              </div>

              {row.todayTasks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {row.todayTasks.map((task, i) => (
                    <span
                      key={`${task.kind}-${task.windowStart}-${i}`}
                      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${TASK_CHIP[task.status] ?? TASK_CHIP.PENDING}`}
                    >
                      {task.kind} · {task.status}
                    </span>
                  ))}
                </div>
              )}

              {row.warnings.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <AlertTriangle
                    className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400"
                    aria-hidden
                  />
                  {/* Key includes the index: two same-named campaigns emit
                      IDENTICAL warning strings, so the string alone collides. */}
                  {row.warnings.map((warning, i) => (
                    <Badge key={`${i}-${warning}`} variant="warning">
                      {warning}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

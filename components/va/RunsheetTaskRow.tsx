"use client";

/**
 * RunsheetTaskRow — the CLAIM → run → DONE control for ONE per-post warmup task
 * (PRE = warm-up, POST = engage) on the /va/today runsheet.
 *
 * DISTINCT from components/va/WarmupTaskRow.tsx (the daily WarmupTask checklist,
 * whose DTO carries follower counts). This row carries the runsheet shape
 * (window times + task kind) and posts to the SEPARATE VaWarmupTask routes
 * /api/va/warmup-task/[id]/{claim,complete}. The act()/onChanged/busy/rowError
 * pattern + Claim(Hand)/Done(Check) buttons mirror WarmupTaskRow verbatim.
 *
 * MONEY-FREE: renders only window times + status. No pay/token/follower field.
 */
import { useCallback, useState } from "react";
import { Check, Hand } from "lucide-react";
import type { RunsheetRow } from "@/lib/va/runsheet";

function fmtTime(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
}

const STATUS_TONE: Record<RunsheetRow["status"], string> = {
  PENDING: "text-[var(--glass-text-muted)]",
  DONE: "text-[var(--color-success)]",
  MISSED: "text-[var(--color-danger)]",
};

const STATUS_LABEL: Record<RunsheetRow["status"], string> = {
  PENDING: "To do",
  DONE: "Done",
  MISSED: "Missed",
};

export function RunsheetTaskRow({
  task,
  label,
  timezone,
  onChanged,
}: {
  task: RunsheetRow;
  label: string;
  timezone: string;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  const act = useCallback(
    async (path: string) => {
      setBusy(true);
      setRowError(null);
      try {
        const res = await fetch(path, { method: "POST" });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? `Action failed (${res.status})`);
        }
        await onChanged();
      } catch (e) {
        setRowError(e instanceof Error ? e.message : "Action failed");
      } finally {
        setBusy(false);
      }
    },
    [onChanged],
  );

  const range = `${fmtTime(task.windowStart, timezone)}–${fmtTime(task.windowEnd, timezone)}`;
  const label2 = task.claimed && task.status === "PENDING" ? "In progress" : STATUS_LABEL[task.status];

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-secondary)] px-3 py-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-themed">
        {label}
      </span>
      <span className="tabular-nums text-xs text-[var(--glass-text-muted)]">
        {range}
      </span>
      <span className={`ml-auto text-[11px] font-medium ${STATUS_TONE[task.status]}`}>
        {label2}
      </span>

      {task.status === "PENDING" && !task.claimed && (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(`/api/va/warmup-task/${task.taskId}/claim`)}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
        >
          <Hand className="h-3.5 w-3.5" />
          Claim
        </button>
      )}
      {task.status === "PENDING" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(`/api/va/warmup-task/${task.taskId}/complete`)}
          className="flex items-center gap-1.5 rounded-lg bg-[var(--success-fill)] px-3 py-1.5 text-xs font-medium text-[var(--success-fill-label)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          Mark done
        </button>
      )}
      {rowError && (
        <span className="w-full text-[11px] text-[var(--color-danger)]">
          {rowError}
        </span>
      )}
    </div>
  );
}

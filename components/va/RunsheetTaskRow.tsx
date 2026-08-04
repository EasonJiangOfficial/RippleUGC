"use client";

/**
 * RunsheetTaskRow — the CLAIM → run → DONE control for ONE per-post warmup task
 * (PRE = warm-up, POST = engage) on the /va/today runsheet.
 *
 * DISTINCT from components/va/WarmupTaskRow.tsx (the daily WarmupTask checklist,
 * whose DTO carries follower counts). This row carries the runsheet shape
 * (window times + task kind) and posts to the SEPARATE VaWarmupTask routes
 * /api/va/warmup-task/[id]/{claim,complete}. The act()/onChanged/busy/rowError
 * pattern + Claim(Hand)/Done(Check) buttons mirror WarmupTaskRow — whose button
 * classes and status-dot vocabulary it now IMPORTS rather than re-declaring, so
 * the two rows can only ever look the same.
 *
 * MONEY-FREE: renders only window times + status. No pay/token/follower field.
 */
import { useCallback, useState } from "react";
import { Check, Hand } from "lucide-react";
import {
  CLAIM_BUTTON_CLASS,
  DONE_BUTTON_CLASS,
} from "@/components/va/WarmupTaskRow";
import type { RunsheetRow } from "@/lib/va/runsheet";

function fmtTime(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
}

const STATUS_TONE: Record<RunsheetRow["status"], string> = {
  PENDING: "text-themed-muted",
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
  const inProgress = task.claimed && task.status === "PENDING";
  const statusLabel = inProgress ? "In progress" : STATUS_LABEL[task.status];
  const statusTone = inProgress ? "text-themed" : STATUS_TONE[task.status];

  return (
    <div className="flex flex-wrap items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2">
      <span className="font-mono text-micro uppercase text-themed">{label}</span>
      <span className="font-mono text-mono-data tabular-nums text-themed-muted">
        {range}
      </span>
      <span
        className={`ml-auto inline-flex items-center gap-[7px] whitespace-nowrap font-mono text-micro uppercase ${statusTone}`}
      >
        <i className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden="true" />
        {statusLabel}
      </span>

      {task.status === "PENDING" && !task.claimed && (
        <button
          type="button"
          disabled={busy}
          onClick={() => act(`/api/va/warmup-task/${task.taskId}/claim`)}
          className={CLAIM_BUTTON_CLASS}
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
          className={DONE_BUTTON_CLASS}
        >
          <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
          Mark done
        </button>
      )}
      {rowError && (
        <span className="w-full text-body-sm text-[var(--color-danger)]">
          {rowError}
        </span>
      )}
    </div>
  );
}

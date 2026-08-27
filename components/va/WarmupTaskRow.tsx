"use client";

/**
 * Shared VA warmup-task row — the CLAIM → run → MARK DONE control for one
 * IG/TikTok account's daily human warmup task.
 *
 * Rendered by BOTH the day's cross-creator queue (app/va/warmup/page.tsx) and
 * the per-creator view (app/va/[creatorId]/page.tsx), so the claim/complete
 * mechanics + status vocabulary live in ONE place and never drift. Extracted
 * verbatim from the original inline TaskRow in app/va/warmup/page.tsx.
 *
 * Mutations hit the assignment-scoped, double-guarded routes
 * POST /api/va/warmup/[id]/claim and /complete (lib/va/warmup-actions.ts):
 * the acting VA can only ever touch a task for a creator assigned to them,
 * regardless of which page rendered this row.
 *
 * MONEY-FREE by construction: the DTO carries only account + task fields
 * (platform, handle, follower count, status, notes, timestamps). There is no
 * earnings / pay / payout / token / cookie field to render, and this component
 * never posts, submits, or schedules content.
 */
import { useCallback, useState } from "react";
import { Check, Hand } from "lucide-react";
import { InstagramIcon, TikTokIcon } from "@/components/ui/PlatformIcon";
import { formatHandle } from "@/lib/platform-display";

// ─── Shared warmup-task DTO (mirrors the VA warmup API routes) ───────────────

export type WarmupStatus =
  | "PENDING"
  | "CLAIMED"
  | "DONE"
  | "QA_PASSED"
  | "QA_FAILED";

export interface WarmupTaskDto {
  id: string;
  status: WarmupStatus;
  claimedAt: string | null;
  completedAt: string | null;
  notes: string | null;
  creator: { id: string; name: string | null; email: string };
  account: {
    id: string;
    platform: "INSTAGRAM" | "TIKTOK";
    username: string;
    followersCount: number | null;
  };
}

// ─── Presentational helpers ──────────────────────────────────────────────────

export function PlatformGlyph({
  platform,
}: {
  platform: WarmupTaskDto["account"]["platform"];
}) {
  const cls = "h-4 w-4";
  return platform === "INSTAGRAM" ? (
    <InstagramIcon className={`${cls} text-[var(--color-instagram)]`} />
  ) : (
    <TikTokIcon className={`${cls} text-themed`} />
  );
}

export const STATUS_LABEL: Record<WarmupStatus, string> = {
  PENDING: "To do",
  CLAIMED: "In progress",
  DONE: "Done — awaiting QA",
  QA_PASSED: "QA passed",
  QA_FAILED: "QA failed",
};

export function StatusPill({ status }: { status: WarmupStatus }) {
  const tone =
    status === "PENDING"
      ? "text-[var(--glass-text-muted)]"
      : status === "CLAIMED"
        ? "text-[var(--color-primary)]"
        : status === "DONE"
          ? "text-[var(--color-warning)]"
          : status === "QA_PASSED"
            ? "text-[var(--color-success)]"
            : "text-[var(--color-danger)]";
  return (
    <span className={`text-[11px] font-medium ${tone}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

// ─── Row ─────────────────────────────────────────────────────────────────────

export function WarmupTaskRow({
  task,
  onChanged,
}: {
  task: WarmupTaskDto;
  onChanged: () => Promise<void>;
}) {
  const [notes, setNotes] = useState(task.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  const act = useCallback(
    async (path: string, body?: unknown) => {
      setBusy(true);
      setRowError(null);
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: body ? { "Content-Type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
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

  const isDone =
    task.status === "DONE" ||
    task.status === "QA_PASSED" ||
    task.status === "QA_FAILED";

  return (
    <li className="rounded-lg bg-[var(--surface-secondary)] px-3 py-2.5">
      <div className="flex items-center gap-2">
        <PlatformGlyph platform={task.account.platform} />
        <span className="truncate text-sm text-themed">
          {formatHandle(task.account.username)}
        </span>
        {typeof task.account.followersCount === "number" && (
          <span className="text-xs text-[var(--glass-text-dim)]">
            {task.account.followersCount.toLocaleString()} followers
          </span>
        )}
        <span className="ml-auto">
          <StatusPill status={task.status} />
        </span>
      </div>

      {/* Notes — editable while claimed, read-only once done. */}
      {(task.status === "CLAIMED" || (isDone && task.notes)) && (
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          readOnly={isDone}
          rows={2}
          placeholder="Notes (optional) — what you did, anything odd…"
          maxLength={2000}
          className="mt-2 w-full resize-none rounded-md border border-[var(--glass-border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-themed placeholder:text-[var(--glass-text-dim)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] disabled:opacity-60 read-only:opacity-70"
        />
      )}

      <div className="mt-2 flex items-center gap-2">
        {task.status === "PENDING" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(`/api/va/warmup/${task.id}/claim`)}
            className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
          >
            <Hand className="h-3.5 w-3.5" />
            Claim
          </button>
        )}
        {task.status === "CLAIMED" && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(`/api/va/warmup/${task.id}/complete`, {
                notes: notes.trim() || undefined,
              })
            }
            className="flex items-center gap-1.5 rounded-lg bg-[var(--success-fill)] px-3 py-1.5 text-xs font-medium text-[var(--success-fill-label)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            Mark done
          </button>
        )}
        {rowError && (
          <span className="text-[11px] text-[var(--color-danger)]">
            {rowError}
          </span>
        )}
      </div>
    </li>
  );
}

"use client";

/**
 * Shared VA warmup-task row — the CLAIM → run → MARK DONE control for one
 * IG/TikTok account's daily human warmup task.
 *
 * Rendered by BOTH the day's cross-creator queue (app/va/warmup/page.tsx) and
 * the per-creator view (app/va/[creatorId]/warmup/page.tsx), so the claim/complete
 * mechanics + status vocabulary live in ONE place and never drift.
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
 *
 * V2.1: status is typographic — a 7px square dot + micro mono caps in the status
 * colour, never a filled pill. Klein stays reserved for the one action (Claim);
 * "Mark done" is the secondary outline, which also fixes the old white-on-mint
 * pairing (white on dark-theme `--color-success` measured ~2:1).
 */
import { useCallback, useState } from "react";
import { Check, Hand } from "lucide-react";
import { InstagramIcon, TikTokIcon } from "@/components/ui/PlatformIcon";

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

/** Status tone. Klein is NOT a status colour — in-progress is full-strength ink. */
const STATUS_TONE: Record<WarmupStatus, string> = {
  PENDING: "text-themed-muted",
  CLAIMED: "text-themed",
  DONE: "text-[var(--color-warning)]",
  QA_PASSED: "text-[var(--color-success)]",
  QA_FAILED: "text-[var(--color-danger)]",
};

/**
 * 7px square dot + micro mono caps label. Named `StatusPill` for its 2 call
 * sites' sake; it has not been a pill since V2.1 — the spec bans filled pills.
 */
export function StatusPill({ status }: { status: WarmupStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-[7px] whitespace-nowrap font-mono text-micro uppercase ${STATUS_TONE[status]}`}
    >
      <i className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}

/**
 * The row controls, shared with RunsheetTaskRow so the two can't drift. Both
 * ride the canonical `.glass-button*` rules from globals.css (V2.1 flat fill /
 * outline, radius 0, 1px press) rather than re-deriving a button here — this is
 * a compact 32px variant of them, which is why it isn't `ui/Button` (whose
 * smallest size is 36px and whose danger variant is still on red-500).
 */
export const CLAIM_BUTTON_CLASS =
  "glass-button-primary inline-flex h-8 items-center gap-1.5 px-3 text-body-sm font-medium";

/** Secondary outline — not a second filled primary. One Klein action per row. */
export const DONE_BUTTON_CLASS =
  "glass-button inline-flex h-8 items-center gap-1.5 px-3 text-body-sm font-medium text-themed disabled:opacity-50";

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
    <li className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
      <div className="flex items-center gap-2">
        <PlatformGlyph platform={task.account.platform} />
        <span className="truncate font-mono text-mono-data text-themed">
          @{task.account.username}
        </span>
        {typeof task.account.followersCount === "number" && (
          <span className="font-mono text-micro tabular-nums text-themed-muted">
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
          className="glass-input mt-2 w-full resize-none px-2.5 py-1.5 text-body-sm read-only:opacity-70"
        />
      )}

      <div className="mt-2 flex items-center gap-2">
        {task.status === "PENDING" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(`/api/va/warmup/${task.id}/claim`)}
            className={CLAIM_BUTTON_CLASS}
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
            className={DONE_BUTTON_CLASS}
          >
            <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
            Mark done
          </button>
        )}
        {rowError && (
          <span className="text-body-sm text-[var(--color-danger)]">
            {rowError}
          </span>
        )}
      </div>
    </li>
  );
}

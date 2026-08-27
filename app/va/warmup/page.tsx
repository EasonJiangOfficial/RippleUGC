"use client";

/**
 * VA warmup workspace — the day's HUMAN-in-the-loop warmup queue.
 *
 * Data comes from GET /api/va/warmup (assignment-scoped server-side: a VA only
 * ever sees tasks for creators assigned to them, for TODAY). Each task is one
 * IG/TikTok account to warm up by hand. The VA claims a task, does the warmup,
 * then marks it done with optional notes.
 *
 * MONEY-FREE by construction: the endpoint returns only account + task fields,
 * so nothing money-related can render here.
 *
 * QA (DONE → QA_PASSED / QA_FAILED) is a leader/owner action; here it is shown
 * READ-ONLY. The leader-facing QA review UI is a follow-up.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Flame, Hand } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  InstagramIcon,
  TikTokIcon,
} from "@/components/ui/PlatformIcon";
import { formatHandle } from "@/lib/platform-display";

// ─── API response shape (mirrors app/api/va/warmup/route.ts) ─────────────────

type WarmupStatus = "PENDING" | "CLAIMED" | "DONE" | "QA_PASSED" | "QA_FAILED";

interface WarmupTaskDto {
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

function PlatformGlyph({ platform }: { platform: WarmupTaskDto["account"]["platform"] }) {
  const cls = "h-4 w-4";
  return platform === "INSTAGRAM" ? (
    <InstagramIcon className={`${cls} text-[var(--color-instagram)]`} />
  ) : (
    <TikTokIcon className={`${cls} text-themed`} />
  );
}

const STATUS_LABEL: Record<WarmupStatus, string> = {
  PENDING: "To do",
  CLAIMED: "In progress",
  DONE: "Done — awaiting QA",
  QA_PASSED: "QA passed",
  QA_FAILED: "QA failed",
};

function StatusPill({ status }: { status: WarmupStatus }) {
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

function creatorLabel(c: WarmupTaskDto["creator"]): string {
  return c.name ?? c.email;
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function VaWarmupPage() {
  const [tasks, setTasks] = useState<WarmupTaskDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/va/warmup");
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = await res.json();
      setTasks(data.tasks ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (tasks === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" label="Loading" size={28} />
      </div>
    );
  }

  // Group tasks by creator, preserving server order.
  const groups: { creator: WarmupTaskDto["creator"]; tasks: WarmupTaskDto[] }[] = [];
  const byCreator = new Map<string, number>();
  for (const t of tasks) {
    let idx = byCreator.get(t.creator.id);
    if (idx === undefined) {
      idx = groups.length;
      byCreator.set(t.creator.id, idx);
      groups.push({ creator: t.creator, tasks: [] });
    }
    groups[idx].tasks.push(t);
  }

  const remaining = tasks.filter((t) => t.status === "PENDING" || t.status === "CLAIMED").length;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/va"
          className="mb-2 inline-flex items-center gap-1 text-xs text-[var(--glass-text-muted)] transition-colors hover:text-themed"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to creators
        </Link>
        <h1 className="flex items-center gap-2 text-heading-3 text-themed">
          <Flame className="h-6 w-6 text-themed-dim" />
          Today&apos;s warmup queue
        </h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Warm up each assigned account, then mark it done. {remaining} task
          {remaining === 1 ? "" : "s"} left today.
        </p>
      </div>

      {groups.length === 0 ? (
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Flame className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              Nothing to warm up today
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Once your assigned creators have connected Instagram or TikTok
              accounts, the day&apos;s warmup tasks show up here.
            </p>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <GlassCard key={g.creator.id} className="space-y-3">
              <h2 className="text-caption text-themed">
                {creatorLabel(g.creator)}
              </h2>
              <ul className="space-y-2">
                {g.tasks.map((t) => (
                  <TaskRow key={t.id} task={t} onChanged={load} />
                ))}
              </ul>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}

function TaskRow({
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
        <span className="truncate text-sm text-themed">{formatHandle(task.account.username)}</span>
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
          <span className="text-[11px] text-[var(--color-danger)]">{rowError}</span>
        )}
      </div>
    </li>
  );
}

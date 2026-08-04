"use client";

/**
 * VA warmup workspace — the day's HUMAN-in-the-loop warmup queue.
 *
 * Data comes from GET /api/va/warmup (assignment-scoped server-side: a VA only
 * ever sees tasks for creators assigned to them, for TODAY). Each task is one
 * IG/TikTok account to warm up by hand. The VA claims a task, does the warmup,
 * then marks it done with optional notes.
 *
 * The row itself is components/va/WarmupTaskRow — the SAME control the
 * per-creator view (/va/[creatorId]/warmup) renders. This page used to carry a
 * verbatim second copy of it (DTO, PlatformGlyph, STATUS_LABEL, StatusPill and
 * TaskRow, ~130 lines) even though the shared component's own docblock said it
 * had been extracted from here; that fork is now gone.
 *
 * MONEY-FREE by construction: the endpoint returns only account + task fields,
 * so nothing money-related can render here.
 *
 * QA (DONE → QA_PASSED / QA_FAILED) is a leader/owner action; here it is shown
 * READ-ONLY. The leader-facing QA review UI is a follow-up.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Flame } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { WarmupTaskRow, type WarmupTaskDto } from "@/components/va/WarmupTaskRow";

function creatorLabel(c: WarmupTaskDto["creator"]): string {
  return c.name ?? c.email;
}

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
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (tasks === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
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
          className="mb-2 inline-flex items-center gap-1 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to creators
        </Link>
        <PageHeader
          icon={Flame}
          title="Today's warmup queue"
          description={`Warm up each assigned account, then mark it done. ${remaining} task${
            remaining === 1 ? "" : "s"
          } left today.`}
        />
      </div>

      {groups.length === 0 ? (
        <EmptyState
          icon={Flame}
          title="Nothing to warm up today"
          description="Once your assigned creators have connected Instagram or TikTok accounts, the day's warmup tasks show up here."
        />
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.creator.id} className="surface-card space-y-3 p-5">
              <h2 className="text-heading-3 text-themed">
                {creatorLabel(g.creator)}
              </h2>
              <ul className="space-y-2">
                {g.tasks.map((t) => (
                  <WarmupTaskRow key={t.id} task={t} onChanged={load} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

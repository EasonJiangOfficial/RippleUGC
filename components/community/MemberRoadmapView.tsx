"use client";

/**
 * Member-facing roadmap: the shared checklist with due dates derived from the
 * member's join date, grouped by week. TODO steps toggle via the check route;
 * LESSON steps complete automatically when watched (shown read-only with a
 * pointer to the Course tab). Backed by /api/community/member/roadmap +
 * /api/community/roadmap/steps/[id]/check.
 */
import { useEffect, useState } from "react";
import { Loader2, Circle, CheckCircle2 } from "lucide-react";
import { startOffsetOf } from "@/lib/community/roadmap-dates";
import { RoadmapJourneyTrack } from "./RoadmapJourneyTrack";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Step {
  id: string;
  kind: "LESSON" | "TODO";
  title: string;
  description: string | null;
  week: number;
  weekTitle: string | null;
  startDayOffset: number | null;
  dueDayOffset: number;
  startDate: string | null; // set only for a multi-day window
  dueDate: string;
  completedAt: string | null;
  status: Status;
}

const STATUS_COLOR: Record<Status, string> = {
  done: "text-emerald-500",
  overdue: "text-red-500",
  due: "text-amber-500",
  upcoming: "text-themed-dim",
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function MemberRoadmapView({ communityId }: { communityId: string }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [title, setTitle] = useState("Roadmap");
  const [loading, setLoading] = useState(true);

  async function reload() {
    const res = await fetch(`/api/community/member/roadmap?communityId=${communityId}`);
    if (res.ok) {
      const { roadmap } = await res.json();
      setSteps(roadmap?.steps ?? null);
      if (roadmap?.title) setTitle(roadmap.title);
    }
    setLoading(false);
  }
  useEffect(() => {
    void reload();
  }, [communityId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(step: Step) {
    if (step.kind === "LESSON") return; // auto-completed via watching
    await fetch(`/api/community/roadmap/steps/${step.id}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !step.completedAt }),
    });
    void reload();
  }

  if (loading) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }
  if (!steps || steps.length === 0) {
    return <p className="text-sm text-themed-muted">No roadmap published yet.</p>;
  }

  const doneCount = steps.filter((s) => s.completedAt).length;
  // Weeks are the primary organizer (explicit `week`); order by week, then the
  // within-week deadline, then the within-week start. Mirrors the leader builder.
  const ordered = [...steps].sort(
    (a, b) =>
      a.week - b.week ||
      a.dueDayOffset - b.dueDayOffset ||
      startOffsetOf(a) - startOffsetOf(b),
  );
  const byWeek = new Map<number, Step[]>();
  const weekTitle = new Map<number, string | null>();
  for (const s of ordered) {
    (byWeek.get(s.week) ?? byWeek.set(s.week, []).get(s.week)!).push(s);
    if (!weekTitle.has(s.week)) weekTitle.set(s.week, s.weekTitle);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xl font-semibold text-themed">{title}</h2>
          <span className="text-sm font-semibold tabular-nums text-themed">
            {Math.round((doneCount / steps.length) * 100)}%
          </span>
        </div>
        <p className="mt-1 text-sm text-themed-muted">
          {doneCount}/{steps.length} complete
        </p>
        <div className="mt-3">
          <RoadmapJourneyTrack
            trail={ordered.map((s) => ({
              status: s.status,
              completed: !!s.completedAt,
            }))}
          />
        </div>
      </div>

      <div className="space-y-6">
        {[...byWeek.entries()].map(([week, ws]) => (
          <section key={week}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-themed-dim">
              Week {week}
              {weekTitle.get(week) && (
                <span className="text-themed-muted"> · {weekTitle.get(week)}</span>
              )}
            </h3>
            <ul className="space-y-2">
              {ws.map((s) => (
                <li key={s.id} className="flex items-start gap-3 rounded-xl surface-card px-4 py-3">
                  <button
                    onClick={() => void toggle(s)}
                    disabled={s.kind === "LESSON"}
                    className={`mt-0.5 shrink-0 ${s.kind === "LESSON" ? "cursor-default" : ""}`}
                    aria-label={s.completedAt ? "Mark incomplete" : "Mark complete"}
                  >
                    {s.completedAt ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                    ) : (
                      <Circle className={`h-5 w-5 ${STATUS_COLOR[s.status]}`} />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm ${s.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>
                      {s.title}
                    </p>
                    {s.description && (
                      <p className="mt-0.5 text-xs text-themed-muted">{s.description}</p>
                    )}
                    <p className="mt-1 text-xs text-themed-dim">
                      {s.kind === "LESSON" ? "🎬 Watch in the Course tab · " : ""}
                      {s.startDate
                        ? `${fmtDate(s.startDate)} – ${fmtDate(s.dueDate)}`
                        : `Due ${fmtDate(s.dueDate)}`}
                      {s.status === "overdue" && !s.completedAt && (
                        <span className="ml-1 font-medium text-red-500">· overdue</span>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

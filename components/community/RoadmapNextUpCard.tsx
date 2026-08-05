"use client";

/**
 * Creator-dashboard "next-up" roadmap card. For each community the creator
 * belongs to that has a published roadmap, shows the journey track + the next
 * 1–3 steps + a deep link into the full roadmap. Self-hides when the creator is
 * in no community with a published roadmap. Backed by
 * /api/community/member/roadmap-summaries.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Map as MapIcon,
  ArrowRight,
  CheckCircle2,
  Circle,
  AlertCircle,
  X,
} from "lucide-react";
import { RoadmapJourneyTrack, type TrailNode } from "./RoadmapJourneyTrack";
import { roadmapCardDismissKey } from "@/lib/community/roadmap-card-dismiss";

type Status = "done" | "overdue" | "due" | "upcoming";
interface NextStep {
  id: string;
  title: string;
  kind: "LESSON" | "TODO" | "MODULE";
  status: Status;
  startDate: string | null;
  dueDate: string;
}
interface Summary {
  communityId: string;
  communityName: string;
  title: string;
  total: number;
  done: number;
  pct: number;
  trail: TrailNode[];
  nextSteps: NextStep[];
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function RoadmapNextUpCard() {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/community/member/roadmap-summaries")
      .then((r) => (r.ok ? r.json() : { summaries: [] }))
      .then((d) => {
        if (active) setSummaries(d.summaries ?? []);
      })
      .catch(() => {
        if (active) setSummaries([]);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!summaries || summaries.length === 0) return null; // loading or none → hide

  return (
    <div className="space-y-4">
      {summaries.map((s) => (
        <CommunityCard key={s.communityId} summary={s} />
      ))}
    </div>
  );
}

function CommunityCard({ summary: s }: { summary: Summary }) {
  // Exact completion — NOT the rounded pct (Math.round(99.5) === 100 would
  // falsely hide the last remaining step).
  const complete = s.done >= s.total;
  // localStorage-backed dismissal — null until the client-side check runs
  // (SSR-safe: never touch localStorage during render).
  const dismissKey = roadmapCardDismissKey(s.communityId);
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(dismissKey) !== null);
    } catch {
      setDismissed(false); // localStorage unavailable → just show the card
    }
  }, [dismissKey]);

  if (dismissed !== false) return null; // dismissed, or check not run yet

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(dismissKey, "1");
    } catch {
      // localStorage unavailable — dismissal won't persist across reloads
    }
  };

  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <MapIcon className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <h3 className="truncate text-sm font-semibold text-themed">
            {s.title}
            <span className="font-normal text-themed-dim"> · {s.communityName}</span>
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-sm font-bold tabular-nums text-themed">
            {s.pct}%
          </span>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss roadmap card"
            className="rounded p-0.5 text-themed-dim transition hover:text-themed"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <RoadmapJourneyTrack trail={s.trail} />

      {complete ? (
        <p className="mt-4 text-sm font-medium text-[var(--color-success)]">
          🎉 Roadmap complete — nice work!
        </p>
      ) : (
        <ul className="mt-4 space-y-1.5">
          {s.nextSteps.map((step) => (
            <li key={step.id} className="flex items-center gap-2 text-sm">
              <StepGlyph status={step.status} />
              <span className="truncate text-themed">{step.title}</span>
              <span className="ml-auto shrink-0 text-xs text-themed-dim">
                {step.status === "overdue" ? (
                  <span className="font-medium text-[var(--color-danger)]">overdue</span>
                ) : (
                  `due ${fmtDate(step.dueDate)}`
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      <Link
        href={`/community-view/${s.communityId}?tab=roadmap`}
        className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] transition hover:opacity-80"
      >
        View full roadmap <ArrowRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

function StepGlyph({ status }: { status: Status }) {
  if (status === "overdue")
    return <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-danger)]" />;
  if (status === "done")
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-success)]" />;
  return (
    <Circle
      className={`h-4 w-4 shrink-0 ${status === "due" ? "text-[var(--color-warning)]" : "text-themed-dim"}`}
    />
  );
}

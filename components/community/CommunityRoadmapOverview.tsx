"use client";

/**
 * Leader-dashboard roadmap overview: overall completion across all members + a
 * "who's behind" list (each links to that member's detail page). Hides itself
 * when there's no PUBLISHED roadmap. Backed by /api/community/roadmap/overview.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Map as MapIcon, AlertCircle } from "lucide-react";
import { Card } from "@/components/shadcn/card";

interface BehindMember {
  memberId: string;
  name: string | null;
  overdue: number;
  pct: number;
}
interface Overview {
  title: string;
  memberCount: number;
  stepCount: number;
  overallPct: number;
  onTrack: number;
  behindCount: number;
  behind: BehindMember[];
}

export function CommunityRoadmapOverview() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/community/roadmap/overview")
      .then((r) => (r.ok ? r.json() : { overview: null }))
      .then((d) => {
        if (active) setOverview(d.overview);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!loaded || !overview) return null; // no published roadmap → render nothing

  return (
    <Card className="p-5" data-dashboard-card="roadmapOverview">
      <div className="mb-4 flex items-center justify-between gap-3 border-b border-themed pb-4">
        <div className="flex items-center gap-3">
          <MapIcon className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-base font-semibold text-themed">Roadmap</h2>
        </div>
        <span className="text-xs text-themed-muted">
          {overview.onTrack} on track
          {overview.behindCount > 0 && (
            <span className="ml-2 font-medium text-red-500">
              {overview.behindCount} behind
            </span>
          )}
        </span>
      </div>

      <div className="mb-5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs text-themed-dim">
            {overview.title} · {overview.memberCount} member
            {overview.memberCount !== 1 ? "s" : ""} · {overview.stepCount} step
            {overview.stepCount !== 1 ? "s" : ""}
          </span>
          <span className="text-sm font-semibold tabular-nums text-themed">
            {overview.overallPct}%
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full surface-secondary">
          <div
            className="h-full rounded-full bg-[var(--color-primary)]"
            style={{ width: `${overview.overallPct}%` }}
          />
        </div>
      </div>

      {overview.behind.length > 0 ? (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-themed-dim">
            Behind
          </p>
          <ul className="space-y-2">
            {overview.behind.map((m) => (
              <li key={m.memberId}>
                <Link
                  href={`/community/creators/${m.memberId}`}
                  className="flex items-center gap-3 rounded-lg surface-secondary px-3 py-2.5 transition hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
                  <span className="min-w-0 flex-1 truncate text-sm text-themed">
                    {m.name ?? "Member"}
                  </span>
                  <span className="text-xs tabular-nums text-themed-muted">
                    {m.pct}%
                  </span>
                  <span className="text-xs font-medium text-red-500">
                    {m.overdue} overdue
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-themed-muted">Everyone&apos;s on track. 🎉</p>
      )}
    </Card>
  );
}

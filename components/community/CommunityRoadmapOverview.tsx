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

/** Labels and statuses: the Inter eyebrow (DESIGN.md § Type). Figures are tabular, never mono. */
const MICRO = "text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";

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
      <div className="mb-4 flex items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
        <div className="flex items-center gap-3">
          <MapIcon className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-heading-3 text-themed">Roadmap</h2>
        </div>
        <span className={MICRO}>
          {overview.onTrack} on track
          {overview.behindCount > 0 && (
            <span className="ml-2 text-[var(--color-danger)]">
              {overview.behindCount} behind
            </span>
          )}
        </span>
      </div>

      <div className="mb-6">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className={MICRO}>
            {overview.title} · {overview.memberCount} member
            {overview.memberCount !== 1 ? "s" : ""} · {overview.stepCount} step
            {overview.stepCount !== 1 ? "s" : ""}
          </span>
          <span className="text-mono-data tabular-nums text-themed">
            {overview.overallPct}%
          </span>
        </div>
        {/* Radius 0, no pill: a plotted bar, not a lozenge. */}
        <div className="h-1.5 bg-[var(--surface-secondary)]">
          <div
            className="h-full bg-[var(--color-primary)]"
            style={{ width: `${overview.overallPct}%` }}
          />
        </div>
      </div>

      {overview.behind.length > 0 ? (
        <div>
          <p className={`mb-2 ${MICRO}`}>Behind</p>
          {/* One framed list with hairline rules — no zebra, figures tabular,
              hover is the spec's low-percentage row tint. */}
          <ul className="border border-[var(--hairline)] divide-y divide-[var(--hairline)]">
            {overview.behind.map((m) => (
              <li key={m.memberId}>
                <Link
                  href={`/community/creators/${m.memberId}`}
                  className="flex items-center gap-3 rounded-lg surface-secondary px-3 py-2.5 transition hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-danger)]" />
                  <span className="min-w-0 flex-1 truncate text-body-sm text-themed">
                    {m.name ?? "Member"}
                  </span>
                  <span className="text-mono-data tabular-nums text-themed-muted">
                    {m.pct}%
                  </span>
                  <span className="shrink-0 nums text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-danger)]">
                    {m.overdue} overdue
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-body-sm text-themed-muted">Everyone&apos;s on track.</p>
      )}
    </Card>
  );
}

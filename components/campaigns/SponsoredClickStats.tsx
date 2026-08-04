"use client";

import { useEffect, useState } from "react";
import { MousePointerClick } from "lucide-react";

interface Props {
  campaignId: string;
}

/** Creator-facing click-through stats for brand-sponsored campaigns (#128). */
export function SponsoredClickStats({ campaignId }: Props) {
  const [stats, setStats] = useState<{
    eligible: boolean;
    totalClicks: number;
    yourClicks: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/campaigns/${campaignId}/click`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setStats(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  if (!stats?.eligible) return null;

  return (
    <div className="surface-card flex items-center gap-3 p-4">
      <MousePointerClick className="h-5 w-5 shrink-0 text-themed-muted" />
      <div>
        <p className="font-mono text-micro uppercase text-themed-muted">
          Sponsored click-through
        </p>
        <p className="mt-1 text-body-sm text-themed">
          You opened this campaign{" "}
          <span className="font-mono tabular-nums">{stats.yourClicks}</span> time
          {stats.yourClicks === 1 ? "" : "s"} ·{" "}
          <span className="font-mono tabular-nums">{stats.totalClicks}</span> total
          opens across creators
        </p>
      </div>
    </div>
  );
}

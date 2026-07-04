"use client";

import { useEffect, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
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
    <GlassCard className="p-4 flex items-center gap-3">
      <MousePointerClick className="w-5 h-5 text-indigo-500 shrink-0" />
      <div>
        <p className="text-sm font-medium text-themed">Sponsored click-through</p>
        <p className="text-xs text-themed-muted">
          You opened this campaign {stats.yourClicks} time
          {stats.yourClicks === 1 ? "" : "s"} · {stats.totalClicks} total opens
          across creators
        </p>
      </div>
    </GlassCard>
  );
}

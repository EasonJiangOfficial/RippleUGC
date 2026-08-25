"use client";

/**
 * Views-by-platform + Videos-by-platform donuts in ONE ChartCard.
 * Tabs only switch presentation. Callers pass the same slices they already
 * fetch. When only one metric is visible (org hide toggles / portfolio
 * flags), the tabs drop and the remaining donut renders alone.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Clapperboard, PieChart as PieIcon } from "lucide-react";
import {
  ChartCard,
  Donut,
  fmtCompact,
  type DonutSlice,
} from "@/app/community/dashboard/charts/chart-kit";
import { ChartCardTabs } from "@/components/dashboard/ChartCardTabs";

export type PlatformMixTab = "views" | "videos";

const MIX_TABS = [
  { value: "views" as const, label: "Views" },
  { value: "videos" as const, label: "Videos" },
];

export function PlatformMixDonutCard({
  viewSlices,
  videoSlices,
  totalViews,
  totalVideos,
  viewEmpty,
  videoEmpty,
  showViews = true,
  showVideos = true,
  height = 280,
  delay,
  className,
  cardKey,
}: {
  viewSlices: readonly DonutSlice[];
  videoSlices: readonly DonutSlice[];
  totalViews: number;
  totalVideos: number;
  viewEmpty: ReactNode;
  videoEmpty: ReactNode;
  showViews?: boolean;
  showVideos?: boolean;
  height?: number | "auto";
  delay?: number;
  className?: string;
  cardKey?: string;
}) {
  const both = showViews && showVideos;
  const [tab, setTab] = useState<PlatformMixTab>(showViews ? "views" : "videos");

  useEffect(() => {
    if (tab === "views" && !showViews && showVideos) setTab("videos");
    if (tab === "videos" && !showVideos && showViews) setTab("views");
  }, [tab, showViews, showVideos]);

  if (!showViews && !showVideos) return null;

  const active: PlatformMixTab = both ? tab : showViews ? "views" : "videos";
  const isViews = active === "views";

  return (
    <ChartCard
      title={isViews ? "Views by platform" : "Videos by platform"}
      subtitle={
        isViews ? "Share of total views" : "Posts published per platform"
      }
      icon={isViews ? PieIcon : Clapperboard}
      accent={isViews ? "var(--chart-views)" : "var(--chart-videos)"}
      height={height}
      delay={delay}
      className={className}
      cardKey={cardKey}
      action={
        both ? (
          <ChartCardTabs
            options={MIX_TABS}
            value={tab}
            onChange={setTab}
            ariaLabel="Platform mix"
          />
        ) : undefined
      }
    >
      {isViews ? (
        viewSlices.length === 0 ? (
          viewEmpty
        ) : (
          <Donut
            slices={[...viewSlices]}
            centerValue={fmtCompact(totalViews)}
            centerLabel="total views"
          />
        )
      ) : videoSlices.length === 0 ? (
        videoEmpty
      ) : (
        <Donut
          slices={[...videoSlices]}
          centerValue={fmtCompact(totalVideos)}
          centerLabel="total videos"
          valueFormatter={(n) => String(Math.round(n))}
        />
      )}
    </ChartCard>
  );
}

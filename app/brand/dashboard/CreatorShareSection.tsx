"use client";

/**
 * Creator-share donut band for the brand analytics dashboard — the owner's
 * reference design: "Top 10 Creators + Others" donuts that split each metric
 * BY CREATOR (the Content band's donuts split by platform).
 *
 * Cards, in order:
 *   1. Videos in the selected period — de-duped video counts by creator.
 *   2–5. <Platform> views in period — RAW per-platform views by creator, one
 *        card per platform the brand has posts on (Instagram, TikTok,
 *        YouTube AND Facebook); a platform with ZERO posts renders no card.
 *   6. Total views in period     — de-duped all-platform views by creator.
 *   7. Engagement in period      — likes + comments by creator.
 *
 * Self-contained: fetches its `endpoint` itself (period-scoped, org-scoped
 * server-side — `/api/brand/creator-shares` by default; the community
 * dashboard passes `/api/community/creator-shares`, same payload shape) so
 * the hot dashboard payload stays untouched. One shared creatorId → color map
 * keeps every creator the same hue across all cards. The whole band hides
 * when the org has no posts at all (no grid of empty donuts).
 *
 * Client-safe: chart-kit + dashboard-types + the pure model module only —
 * never the `@/lib/community` server barrel.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType } from "react";
import { Clapperboard, Eye, Heart, RefreshCw } from "lucide-react";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { SectionHeading } from "@/app/community/dashboard/charts/TrendsSection";
import {
  CREATOR_SHARE_PLATFORMS,
  type CreatorSharePlatform,
  type CreatorSharesData,
} from "@/lib/community/dashboard-types";
import type { OverviewPeriod } from "@/lib/brand/overview-period";
import {
  overviewPeriodLabel,
  withOverviewPeriod,
} from "@/lib/brand/overview-period";
import { buildCreatorColorMap, type ShareEntry } from "./creator-share-model";
import { CreatorShareCard } from "./CreatorShareCard";
import { SECONDARY_BUTTON } from "./card-chrome";

/** Per-platform card chrome (label + icon + accent tint). */
const PLATFORM_CARDS: Record<
  CreatorSharePlatform,
  {
    label: string;
    icon: ComponentType<{ className?: string }>;
    accent: string;
  }
> = {
  INSTAGRAM: {
    label: "Instagram views all time",
    icon: InstagramIcon,
    accent: "var(--chart-instagram)",
  },
  TIKTOK: {
    label: "TikTok views all time",
    icon: TikTokIcon,
    accent: "var(--chart-tiktok)",
  },
  YOUTUBE: {
    label: "YouTube views all time",
    icon: YouTubeIcon,
    accent: "var(--chart-youtube)",
  },
  FACEBOOK: {
    label: "Facebook views all time",
    icon: FacebookIcon,
    accent: "var(--chart-facebook)",
  },
};

interface CreatorShareSectionProps {
  /**
   * Creator-shares API endpoint. Defaults to the brand route; the community
   * dashboard passes `/api/community/creator-shares` (same payload shape).
   */
  endpoint?: string;
  /** Overview selector period that scopes this band. */
  period?: OverviewPeriod;
  /** Org-hidden creator-share cards. Off omits that card; siblings reflow. */
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

const SHARE_PLATFORM_KEYS = {
  INSTAGRAM: "shareIgViews",
  TIKTOK: "shareTtViews",
  YOUTUBE: "shareYtViews",
  FACEBOOK: "shareFbViews",
} as const;

export default function CreatorShareSection({
  endpoint = "/api/brand/creator-shares",
  period,
  hiddenCards,
}: CreatorShareSectionProps = {}) {
  const [data, setData] = useState<CreatorSharesData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const requestIdRef = useRef(0);
  const fetchUrl = useMemo(
    () => withOverviewPeriod(endpoint, period),
    [endpoint, period],
  );

  const fetchShares = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetch(fetchUrl);
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: CreatorSharesData = await res.json();
      if (reqId !== requestIdRef.current) return;
      setData(json);
      setError("");
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : "Failed to load creator shares",
      );
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [fetchUrl]);

  useEffect(() => {
    void fetchShares();
  }, [fetchShares]);

  // ONE color map for the whole band — same creator, same hue on every card.
  const colorById = useMemo(
    () => buildCreatorColorMap(data?.creators ?? []),
    [data],
  );

  if (isLoading && !data) {
    // STATIC placeholders — the `skeleton-shimmer` sweep is an infinite
    // animation, and V2.1 allows none outside RippleLoader.
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="chart-card h-[320px]" />
        ))}
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="chart-card flex flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-body-sm text-themed-muted">
          Could not load creator shares: {error}
        </p>
        <button
          type="button"
          onClick={() => void fetchShares()}
          className={SECONDARY_BUTTON}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  // No posts at all → no rollups → hide the band entirely (no empty donuts).
  if (!data || data.creators.length === 0) return null;

  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  if (hidden.has("creatorShare")) return null;
  const showShareVideos = !hidden.has("shareVideos");
  const showShareTotal = !hidden.has("shareTotalViews");
  const showShareEngagement = !hidden.has("shareEngagement");

  const toEntries = (value: (c: CreatorSharesData["creators"][number]) => number): ShareEntry[] =>
    data.creators.map((c) => ({
      creatorId: c.creatorId,
      name: c.name,
      value: value(c),
    }));

  // Per-platform views cards — ONLY for platforms with ≥1 post (#zero-hide).
  const platformCards = CREATOR_SHARE_PLATFORMS.filter(
    (p) =>
      (data.postsByPlatform[p] ?? 0) > 0 &&
      !hidden.has(SHARE_PLATFORM_KEYS[p]),
  );
  const suffix = overviewPeriodLabel(period);
  if (
    !showShareVideos &&
    platformCards.length === 0 &&
    !showShareTotal &&
    !showShareEngagement
  ) {
    return null;
  }

  return (
    <section className="space-y-5">
      <SectionHeading
        eyebrow="Creator share"
        title="Who drives your numbers"
      />
      {/* items-stretch (the grid default): every card in a row grows to the
          tallest one, so varying legend lengths can't leave ragged heights.
          Cards still size to CONTENT (the tallest legend is never clipped). */}
      <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {showShareVideos && (
        <CreatorShareCard
          title={`Videos ${suffix}`}
          icon={Clapperboard}
          accent="var(--chart-videos)"
          entries={toEntries((c) => c.videos)}
          colorById={colorById}
          centerLabel="total videos"
          emptyMessage="No videos to split yet"
          emptyHint="This counts published posts per creator. Nobody on this brand has published yet."
          valueFormatter={(n) => String(Math.round(n))}
          delay={0.05}
          cardKey="shareVideos"
        />
        )}
        {platformCards.map((p, i) => (
          <CreatorShareCard
            key={p}
            title={`${PLATFORM_CARDS[p].label.replace(" all time", "")} ${suffix}`}
            icon={PLATFORM_CARDS[p].icon}
            accent={PLATFORM_CARDS[p].accent}
            entries={toEntries((c) => c.viewsByPlatform[p] ?? 0)}
            colorById={colorById}
            centerLabel="total views"
            emptyMessage="No views on this platform yet"
            emptyHint="Nothing published to this platform has views yet. Try another platform tab."
            delay={0.08 + i * 0.03}
            cardKey={SHARE_PLATFORM_KEYS[p]}
          />
        ))}
        {showShareTotal && (
        <CreatorShareCard
          title={`Total views ${suffix}`}
          icon={Eye}
          accent="var(--chart-views)"
          entries={toEntries((c) => c.totalViews)}
          colorById={colorById}
          centerLabel="total views"
          emptyMessage="No views to split yet"
          emptyHint="This splits total views per creator. It fills in once their posts have views."
          delay={0.2}
          cardKey="shareTotalViews"
        />
        )}
        {showShareEngagement && (
        <CreatorShareCard
          title={`Engagement ${suffix}`}
          icon={Heart}
          accent="var(--chart-6)"
          entries={toEntries((c) => c.engagement)}
          colorById={colorById}
          centerLabel="likes + comments"
          emptyMessage="No engagement to split yet"
          emptyHint="This splits likes and comments per creator. It fills in once their posts pick some up."
          delay={0.23}
          cardKey="shareEngagement"
        />
        )}
      </div>
    </section>
  );
}

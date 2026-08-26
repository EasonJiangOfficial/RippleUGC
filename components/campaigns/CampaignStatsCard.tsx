"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  Eye,
  Heart,
  MessageCircle,
  Share2,
  Bookmark,
  FileText,
  Instagram,
  Youtube,
  AlertOctagon,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { Skeleton } from "@/components/shadcn/skeleton";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatHandle } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface ConnectedAccountSummary {
  id: string;
  platform: Platform;
  username: string;
  profilePictureUrl: string | null;
  followersCount: number | null;
  mediaCount: number | null;
}

type RangeDays = 7 | 30 | 90;

interface TimeseriesPoint {
  date: string; // YYYY-MM-DD
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saved: number;
}

interface CampaignStatsResponse {
  postCount: number;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  timeseries: TimeseriesPoint[];
  rangeDays: RangeDays;
  connectedAccounts: ConnectedAccountSummary[];
}

// Each line in the engagement chart.
//
// RIPPLE x LINEAR redesign: this was five hardcoded hexes — blue, red,
// green, amber, purple — a rainbow that (a) never flipped with the theme
// and (b) spent the semantic red and green on "likes" and "comments",
// which are not failure and not success. Red in particular read as an
// error on a chart that was doing fine.
//
// The five series now take --chart-1..--chart-5, the measured categorical
// ramp (spec §2, gauntlet round-4 ruling): blue, teal, violet, amber,
// deep blue, interleaved so adjacent series stay far apart. Every step is
// verified >= 3:1 against all three surfaces in BOTH themes, and no pair
// is closer than 26.6 CIE76 dE, by __tests__/design/palette-contrast.test.ts.
// Blue leads, because --chart-1 IS the accent.
const METRIC_SERIES: ReadonlyArray<{
  key: keyof Omit<TimeseriesPoint, "date">;
  label: string;
  color: string;
}> = [
  { key: "views", label: "Views", color: "var(--chart-1)" },
  { key: "likes", label: "Likes", color: "var(--chart-2)" },
  { key: "comments", label: "Comments", color: "var(--chart-3)" },
  { key: "shares", label: "Shares", color: "var(--chart-4)" },
  { key: "saved", label: "Saved", color: "var(--chart-5)" },
];

const RANGE_TABS: readonly { id: "7" | "30" | "90"; label: string }[] = [
  { id: "7", label: "7d" },
  { id: "30", label: "30d" },
  { id: "90", label: "90d" },
];

/** V2.1 card: raised surface + hairline, radius 0, flat. */
const CARD = "surface-card";
const SUBPANEL = "surface-secondary border border-[var(--hairline)]";
const MICRO = "font-mono text-micro uppercase text-themed-muted";

interface CampaignStatsCardProps {
  campaignId: string;
  /** Boosted campaigns wait for admin/partner handles, not OAuth. */
  boosted?: boolean;
}

// Match the compact-number format used in dashboard + PlannerSlideout
// (e.g. 12.4K, 1.2M) so this card visually agrees with the rest of the app.
function fmtNumber(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

// (removed: MetricTile — a sixth hand-rolled stat tile. ui/StatCard is the
// one metric tile now; `bare` drops its frame for the tiles that sit inside
// this already-framed card.)

function PlatformGlyph({
  platform,
  className,
}: {
  platform: Platform;
  className?: string;
}) {
  if (platform === "INSTAGRAM") {
    return <Instagram className={`${className ?? ""} text-[var(--link)]`} />;
  }
  if (platform === "YOUTUBE") {
    return <Youtube className={`${className ?? ""} text-[var(--color-danger)]`} />;
  }
  return <TikTokIcon className={`${className ?? ""} fill-current text-themed`} />;
}

function platformLabel(platform: Platform): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  return "YouTube";
}

function AccountRow({ account }: { account: ConnectedAccountSummary }) {
  // Only show stats we actually have. PFM-connected accounts don't expose
  // follower/media counts, so they come back null — render nothing rather
  // than a misleading "0 followers · 0 posts". Real values (incl. a genuine
  // 0 from a direct connect) still show.
  const metaParts: string[] = [];
  if (account.followersCount !== null) {
    metaParts.push(`${fmtNumber(account.followersCount)} followers`);
  }
  if (account.mediaCount !== null) {
    metaParts.push(`${fmtNumber(account.mediaCount)} posts`);
  }

  return (
    <div className="flex items-center gap-3 surface-secondary border border-themed rounded-xl p-3">
      <div className="relative w-10 h-10 shrink-0 rounded-full overflow-hidden border border-themed bg-[var(--surface-hover)] flex items-center justify-center">
        {/* Was an unoptimized next/image `fill`, which is a plain <img> with
            extra ceremony — and a broken one painted its alt text outside the
            circle. Same shared fallback as every other avatar frame. */}
        <ImageWithFallback
          src={account.profilePictureUrl}
          alt={formatHandle(account.username)}
          className="h-full w-full object-cover"
          fallback={<UserIcon className="w-5 h-5 text-themed-dim" />}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm text-themed truncate">
          <span className="font-medium truncate">{formatHandle(account.username)}</span>
          <span className="text-themed-dim shrink-0">·</span>
          <PlatformGlyph platform={account.platform} className="w-3.5 h-3.5 shrink-0" />
          <span className="text-themed-muted truncate">
            {platformLabel(account.platform)}
          </span>
        </div>
        {metaParts.length > 0 && (
          <div className="font-mono text-mono-data tabular-nums text-themed-muted">
            {metaParts.join(" · ")}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Loading placeholder. Deliberately STATIC: shadcn's `Skeleton` is
 * `animate-pulse`, an infinite loop, which the design-language audit fails
 * outside RippleLoader — and motion is an event, never an ambience.
 */
function StatsSkeleton() {
  const block = "bg-[var(--surface-secondary)]";
  return (
    <div aria-busy="true">
      <div className={`mb-4 h-4 w-40 ${block}`} />
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className={`h-[68px] ${block}`} />
        ))}
      </div>
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className={`h-[68px] ${block}`} />
        ))}
      </div>
      <div className={`mb-5 h-[240px] ${block}`} />
      <div className={`mb-3 h-3 w-32 ${block}`} />
      <div className="space-y-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className={`h-[60px] ${block}`} />
        ))}
      </div>
    </div>
  );
}

export function CampaignStatsCard({ campaignId, boosted = false }: CampaignStatsCardProps) {
  const [data, setData] = useState<CampaignStatsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [range, setRange] = useState<RangeDays>(30);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    fetch(`/api/campaigns/${campaignId}/stats?range=${range}`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (CampaignStatsResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage(json?.error ?? "Couldn't load stats.");
          return;
        }
        setData(json);
      })
      .catch(() => {
        if (!cancelled) setErrorMessage("Couldn't load stats.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaignId, range]);

  return (
    <Card className="p-5">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3 }}
      >
        <h2 className="text-sm font-semibold text-themed mb-4">
          UGC Deal performance
        </h2>

        {isLoading ? (
          <StatsSkeleton />
        ) : errorMessage ? (
          <div className="flex items-center gap-2 py-4">
            <AlertOctagon className="h-4 w-4 text-[var(--color-danger)]" />
            <p className="text-body-sm text-themed-muted">{errorMessage}</p>
          </div>
        ) : data ? (
          <>
            <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard bare className={SUBPANEL} label="Posts" value={fmtNumber(data.postCount)} icon={FileText} />
              <StatCard bare className={SUBPANEL} label="Views" value={fmtNumber(data.viewCount)} icon={Eye} />
              <StatCard bare className={SUBPANEL} label="Likes" value={fmtNumber(data.likeCount)} icon={Heart} />
              <StatCard bare className={SUBPANEL} label="Comments" value={fmtNumber(data.commentCount)} icon={MessageCircle} />
            </div>

            <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard bare className={SUBPANEL} label="Shares" value={fmtNumber(data.shareCount)} icon={Share2} />
              <StatCard bare className={SUBPANEL} label="Saved" value={fmtNumber(data.savedCount)} icon={Bookmark} />
            </div>

            {/* Engagement-over-time chart. Renders even on sparse data
                because the API zero-fills missing days — the chart shows
                a continuous x-axis with flat lines instead of an empty
                placeholder. */}
            <div className="surface-secondary border border-themed rounded-xl p-3 mb-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-medium uppercase tracking-wider text-themed-dim">
                  Engagement over time
                </h3>
                <div className="inline-flex items-center gap-0.5 surface-secondary border border-themed rounded-lg p-0.5">
                  {RANGE_OPTIONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRange(r)}
                      className={`px-2 py-0.5 text-xs rounded-md transition-colors ${
                        range === r
                          ? "bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)]"
                          : "text-themed-dim hover:text-themed"
                      }`}
                    >
                      {r}d
                    </button>
                  ))}
                </div>
              </div>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart
                  data={data.timeseries}
                  margin={{ top: 4, right: 8, left: -20, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="var(--chart-grid)"
                  />
                  <XAxis
                    dataKey="date"
                    tick={{ fill: "var(--chart-axis)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(d: string) => {
                      // "2026-05-18" → "May 18"
                      const date = new Date(d);
                      return date.toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                      });
                    }}
                    minTickGap={20}
                  />
                  <YAxis
                    tick={{ fill: "var(--chart-axis)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v: number) => fmtNumber(v)}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--surface)",
                      border: "1px solid var(--glass-border)",
                      borderRadius: "var(--radius-control)",
                      color: "var(--glass-text)",
                      fontSize: 12,
                      boxShadow: "var(--shadow-overlay)",
                    }}
                    // Recharts' Formatter type is loose; cast around it
                    // rather than fight the generic.
                    formatter={
                      ((value: number, name: string) => [
                        fmtNumber(value),
                        name,
                      ]) as never
                    }
                  />
                  <Legend
                    wrapperStyle={{ fontSize: 11, paddingTop: 4 }}
                    iconType="circle"
                    iconSize={8}
                  />
                  {METRIC_SERIES.map((series) => (
                    <Line
                      key={series.key}
                      type="monotone"
                      dataKey={series.key}
                      name={series.label}
                      stroke={series.color}
                      strokeWidth={1.5}
                      dot={false}
                      activeDot={{ r: 3 }}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>

            <h3 className={`${MICRO} mb-2`}>Connected accounts</h3>
            {data.connectedAccounts.length === 0 ? (
              <p
                className="py-2 text-body-sm text-themed-muted"
                data-testid={boosted ? "boosted-accounts-empty" : undefined}
              >
                {boosted ? BOOSTED_EMPTY_ACCOUNTS_COPY : "No accounts connected yet."}
              </p>
            ) : (
              <div className="space-y-2">
                {data.connectedAccounts.map((account) => (
                  <AccountRow key={account.id} account={account} />
                ))}
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

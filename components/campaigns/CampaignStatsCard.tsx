"use client";

import { useEffect, useState } from "react";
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
import { StatCard } from "@/components/ui/StatCard";
import { BOOSTED_EMPTY_ACCOUNTS_COPY } from "@/lib/creator/partner-call";
import { Avatar } from "@/components/ui/Avatar";
import { Tabs } from "@/components/ui/Tabs";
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

// One line per metric. The five hues are the audited categorical --chart-N
// ramp (Klein-anchored, measured in both themes) — the old hand-picked
// blue/red/green/amber/purple set was a second, unaudited palette that read as
// a different product next to a restyled surface.
const METRIC_SERIES: ReadonlyArray<{
  key: keyof Omit<TimeseriesPoint, "date">;
  label: string;
  color: string;
}> = [
  { key: "views", label: "Views", color: "var(--chart-1)" },
  { key: "likes", label: "Likes", color: "var(--chart-2)" },
  { key: "comments", label: "Comments", color: "var(--chart-3)" },
  { key: "shares", label: "Shares", color: "var(--chart-5)" },
  { key: "saved", label: "Saved", color: "var(--chart-6)" },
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
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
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
  // Ink, not brand colour: the platform is named in the text right beside
  // this glyph, so a per-platform hue would be three competing accents in one
  // list. (It also fixes TikTok, which was invisible in the Day theme.)
  const cls = `${className ?? ""} text-themed-muted`;
  if (platform === "INSTAGRAM") return <Instagram className={cls} />;
  if (platform === "YOUTUBE") return <Youtube className={cls} />;
  return <TikTokIcon className={`${cls} fill-current`} />;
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
    <div className={`flex items-center gap-3 p-3 ${SUBPANEL}`}>
      {/* ui/Avatar: the square identity plate, image or initials. */}
      <Avatar src={account.profilePictureUrl} name={account.username} size={40} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 truncate text-body-sm text-themed">
          <span className="truncate font-mono">@{account.username}</span>
          <span className="shrink-0 text-themed-muted">·</span>
          <PlatformGlyph platform={account.platform} className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate text-themed-muted">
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
    <div className={`p-5 ${CARD}`}>
      <div>
        <h2 className="mb-4 text-heading-3 text-themed">Campaign performance</h2>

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
            <div className={`mb-5 p-3 ${SUBPANEL}`}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className={MICRO}>Engagement over time</h3>
                {/* ui/Tabs (segmented) — one control, one selected treatment. */}
                <Tabs
                  variant="segmented"
                  label="Engagement range"
                  value={String(range) as "7" | "30" | "90"}
                  onChange={(id) => setRange(Number(id) as RangeDays)}
                  items={RANGE_TABS}
                />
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
                      border: "1px solid var(--border-strong)",
                      borderRadius: 0,
                      color: "var(--glass-text)",
                      fontSize: 12,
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

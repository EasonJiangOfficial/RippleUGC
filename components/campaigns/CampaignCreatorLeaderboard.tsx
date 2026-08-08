"use client";

/**
 * CREATOR-FACING per-campaign leaderboard (client).
 *
 * Shows the creator how THEY rank against the OTHER creators in this SAME
 * brand-sponsored campaign — ranked by views, with the viewer's own row
 * highlighted ("You") and their rank surfaced. Tapping a row expands that
 * creator's videos (thumbnails + per-video views/engagement) for this campaign.
 *
 * Additive: rendered ALONGSIDE the existing campaign view, never replacing it.
 *
 * Renders nothing when the API reports `eligible: false` (own / non-brand /
 * single-creator campaigns) — so a solo or own campaign shows no board.
 *
 * NO money anywhere — the API never sends earnings for ANY creator and this view
 * renders none. Fetches the participant-guarded
 * `GET /api/campaigns/[id]/leaderboard`. It imports ONLY the pure-type module
 * (`@/lib/campaigns/creator-leaderboard/types`) — never the `@/lib/community`
 * server barrel — so it stays a clean client component.
 */
import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Trophy,
  Eye,
  Video,
  Users,
  Heart,
  Activity,
  ChevronDown,
} from "lucide-react";
import type {
  CampaignCreatorRow,
  CampaignCreatorVideo,
  CampaignLeaderboardResponse,
} from "@/lib/campaigns/creator-leaderboard/types";
import { Avatar } from "@/components/ui/Avatar";
import { loadedTerminalThumbPixel } from "@/lib/inspiration/thumbnail-proxy";

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString();
}

function fmtPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

// PROFILE PICTURE — restored 2026-08. #1265 read the owner's "remove the
// visuals for the user names" as the avatar and dropped it here as well as in
// components/leaderboard/*; the owner then corrected that verbatim ("why did
// you remove the profile picture, I only wanted the usernames removed"). The
// local <img>/initial-circle fork this file used to carry is NOT coming back:
// the plate is now the shared `components/ui/Avatar` (square, hairline border,
// mono monogram), same primitive as both shared leaderboard views. This board
// never rendered @handles, so nothing here needed removing.

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1)
    return (
      <span className="text-lg w-7 text-center" title="1st place">
        &#x1F947;
      </span>
    );
  if (rank === 2)
    return (
      <span className="text-lg w-7 text-center" title="2nd place">
        &#x1F948;
      </span>
    );
  if (rank === 3)
    return (
      <span className="text-lg w-7 text-center" title="3rd place">
        &#x1F949;
      </span>
    );
  return (
    <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}

function MetricChip({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Eye;
}) {
  return (
    <div className="surface-secondary rounded-lg px-3 py-2 flex items-center gap-2 min-w-0">
      <Icon className="w-3.5 h-3.5 text-themed-dim shrink-0" />
      <div className="min-w-0">
        <p className="text-[11px] text-themed-dim leading-tight">{label}</p>
        <p className="text-sm font-semibold text-themed tabular-nums leading-tight">
          {value}
        </p>
      </div>
    </div>
  );
}

function VideoCard({ video }: { video: CampaignCreatorVideo }) {
  // thumbnailUrl now points at the self-heal /api/thumbnail route. Total
  // recovery failure answers HTTP 404 (broken-image → onError) OR a 200 1×1
  // GIF placeholder (onLoad pixel check) — flip to the Video glyph in both.
  const [broken, setBroken] = useState(false);
  return (
    <div className="surface-secondary rounded-lg overflow-hidden flex flex-col">
      <div className="aspect-[9/16] bg-[var(--surface-secondary)] relative">
        {video.thumbnailUrl && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={video.thumbnailUrl}
            alt={video.caption ?? "Video"}
            onError={() => setBroken(true)}
            onLoad={(e) => {
              if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
            }}
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <Video className="w-6 h-6 text-themed-dim" />
          </div>
        )}
        <span className="absolute top-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {video.platform}
        </span>
      </div>
      <div className="p-2 flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1 text-themed font-semibold tabular-nums">
          <Eye className="w-3 h-3 text-themed-dim" />
          {fmtNum(video.views)}
        </span>
        <span className="flex items-center gap-1 text-themed-muted tabular-nums">
          <Heart className="w-3 h-3 text-themed-dim" />
          {fmtPct(video.engagementRate)}
        </span>
      </div>
    </div>
  );
}

function CreatorRow({
  row,
  expanded,
  onToggle,
}: {
  row: CampaignCreatorRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="rounded-xl">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${
          row.isViewer
            ? "bg-[var(--primary)]/5 ring-1 ring-[var(--primary)]/40"
            : "hover:bg-themed-hover"
        } ${expanded ? "rounded-t-xl" : "rounded-xl"}`}
      >
        <RankBadge rank={row.rank} />
        {/* Decorative by design (aria-hidden, alt="") — the name is right
            beside it, so a screen reader must not say it twice. */}
        <Avatar
          name={row.isViewer ? "You" : row.name}
          src={row.image}
          size={36}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold text-themed truncate">
              {row.isViewer ? "You" : row.name ?? "Creator"}
            </p>
            {row.isViewer && (
              <span className="rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                You
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-xs text-themed-dim mt-0.5">
            <span className="flex items-center gap-1">
              <Video className="w-3 h-3" />
              {row.videoCount} {row.videoCount === 1 ? "video" : "videos"}
            </span>
            {row.platforms.length > 0 && (
              <span className="truncate">{row.platforms.join(" · ")}</span>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end shrink-0">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-themed">
            <Eye className="w-3.5 h-3.5 text-themed-dim" />
            {fmtNum(row.totalViews)}
          </div>
          <span className="text-[11px] text-themed-dim tabular-nums">
            {fmtPct(row.engagementRate)} eng
          </span>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-themed-dim transition-transform shrink-0 ${
            expanded ? "rotate-180" : ""
          }`}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-1 space-y-4 border-t border-themed">
              <div className="grid grid-cols-3 gap-2 pt-3">
                <MetricChip
                  label="Avg views"
                  value={fmtNum(row.avgViews)}
                  icon={Eye}
                />
                <MetricChip
                  label="Engagement"
                  value={fmtPct(row.engagementRate)}
                  icon={Activity}
                />
                <MetricChip
                  label="Videos"
                  value={fmtNum(row.videoCount)}
                  icon={Video}
                />
              </div>

              {row.videos.length === 0 ? (
                <p className="text-xs text-themed-dim italic">
                  No videos on this campaign yet.
                </p>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {row.videos.slice(0, 12).map((video) => (
                    <VideoCard key={video.id} video={video} />
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Per-campaign creator leaderboard section. Renders NOTHING (returns null) until
 * the API confirms `eligible: true` — so it never appears on own / non-brand /
 * single-creator campaigns, and never flashes an empty card while loading.
 */
export function CampaignCreatorLeaderboard({
  campaignId,
}: {
  campaignId: string;
}) {
  const [data, setData] = useState<CampaignLeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false;
    setLoading(true);

    fetch(`/api/campaigns/${campaignId}/leaderboard`)
      .then((res) =>
        res.ok ? (res.json() as Promise<CampaignLeaderboardResponse>) : null,
      )
      .then((payload) => {
        if (cancelled) return;
        setData(payload);
        // Auto-expand the viewer's own row so they see their breakdown first.
        const me = payload?.leaderboard.find((r) => r.isViewer);
        setExpandedId(me?.creatorId ?? null);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  const leaderboard = useMemo(() => data?.leaderboard ?? [], [data]);

  // Hide entirely until eligible. No loading skeleton — this is an additive
  // section and a non-eligible campaign should show nothing at all.
  if (loading) return null;
  if (!data || !data.eligible || leaderboard.length === 0) return null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="chart-card overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full px-5 py-4 border-b border-themed flex items-center gap-3"
        aria-expanded={!collapsed}
      >
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
        >
          <Trophy className="w-[18px] h-[18px]" />
        </span>
        <div className="flex-1 text-left min-w-0">
          <h3 className="text-[15px] font-semibold tracking-tight text-themed">
            Campaign leaderboard
          </h3>
          <p className="text-xs text-themed-dim mt-0.5">
            How you rank vs the other {data.totalCreators} creators here
            {data.viewerRank != null && (
              <>
                . You&rsquo;re{" "}
                <span className="font-semibold text-themed">
                  #{data.viewerRank}
                </span>
              </>
            )}
          </p>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-themed-dim transition-transform ${
            collapsed ? "" : "rotate-180"
          }`}
        />
      </button>

      {!collapsed && (
        <>
          <div className="grid grid-cols-3 gap-px bg-themed-border">
            <SummaryStat
              label="Creators"
              value={fmtNum(data.totalCreators)}
              icon={Users}
            />
            <SummaryStat
              label="Videos"
              value={fmtNum(data.totalVideos)}
              icon={Video}
            />
            <SummaryStat
              label="Total views"
              value={fmtNum(data.totalViews)}
              icon={Eye}
            />
          </div>
          <div className="p-2 space-y-1">
            {leaderboard.map((row) => (
              <CreatorRow
                key={row.creatorId}
                row={row}
                expanded={expandedId === row.creatorId}
                onToggle={() =>
                  setExpandedId((cur) =>
                    cur === row.creatorId ? null : row.creatorId,
                  )
                }
              />
            ))}
          </div>
        </>
      )}
    </motion.div>
  );
}

function SummaryStat({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Eye;
}) {
  return (
    <div className="surface-secondary px-4 py-3 flex items-center gap-2.5">
      <Icon className="w-4 h-4 text-themed-dim shrink-0" />
      <div className="min-w-0">
        <p className="text-[11px] text-themed-dim leading-tight">{label}</p>
        <p className="text-base font-semibold text-themed tabular-nums leading-tight">
          {value}
        </p>
      </div>
    </div>
  );
}

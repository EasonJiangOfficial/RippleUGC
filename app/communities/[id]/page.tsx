"use client";

/**
 * Member-facing community view.
 *
 * Reached from /campaigns when a member clicks a campaign whose brand is a
 * COMMUNITY org. Shows peers (videos / views / brands they work with) and a
 * views leaderboard with a 7d / 30d / all window toggle. NO money anywhere —
 * the API never sends earnings and this page never renders them. See
 * docs/plans/community-feature.md.
 */
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { motion } from "framer-motion";
import { Trophy, Eye, Video, Users, Building2, AlertCircle } from "lucide-react";
import type {
  CommunityLeaderboardEntry,
  CommunityMemberFacingResponse,
  CommunityMemberRow,
  LeaderboardWindow,
} from "@/lib/community/types";

const WINDOW_OPTIONS: ReadonlyArray<{ value: LeaderboardWindow; label: string }> =
  [
    { value: "7d", label: "7d" },
    { value: "30d", label: "30d" },
    { value: "all", label: "All time" },
  ];

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

// Static class strings — Tailwind can't see interpolated `w-${n}` names, so
// map the two sizes we use to full literal classes that survive purging.
const AVATAR_SIZE: Record<8 | 10, string> = {
  8: "w-8 h-8",
  10: "w-10 h-10",
};

function Avatar({
  name,
  image,
  size = 8,
}: {
  name: string | null;
  image: string | null;
  size?: 8 | 10;
}) {
  const dim = AVATAR_SIZE[size];
  if (image) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={image}
        alt={name ?? "Member"}
        className={`${dim} rounded-full object-cover`}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted`}
    >
      {(name ?? "?")[0]?.toUpperCase()}
    </div>
  );
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1)
    return (
      <span className="text-lg" title="1st place">
        &#x1F947;
      </span>
    );
  if (rank === 2)
    return (
      <span className="text-lg" title="2nd place">
        &#x1F948;
      </span>
    );
  if (rank === 3)
    return (
      <span className="text-lg" title="3rd place">
        &#x1F949;
      </span>
    );
  return (
    <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string;
  value: number;
  icon: typeof Users;
  color: string;
}) {
  return (
    <div className="surface-secondary rounded-lg p-4 flex items-center gap-3">
      <div className={`shrink-0 ${color}`}>
        <Icon className="w-4 h-4" />
      </div>
      <div>
        <p className="text-xs text-themed-dim">{label}</p>
        <p className="text-xl font-semibold text-themed tabular-nums">
          {value.toLocaleString()}
        </p>
      </div>
    </div>
  );
}

function PeerCard({ member, index }: { member: CommunityMemberRow; index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay: index * 0.04 }}
    >
      <GlassCard className="h-full flex flex-col gap-4 p-5">
        <div className="flex items-center gap-3">
          <Avatar name={member.name} image={member.image} size={10} />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-themed truncate">
              {member.name ?? "Creator"}
            </p>
            <p className="text-xs text-themed-dim">
              {member.brandCount} brand{member.brandCount === 1 ? "" : "s"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 text-sm">
          <span className="flex items-center gap-1.5 text-themed">
            <Eye className="w-3.5 h-3.5 text-themed-dim" />
            <span className="font-semibold tabular-nums">
              {fmtViews(member.totalViews)}
            </span>
            <span className="text-themed-dim">views</span>
          </span>
          <span className="flex items-center gap-1.5 text-themed">
            <Video className="w-3.5 h-3.5 text-themed-dim" />
            <span className="font-semibold tabular-nums">
              {member.videoCount}
            </span>
            <span className="text-themed-dim">videos</span>
          </span>
        </div>

        {member.brands.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {member.brands.map((brand) => (
              <span
                key={brand}
                className="flex items-center gap-1 surface-secondary rounded-full px-2.5 py-1 text-xs text-themed-muted"
              >
                <Building2 className="w-3 h-3" />
                {brand}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-themed-dim italic">No brands yet</p>
        )}
      </GlassCard>
    </motion.div>
  );
}

function LeaderboardCard({
  entries,
  window,
  onWindowChange,
}: {
  entries: CommunityLeaderboardEntry[];
  window: LeaderboardWindow;
  onWindowChange: (w: LeaderboardWindow) => void;
}) {
  return (
    <GlassCard className="p-0 overflow-hidden">
      <div className="px-5 py-4 border-b border-themed flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-[var(--color-warning)]" />
          <h3 className="text-sm font-semibold text-themed">Leaderboard</h3>
        </div>
        <div className="flex gap-1 p-1 surface-secondary rounded-lg">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => onWindowChange(opt.value)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${
                window === opt.value
                  ? "bg-[var(--surface)] text-themed shadow-sm"
                  : "text-themed-dim hover:text-themed-muted"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="p-8 text-center">
          <Users className="w-10 h-10 mx-auto mb-3 text-themed-dim" />
          <p className="text-themed-muted">No published videos yet</p>
        </div>
      ) : (
        <div className="divide-y divide-themed">
          {entries.map((entry, i) => (
            <motion.div
              key={entry.creatorId}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.04 }}
              className="flex items-center gap-3 px-5 py-3"
            >
              <RankBadge rank={entry.rank} />
              <Avatar name={entry.name} image={entry.image} size={8} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-themed truncate">
                  {entry.name ?? "Creator"}
                </p>
                <span className="flex items-center gap-1 text-xs text-themed-muted">
                  <Video className="w-3 h-3" />
                  {entry.videoCount}
                </span>
              </div>
              <div className="flex items-center gap-1 text-sm font-semibold text-themed">
                <Eye className="w-3.5 h-3.5 text-themed-dim" />
                {fmtViews(entry.totalViews)}
              </div>
            </motion.div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}

export default function CommunityViewPage() {
  const params = useParams<{ id: string }>();
  const campaignId = params?.id;

  const [data, setData] = useState<CommunityMemberFacingResponse | null>(null);
  const [window, setWindow] = useState<LeaderboardWindow>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    fetch(`/api/communities/${campaignId}?window=${window}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? "Failed to load community");
        }
        return res.json() as Promise<CommunityMemberFacingResponse>;
      })
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load community");
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaignId, window]);

  const leaderboard = useMemo(() => data?.leaderboard ?? [], [data]);

  if (isLoading && !data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-md mx-auto py-16">
        <GlassCard className="p-8 text-center space-y-3">
          <AlertCircle className="w-10 h-10 mx-auto text-[var(--color-danger)]" />
          <p className="text-themed font-semibold">{error}</p>
          <p className="text-sm text-themed-muted">
            You can only view communities you belong to.
          </p>
        </GlassCard>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-themed">{data.communityName}</h1>
        <p className="mt-2 text-themed-muted">
          See what other creators in this community are working on.
        </p>
      </div>

      {/* Headline stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Members"
          value={data.totalMembers}
          icon={Users}
          color="text-[var(--link)]"
        />
        <StatCard
          label="Videos"
          value={data.totalVideos}
          icon={Video}
          color="text-[var(--link)]"
        />
        <StatCard
          label="Total Views"
          value={data.totalViews}
          icon={Eye}
          color="text-[var(--color-success)]"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Peers */}
        <div className="lg:col-span-2 space-y-4">
          <h2 className="text-lg font-semibold text-themed-muted">
            Creators in this community
          </h2>
          {data.members.length === 0 ? (
            <GlassCard className="p-12 text-center">
              <Users className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
              <p className="text-themed-muted">
                No other creators here yet. You&rsquo;re the first.
              </p>
            </GlassCard>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.members.map((member, i) => (
                <PeerCard key={member.creatorId} member={member} index={i} />
              ))}
            </div>
          )}
        </div>

        {/* Leaderboard */}
        <div className="lg:col-span-1">
          <LeaderboardCard
            entries={leaderboard}
            window={window}
            onWindowChange={setWindow}
          />
        </div>
      </div>
    </div>
  );
}

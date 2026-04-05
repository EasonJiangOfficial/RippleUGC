"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { motion } from "framer-motion";
import {
  Zap,
  Eye,
  Heart,
  MessageCircle,
  UserPlus,
  Share2,
  Link2,
  Clock,
  Calendar,
  Activity,
  Instagram,
  Sparkles,
  Play,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

// ─── Types ──────────────────────────────────────────────────────────────────

interface SessionActionCounts {
  watched: number;
  liked: number;
  commented: number;
  followed: number;
  reshared: number;
  copied: number;
}

interface EngagementSession {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  sessionType: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number;
  actionCounts: SessionActionCounts;
  recordingUrl: string | null;
  createdAt: string;
}

interface EngagementStats {
  totalSessions: number;
  totalWatched: number;
  avgDurationMs: number;
  thisWeekSessions: number;
}

interface EngagementData {
  stats: EngagementStats;
  sessions: EngagementSession[];
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

function formatDuration(ms: number): string {
  if (ms <= 0) return "--";
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec}s`;
  return `${min}m ${sec}s`;
}

function formatSessionType(type: string): string {
  switch (type) {
    case "pre-post":
      return "Pre-post";
    case "post-post":
      return "Post-post";
    case "manual":
      return "Manual";
    default:
      return type;
  }
}

function statusVariant(status: string): "success" | "error" | "warning" | "default" {
  switch (status) {
    case "COMPLETED":
      return "success";
    case "FAILED":
      return "error";
    case "RUNNING":
      return "warning";
    default:
      return "default";
  }
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function EngagementPage() {
  const toast = useToast();
  const [data, setData] = useState<EngagementData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isPro, setIsPro] = useState(false);
  const [planLoading, setPlanLoading] = useState(true);

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        setIsPro(d?.isPro || d?.trial?.isTrialing || false);
      })
      .catch(() => {})
      .finally(() => setPlanLoading(false));
  }, []);

  useEffect(() => {
    fetch("/api/engagement/sessions")
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load engagement data");
        return res.json();
      })
      .then(setData)
      .catch((err) => {
        toast.error(err.message || "Failed to load engagement data");
      })
      .finally(() => setIsLoading(false));
  }, []);

  if (isLoading || planLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const stats = data?.stats ?? {
    totalSessions: 0,
    totalWatched: 0,
    avgDurationMs: 0,
    thisWeekSessions: 0,
  };
  const sessions = data?.sessions ?? [];

  const statCards = [
    {
      label: "Total Sessions",
      value: stats.totalSessions.toLocaleString(),
      icon: Activity,
      color: "text-blue-500",
    },
    {
      label: "Videos Watched",
      value: stats.totalWatched.toLocaleString(),
      icon: Eye,
      color: "text-blue-400",
    },
    {
      label: "Avg Session Duration",
      value: formatDuration(stats.avgDurationMs),
      icon: Clock,
      color: "text-cyan-500",
    },
    {
      label: "This Week",
      value: stats.thisWeekSessions.toLocaleString(),
      icon: Calendar,
      color: "text-emerald-400",
    },
  ];

  const pageContent = (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">
          Engagement
        </h1>
        <p className="mt-2 text-themed-muted">
          Warmup bot session history and analytics
        </p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.08 }}
          >
            <GlassCard className="p-5">
              <div className="flex items-center gap-3 mb-3">
                <div className={`p-2 rounded-xl bg-black/5 dark:bg-white/5 ${stat.color}`}>
                  <stat.icon className="w-4 h-4" />
                </div>
                <span className="text-xs text-themed-dim">{stat.label}</span>
              </div>
              <p className="text-2xl font-bold text-themed">{stat.value}</p>
            </GlassCard>
          </motion.div>
        ))}
      </div>

      {/* Session History */}
      {sessions.length === 0 ? (
        <GlassCard className="p-12 text-center">
          <Zap className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
          <p className="text-lg text-themed-dim">No warmup sessions yet.</p>
          <p className="text-sm text-themed-dim mt-1">
            Enable Auto Warmup on your connected accounts and schedule a post to see sessions here.
          </p>
        </GlassCard>
      ) : (
        <GlassCard className="overflow-hidden">
          <div className="px-6 py-4 border-b border-themed">
            <h2 className="text-lg font-semibold text-themed">Session History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-themed">
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date / Time</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Platform</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Type</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Duration</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Actions</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Recording</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s, i) => (
                  <motion.tr
                    key={s.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.02 }}
                    className="border-b border-themed last:border-0 hover:bg-black/3 dark:hover:bg-white/3 transition-all"
                  >
                    <td className="px-4 py-3 text-themed-muted whitespace-nowrap">
                      <div className="flex flex-col">
                        <span>{dayjs(s.createdAt).format("MMM D, YYYY")}</span>
                        <span className="text-xs text-themed-dim">
                          {dayjs(s.createdAt).format("h:mm A")}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {s.platform === "INSTAGRAM" ? (
                          <Instagram className="w-4 h-4 text-blue-500" />
                        ) : (
                          <TikTokIcon className="w-4 h-4 text-themed" />
                        )}
                        <span className="text-themed text-xs">@{s.username}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="glass">{formatSessionType(s.sessionType)}</Badge>
                    </td>
                    <td className="px-4 py-3 text-right text-themed tabular-nums">
                      {formatDuration(s.durationMs)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.actionCounts.watched > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Watched">
                            <Eye className="w-3 h-3" />
                            {s.actionCounts.watched}
                          </span>
                        )}
                        {s.actionCounts.liked > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Liked">
                            <Heart className="w-3 h-3" />
                            {s.actionCounts.liked}
                          </span>
                        )}
                        {s.actionCounts.commented > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Commented">
                            <MessageCircle className="w-3 h-3" />
                            {s.actionCounts.commented}
                          </span>
                        )}
                        {s.actionCounts.copied > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Copied Link">
                            <Link2 className="w-3 h-3" />
                            {s.actionCounts.copied}
                          </span>
                        )}
                        {s.actionCounts.reshared > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Reposted">
                            <Share2 className="w-3 h-3" />
                            {s.actionCounts.reshared}
                          </span>
                        )}
                        {s.actionCounts.followed > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Followed">
                            <UserPlus className="w-3 h-3" />
                            {s.actionCounts.followed}
                          </span>
                        )}
                        {Object.values(s.actionCounts).every((v) => v === 0) && (
                          <span className="text-xs text-themed-dim">--</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      {s.recordingUrl ? (
                        <a
                          href={s.recordingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </a>
                      ) : (
                        <span className="text-xs text-themed-dim">--</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <Badge variant={statusVariant(s.status)}>
                        {s.status.charAt(0) + s.status.slice(1).toLowerCase()}
                      </Badge>
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      )}
    </div>
  );

  if (!isPro) {
    return (
      <div className="relative">
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <div className="text-center">
            <div className="mx-auto mb-4 p-4 rounded-2xl bg-blue-600/10 border border-blue-600/20 w-fit">
              <Zap className="w-8 h-8 text-blue-500" />
            </div>
            <h2 className="text-xl font-bold text-themed mb-2">
              Engagement Warmup is a Pro Feature
            </h2>
            <p className="text-sm text-themed-muted mb-4 max-w-md">
              Upgrade to Pro to access automatic account warmup, session analytics, and recording.
            </p>
            <Link
              href="/pricing"
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-500 transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              Upgrade to Pro
            </Link>
          </div>
        </div>
        <div className="pointer-events-none grayscale opacity-40 select-none">
          {pageContent}
        </div>
      </div>
    );
  }

  return pageContent;
}

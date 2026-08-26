"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Eye,
  Video,
  Heart,
  MessageCircle,
  DollarSign,
  ArrowLeft,
  AlertCircle,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { formatCompactCount } from "@/lib/format-views";

interface StatusResponse {
  impersonating: boolean;
  creatorId: string | null;
  name: string | null;
  image: string | null;
}

interface RecentPost {
  id: string;
  description: string | null;
  status: string;
  campaign: { name: string; color: string } | null;
  targets: { connectedAccount: { platform: string; username: string } }[];
}

interface CampaignRow {
  id: string;
  name: string;
  color: string;
  _count: { scheduledPosts: number };
}

interface DashboardResponse {
  totalViews: number;
  totalPosted: number;
  totalEarnings: number;
  totalLikes: number;
  totalComments: number;
  recentPosts: RecentPost[];
  campaigns: CampaignRow[];
}

function fmt(n: number | undefined): string {
  const v = n ?? 0;
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(v);
}

function money(n: number | undefined): string {
  return `$${Math.round(n ?? 0).toLocaleString("en-US")}`;
}

export function ViewAsCreatorClient({ creatorId }: { creatorId: string }) {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/community/impersonate/status").then((r) => r.json()),
      fetch("/api/dashboard").then((r) => r.json()),
    ])
      .then(([s, d]: [StatusResponse, DashboardResponse]) => {
        if (!active) return;
        setStatus(s);
        setData(d);
        if (!s?.impersonating) {
          setError(
            "No active “View as” session. Go back to Members and click “View as” on a creator.",
          );
        }
      })
      .catch(() => active && setError("Failed to load this creator's data."))
      .finally(() => active && setIsLoading(false));
    return () => {
      active = false;
    };
  }, [creatorId]);

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center space-y-4">
        <AlertCircle className="w-10 h-10 mx-auto text-[var(--color-warning)]" />
        <p className="text-themed-muted">{error || "Nothing to show."}</p>
        <Link
          href="/community/creators"
          className="inline-flex items-center gap-2 text-[var(--color-primary)] hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))]"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Members
        </Link>
      </div>
    );
  }

  const stats: { label: string; value: string; icon: typeof Eye; color: string }[] = [
    { label: "Total Views", value: fmt(data.totalViews), icon: Eye, color: "text-[var(--color-primary)]" },
    { label: "Videos Posted", value: fmt(data.totalPosted), icon: Video, color: "text-[var(--color-primary)]" },
    { label: "Earnings", value: money(data.totalEarnings), icon: DollarSign, color: "text-[var(--color-success)]" },
    { label: "Likes", value: fmt(data.totalLikes), icon: Heart, color: "text-[var(--color-danger)]" },
    { label: "Comments", value: fmt(data.totalComments), icon: MessageCircle, color: "text-[var(--color-warning)]" },
  ];

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <Link
            href="/community/creators"
            className="inline-flex items-center gap-1.5 text-sm text-themed-muted hover:text-themed mb-2"
          >
            <ArrowLeft className="w-4 h-4" /> Members
          </Link>
          <h1 className="text-heading-3 text-themed">
            Viewing as {status?.name ?? "creator"}
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Read-only view of this creator's dashboard.
          </p>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {stats.map((s) => (
          <GlassCard key={s.label} className="p-5">
            <s.icon className={`w-5 h-5 ${s.color}`} />
            <p className="mt-3 text-2xl font-bold text-themed">{s.value}</p>
            <p className="text-xs text-themed-muted">{s.label}</p>
          </GlassCard>
        ))}
      </div>

      {/* Active campaigns */}
      {data.campaigns.length > 0 && (
        <GlassCard className="p-6">
          <h2 className="text-body-sm text-themed mb-4">UGC Deals</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {data.campaigns.map((c) => (
              <div
                key={c.id}
                className="flex items-center gap-3 rounded-xl border border-themed p-3"
              >
                <span
                  className="w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: c.color }}
                />
                <span className="text-sm font-medium text-themed truncate">{c.name}</span>
                <span className="ml-auto text-xs text-themed-muted">
                  {c._count.scheduledPosts} posts
                </span>
              </div>
            ))}
          </div>
        </GlassCard>
      )}

      {/* Recent posts */}
      <GlassCard className="p-6">
        <h2 className="text-body-sm text-themed mb-4">Recent posts</h2>
        {data.recentPosts.length === 0 ? (
          <p className="text-sm text-themed-muted">No posts yet.</p>
        ) : (
          <ul className="divide-y divide-themed">
            {data.recentPosts.map((p) => (
              <li key={p.id} className="py-3 flex items-center gap-3">
                {p.campaign && (
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: p.campaign.color }}
                  />
                )}
                <span className="text-sm text-themed truncate flex-1">
                  {p.description || "(no caption)"}
                </span>
                <span className="text-xs text-themed-muted shrink-0">{p.status}</span>
              </li>
            ))}
          </ul>
        )}
      </GlassCard>
    </div>
  );
}

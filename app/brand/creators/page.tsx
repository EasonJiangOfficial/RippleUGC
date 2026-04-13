"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  Eye,
  Video,
  DollarSign,
  Instagram,
  ArrowUpDown,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import { InviteCreatorsCard } from "@/components/brand/InviteCreatorsCard";
import { CampaignLeaderboard } from "@/components/campaigns/CampaignLeaderboard";

interface CreatorSummary {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  totalViews: number;
  videoCount: number;
  connectedAccountCount: number;
  platforms: string[];
  totalPaid: number;
  joinedAt: string;
}

type SortKey = "name" | "videos" | "views" | "paid" | "joined";
type SortDir = "asc" | "desc";

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

function initials(name: string | null, email: string): string {
  const src = name?.trim() ? name : email;
  return src
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

export default function BrandCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("views");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [brandCampaignId, setBrandCampaignId] = useState<string | null>(null);

  // Fetch the brand's campaign (holds the invite code + id for the leaderboard)
  useEffect(() => {
    fetch("/api/brand/campaign")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.inviteCode) setInviteCode(data.inviteCode);
        if (data?.id) setBrandCampaignId(data.id);
      })
      .catch(() => {});
  }, []);

  const loadCreators = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/brand/creators");
      if (!res.ok) throw new Error("load-failed");
      const data: { creators: CreatorSummary[] } = await res.json();
      setCreators(data.creators);
    } catch {
      toast.error("Failed to load creators");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadCreators();
  }, [loadCreators]);

  const sortedCreators = useMemo(() => {
    const copy = [...creators];
    copy.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = (a.name ?? a.email).localeCompare(b.name ?? b.email);
          break;
        case "videos":
          cmp = a.videoCount - b.videoCount;
          break;
        case "views":
          cmp = a.totalViews - b.totalViews;
          break;
        case "paid":
          cmp = a.totalPaid - b.totalPaid;
          break;
        case "joined":
          cmp = new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [creators, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const stats = [
    { label: "Total Creators", value: String(creators.length), icon: Users, color: "text-blue-500" },
    {
      label: "Total Videos",
      value: formatNumber(creators.reduce((sum, c) => sum + c.videoCount, 0)),
      icon: Video,
      color: "text-violet-500",
    },
    {
      label: "Total Views",
      value: formatNumber(creators.reduce((sum, c) => sum + c.totalViews, 0)),
      icon: Eye,
      color: "text-cyan-500",
    },
    {
      label: "Total Paid",
      value: formatMoney(creators.reduce((sum, c) => sum + c.totalPaid, 0)),
      icon: DollarSign,
      color: "text-emerald-500",
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your <span className="font-display italic text-blue-600 dark:text-blue-400">creators</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage the creators in your UGC program.
        </p>
      </div>

      {/* Compact Stat Strip — shown at the TOP so overall program health is
          the first thing a brand sees on this page. */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Program Leaderboard — creators ranked by total views across the
          program, with full per-creator metrics so it replaces the separate
          creators table. */}
      {brandCampaignId && (
        <CampaignLeaderboard
          campaignId={brandCampaignId}
          creatorDetailHref="/brand/creators/:creatorId"
          creatorRowDetail="detailed"
        />
      )}

      {/* Invite Creators */}
      <InviteCreatorsCard
        inviteCode={inviteCode}
        onCodeRegenerated={setInviteCode}
        onInvited={loadCreators}
      />

      {/* Empty state — the leaderboard handles its own empty copy, but we still
          show a copy-invite CTA when there are genuinely no creators yet. */}
      {!loading && creators.length === 0 && (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Users className="h-10 w-10 text-themed-dim mb-3" />
            <h2 className="text-base font-semibold text-themed mb-1">
              No creators yet
            </h2>
            <p className="text-sm text-themed-muted mb-4 max-w-md">
              Share the invite code above or send an email invite to bring
              your first creator into the program.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                if (inviteCode) {
                  navigator.clipboard.writeText(inviteCode);
                  toast.success("Invite code copied");
                }
              }}
              disabled={!inviteCode}
            >
              Copy Invite Code
            </Button>
          </div>
        </GlassCard>
      )}
    </div>
  );
}

interface SortableHeaderProps {
  label: string;
  sortKey: SortKey;
  currentKey: SortKey;
  currentDir: SortDir;
  onClick: (key: SortKey) => void;
  align?: "left" | "right";
}

function SortableHeader({
  label,
  sortKey,
  currentKey,
  currentDir,
  onClick,
  align = "left",
}: SortableHeaderProps) {
  const active = sortKey === currentKey;
  return (
    <th
      className={`px-4 py-3 ${
        align === "right" ? "text-right" : "text-left"
      } text-xs font-medium text-themed-dim uppercase tracking-wide`}
    >
      <button
        type="button"
        onClick={() => onClick(sortKey)}
        className={`inline-flex items-center gap-1 transition-colors hover:text-themed ${
          active ? "text-themed" : ""
        }`}
      >
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${active ? "opacity-100" : "opacity-40"}`}
          style={{
            transform: active && currentDir === "asc" ? "scaleY(-1)" : undefined,
          }}
        />
      </button>
    </th>
  );
}

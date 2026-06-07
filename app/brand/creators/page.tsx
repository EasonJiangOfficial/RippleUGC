"use client";

import { useCallback, useEffect, useState } from "react";
import { Users, Eye, Video, DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { InviteCreatorsCard } from "@/components/brand/InviteCreatorsCard";
import { CampaignLeaderboard } from "@/components/campaigns/CampaignLeaderboard";
import {
  BrandSectionHeading,
  BrandKpiRow,
} from "@/components/brand/BrandSection";
import type { BrandKpi } from "@/components/brand/BrandSection";
import {
  ACCENT,
  fmtCompact,
  fmtCurrency,
} from "@/app/community/dashboard/charts/chart-kit";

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

export default function BrandCreatorsPage() {
  const toast = useToast();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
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

  const kpis: BrandKpi[] = [
    {
      label: "Total Creators",
      value: fmtCompact(creators.length),
      icon: Users,
      accent: ACCENT.members,
    },
    {
      label: "Total Videos",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.videoCount, 0)),
      icon: Video,
      accent: ACCENT.videos,
    },
    {
      label: "Total Views",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.totalViews, 0)),
      icon: Eye,
      accent: ACCENT.views,
    },
    {
      label: "Total Paid",
      value: fmtCurrency(creators.reduce((sum, c) => sum + c.totalPaid, 0)),
      icon: DollarSign,
      accent: ACCENT.earnings,
    },
  ];

  return (
    <div className="space-y-10">
      {/* Header */}
      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
          Brand roster
        </p>
        <h1 className="text-3xl sm:text-4xl font-bold leading-[1.05] tracking-tight text-themed">
          Your{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            creators
          </span>
        </h1>
        <p className="mt-1.5 text-sm text-themed-muted">
          Manage the creators in your UGC program.
        </p>
      </div>

      {/* Hero KPI row — overall program health is the first thing a brand sees. */}
      <BrandKpiRow kpis={kpis} />

      {/* Program Leaderboard — creators ranked by total views across the
          program, with full per-creator metrics so it replaces the separate
          creators table. */}
      {brandCampaignId && (
        <section className="space-y-5">
          <BrandSectionHeading
            eyebrow="Leaderboard"
            title="Program performance"
          />
          <CampaignLeaderboard
            campaignId={brandCampaignId}
            creatorDetailHref="/brand/creators/:creatorId"
            creatorRowDetail="detailed"
          />
        </section>
      )}

      {/* Invite Creators */}
      <section className="space-y-5">
        <BrandSectionHeading eyebrow="Grow" title="Invite creators" />
        <InviteCreatorsCard
          inviteCode={inviteCode}
          onCodeRegenerated={setInviteCode}
          onInvited={loadCreators}
        />
      </section>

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
              Share the invite code above or send an email invite to bring your
              first creator into the program.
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

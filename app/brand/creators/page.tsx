"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Eye, Video, DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { InviteCreatorsCard } from "@/components/brand/InviteCreatorsCard";
import { BrandCreatorsLeaderboard } from "@/components/brand/BrandCreatorsLeaderboard";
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
  const router = useRouter();
  const toast = useToast();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [viewingAs, setViewingAs] = useState<string | null>(null);

  // Fetch the brand's campaign (holds the invite code for the invite card)
  useEffect(() => {
    fetch("/api/brand/campaign")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.inviteCode) setInviteCode(data.inviteCode);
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

  // Start a read-only "View as" session for a member creator. Mirrors the
  // community creators page: POST sets the signed httpOnly rc_impersonate cookie
  // server-side, then we soft-navigate into the creator dashboard. The
  // ImpersonationBanner (mounted in the app shell) reads the cookie via the
  // status endpoint and shows the read-only banner + Exit. The backend enforces
  // read-only regardless (middleware non-GET block).
  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/brand/impersonate/${creatorId}`, {
          method: "POST",
        });
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not start view-as session" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const body: { redirect?: string } = await res.json();
        router.push(body.redirect ?? "/dashboard");
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setViewingAs(null);
      }
    },
    [router, toast],
  );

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

      {/* Creator leaderboard — ONE combined table that merges the old
          "Program performance" leaderboard and the separate "View as a creator"
          card. Each row is a creator ranked by total views, with the full
          per-creator metric columns AND a per-row read-only "View as" action
          (brand owners and team managers can open a member's dashboard
          read-only to help them). Rendered whenever creators exist (NOT gated on
          !loading) so a refetch — e.g. after an invite — keeps the prior roster
          visible instead of flashing the table away (Bugbot). */}
      {creators.length > 0 && (
        <section className="space-y-5">
          <BrandSectionHeading
            eyebrow="Leaderboard"
            title="Creator performance"
          />
          <BrandCreatorsLeaderboard
            creators={creators}
            viewingAs={viewingAs}
            onViewAs={viewAs}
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

      {/* Empty state — shown when there are genuinely no creators yet
          (the combined leaderboard only renders once at least one exists). */}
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

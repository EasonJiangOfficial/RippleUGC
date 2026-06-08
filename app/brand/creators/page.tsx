"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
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
  const router = useRouter();
  const toast = useToast();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [brandCampaignId, setBrandCampaignId] = useState<string | null>(null);
  const [viewingAs, setViewingAs] = useState<string | null>(null);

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

      {/* View as — per-creator read-only impersonation. Brand owners and team
          managers can open a member's dashboard read-only to help them. */}
      {!loading && creators.length > 0 && (
        <section className="space-y-5">
          <BrandSectionHeading
            eyebrow="Support"
            title="View as a creator"
          />
          <GlassCard>
            <p className="mb-4 text-sm text-themed-muted">
              Open a member&apos;s dashboard in a read-only session to see exactly
              what they see — useful for support. You can browse but not change
              anything; exit anytime from the banner.
            </p>
            <div className="overflow-x-auto -mx-6">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr className="border-b border-themed">
                    <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                      Creator
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                      Videos
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                      Views
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {creators.map((c) => (
                    <tr
                      key={c.id}
                      className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-4 py-3 text-sm">
                        <div className="flex items-center gap-3">
                          {c.image ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={c.image}
                              alt={c.name ?? "Creator"}
                              className="w-8 h-8 rounded-full object-cover"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                              {(c.name ?? c.email ?? "?")[0]?.toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <span className="block font-medium text-themed truncate">
                              {c.name ?? "Unknown Creator"}
                            </span>
                            <span className="block text-xs text-themed-dim truncate">
                              {c.email}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {c.videoCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {c.totalViews.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="border border-themed"
                          isLoading={viewingAs === c.id}
                          disabled={viewingAs !== null}
                          onClick={() => viewAs(c.id)}
                        >
                          <Eye className="h-3.5 w-3.5 mr-1.5" />
                          View as
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </GlassCard>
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

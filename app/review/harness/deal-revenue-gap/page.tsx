"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AlertOctagon, CalendarClock, CheckCircle2, ChevronLeft, DollarSign, Instagram, Pencil, Plus, Youtube } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { DealSettingsCard } from "@/components/campaigns/DealSettingsCard";
import { DealStatusControl } from "@/components/campaigns/DealStatusControl";
import { SegmentedTabs } from "@/components/dashboard/RangeControls";
import { FacebookIcon, TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  DEAL_PAY_TALL,
  TIER_SUMMARY_EARNING,
  TIER_SUMMARY_EMPTY,
} from "@/e2e/visual/fixtures/deal-revenue";

/**
 * Visual-MEASUREMENT harness — the REAL deal settings card (Revenue Tracking +
 * Default Hashtags & @mentions + Posting Target) from the UGC deal page,
 * against fixtures instead of a database. `/campaigns/[id]` is
 * behind auth and behind a database this checkout does not have, so the dead
 * space in the card could only ever be eyeballed; e2e/visual/tools/dealgap.mjs
 * drives this route and prints the largest empty rectangle as a number.
 *
 * `?mode=view|edit`     — pay form read-only (default) or in its tall edit state.
 * `?archived=1`          — the deal already deactivated (header control's other state).
 * `?earnings=empty|some` — the summary column with nothing earned (default) or with rows.
 * `?edit=hashtags|target` — open the hashtags or posting-target editor.
 * `?brand=1`             — a brand-controlled deal (read-only pay, no Edit controls).
 * `?hashtags=empty`      — no default hashtags set.
 * `?page=1`              — frame the card the way the page does: the stat
 *                          tiles (Earnings defaulting to This month) and platform
 *                          cards above (STAND-INS with the page's classes, the real
 *                          grid is inline in app/campaigns/[id]/page.tsx) and
 *                          the deal performance card below (also a stand-in;
 *                          the real one is /review/harness/deal-performance),
 *                          so a capture shows the order.
 *
 * Gated out of production builds, like every other harness route here.
 */
export default function DealRevenueGapHarness() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = useSearchParams();
  const raw = (k: string) => sp.get(k);
  const [editing, setEditing] = useState(raw("mode") === "edit");
  const earning = raw("earnings") === "some";
  const [archived, setArchived] = useState(raw("archived") === "1");
  const brand = raw("brand") === "1";
  const framed = raw("page") === "1";
  const [hashtags, setHashtags] = useState<string | null>(
    raw("hashtags") === "empty" ? null : "#skincare #summerglow #ugc @glowlab",
  );
  const [hashtagDraft, setHashtagDraft] = useState(hashtags ?? "");
  const [editingHashtags, setEditingHashtags] = useState(raw("edit") === "hashtags");
  const [dailyVideos, setDailyVideos] = useState(2);
  const [targetDraft, setTargetDraft] = useState<number | string>(2);
  const [editingTarget, setEditingTarget] = useState(raw("edit") === "target");

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6" data-testid="deal-page-harness">
      {/* The deal page header, reproduced at the same widths and classes the
          page uses, so the RELOCATED status control can be seen where it now
          lives. Only the logo/name/pencil are stand-ins; the control itself is
          the shipped component. */}
      <div data-testid="deal-header">
        <span className="mb-4 inline-flex items-center gap-1.5 text-sm text-themed-dim">
          <ChevronLeft className="h-4 w-4" />
          UGC Deals
        </span>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-4">
            <span className="block h-9 w-9 shrink-0 rounded-lg border border-themed bg-[var(--color-primary)]" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-themed">Summer Skincare Drop</h1>
                <Pencil className="h-4 w-4 shrink-0 text-themed-dim" />
              </div>
            </div>
          </div>
          <DealStatusControl
            archived={archived}
            busy={false}
            onDeactivate={() => setArchived(true)}
            onReactivate={() => setArchived(false)}
          />
        </div>
      </div>

      {framed && <StatsStandIn earning={earning} />}
      {framed && <AccountsStandIn />}

      <DealSettingsCard
        revenue={{
          campaignId: "harness-deal",
          brandControlled: brand,
          brandLabel: "Glow Lab",
          editingRevenue: editing,
          onStartEditing: () => setEditing(true),
          onCancelEditing: () => setEditing(false),
          savingRevenue: false,
          onSubmit: () => {},
          payFormKey: editing ? "edit" : "view",
          payFormInitial: DEAL_PAY_TALL,
          videoCount: earning ? 12 : 0,
          tierSummary: earning ? TIER_SUMMARY_EARNING : TIER_SUMMARY_EMPTY,
          payPerVideo: 25,
          cpmRateVal: 2,
          cpmViewUnitVal: 1000,
          grandTotal: earning ? 374.5 : 0,
          retainerPerCycle: 200,
        }}
        hashtags={{
          value: hashtags,
          readOnly: brand,
          editing: editingHashtags,
          saving: false,
          draft: hashtagDraft,
          onDraftChange: setHashtagDraft,
          onStartEditing: () => { setHashtagDraft(hashtags ?? ""); setEditingHashtags(true); },
          onCancel: () => setEditingHashtags(false),
          onSave: () => { setHashtags(hashtagDraft.trim() || null); setEditingHashtags(false); },
        }}
        postingTarget={{
          dailyVideos,
          readOnly: brand,
          editing: editingTarget,
          saving: false,
          draft: targetDraft,
          onDraftChange: setTargetDraft,
          onStartEditing: () => { setTargetDraft(dailyVideos); setEditingTarget(true); },
          onCancel: () => setEditingTarget(false),
          onSave: () => { setDailyVideos(Number(targetDraft) || 1); setEditingTarget(false); },
        }}
      />

      {framed && <ActivityStandIn />}
    </div>
  );
}

/** Stand-in for the page's inline stat tiles — same classes and the same
 *  SegmentedTabs as app/campaigns/[id]/page.tsx, defaulting to "This month"
 *  like the page's earningsScope. Fixture figures: this month $124.50 of the
 *  $374.50 lifetime the breakdown's Total Earned shows. */
function StatsStandIn({ earning }: { earning: boolean }) {
  const [scope, setScope] = useState<"day" | "month" | "all">("month");
  const earned = earning ? { day: 0, month: 124.5, all: 374.5 }[scope] : 0;
  const tiles = [
    { label: "Published", value: earning ? "12" : "0", icon: CheckCircle2 },
    { label: "Scheduled", value: "3", icon: CalendarClock },
    { label: "Failed", value: "0", icon: AlertOctagon },
    { label: "Earnings", value: `$${earned.toFixed(2)}`, icon: DollarSign },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch" data-testid="stats-stand-in">
      {tiles.map(({ label, value, icon: Icon }) => (
        <Card key={label} className="flex items-start gap-3 p-4 min-w-0 h-full">
          <div className="p-2 rounded-md bg-[var(--surface-secondary)] border border-themed shrink-0">
            <Icon className="w-4 h-4 text-themed-muted" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-themed-dim truncate">{label}</p>
            <p className="text-2xl font-bold text-themed truncate tabular-nums">{value}</p>
            {label === "Earnings" && (
              <SegmentedTabs
                ariaLabel="Earnings range"
                className="mt-2"
                fill
                size="xs"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "day", label: "Today" },
                  { value: "month", label: "This month" },
                  { value: "all", label: "All time" },
                ]}
              />
            )}
          </div>
        </Card>
      ))}
    </div>
  );
}

/** Stand-in for the page's inline platform grid — same classes as
 *  app/campaigns/[id]/page.tsx (data-tutorial="campaign-accounts"), empty state. */
function AccountsStandIn() {
  const platforms = [
    { name: "Instagram", icon: <Instagram className="w-4 h-4 text-[var(--color-instagram)]" /> },
    { name: "TikTok", icon: <TikTokIcon className="w-4 h-4 text-[var(--color-tiktok)]" /> },
    { name: "YouTube", icon: <Youtube className="w-4 h-4 text-[var(--chart-youtube)]" /> },
    { name: "Facebook", icon: <FacebookIcon className="w-4 h-4 text-[var(--chart-facebook)]" /> },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-tutorial="campaign-accounts">
      {platforms.map((p) => (
        <Card key={p.name} className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[var(--surface-hover)] border border-themed">{p.icon}</div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">{p.name}</h3>
            </div>
            <span className="flex items-center gap-1.5 text-xs text-themed-muted border border-themed rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </span>
          </div>
          <div className="py-5 text-center border border-dashed border-themed rounded-xl">
            <p className="text-sm text-themed-dim">No {p.name} accounts linked</p>
            <span className="mt-2 inline-block text-xs text-[var(--link)]">Connect {p.name} →</span>
          </div>
        </Card>
      ))}
    </div>
  );
}

/** Stand-in for the page's "UGC Deal performance" card, the section after the
 *  deal settings card (it replaced the engagement + Post Activity cards on
 *  2026-10-22; the real card renders at /review/harness/deal-performance). */
function ActivityStandIn() {
  return (
    <Card className="p-5 space-y-5" data-testid="activity-stand-in">
      <div>
        <h2 className="text-base font-semibold text-themed">UGC Deal performance</h2>
        <p className="text-xs text-themed-dim mt-0.5">Last 30 days</p>
      </div>
      <div className="h-52 rounded-xl border border-dashed border-themed" />
    </Card>
  );
}

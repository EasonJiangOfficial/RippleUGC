"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { CheckCircle2, CalendarClock, AlertOctagon, DollarSign, Instagram, Plus } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { DealViewWindowBanner } from "@/components/campaigns/DealViewWindowBanner";

/**
 * Visual harness for the UGC Deal view-window warning.
 * Gated out of production, like every other /review/harness route.
 *
 * ?state=shown|hidden
 * ?atRiskViews=<n>  drift exposure the dismissal baselines against
 */
function Inner() {
  if (process.env.NODE_ENV === "production") notFound();

  const params = useSearchParams();
  const shown = params.get("state") !== "hidden";
  const dealId = params.get("dealId") ?? "harness-deal";
  const atRiskViews = Number(params.get("atRiskViews") ?? "100000");

  return (
    <div className="min-h-[100dvh] bg-[var(--background)] px-6 py-8 text-themed">
      <div className="mx-auto max-w-7xl space-y-8" data-testid="deal-page-harness">
        <div data-testid="deal-header">
          <p className="mb-4 text-sm text-themed-dim">UGC Deals</p>
          <h1 className="text-2xl font-bold text-themed">Phrasly</h1>
        </div>

        <DealViewWindowBanner
          visible={shown}
          dealId={dealId}
          atRiskViews={Number.isFinite(atRiskViews) ? atRiskViews : 0}
        />

        <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Published", value: "12", Icon: CheckCircle2 },
            { label: "Scheduled", value: "3", Icon: CalendarClock },
            { label: "Failed", value: "0", Icon: AlertOctagon },
            { label: "Earnings", value: "$184.20", Icon: DollarSign },
          ].map(({ label, value, Icon }) => (
            <Card key={label} className="flex h-full items-start gap-3 p-4">
              <div className="shrink-0 rounded-md border border-themed bg-[var(--surface-secondary)] p-2">
                <Icon className="h-4 w-4 text-themed-muted" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs text-themed-dim">{label}</p>
                <p className="truncate text-2xl font-bold tabular-nums text-themed">{value}</p>
              </div>
            </Card>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="rounded-md border border-themed bg-[color-mix(in_srgb,var(--color-instagram)_12%,transparent)] p-2">
                  <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />
                </div>
                <h3 className="text-[15px] font-medium text-themed">Instagram</h3>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs text-themed-muted">
                <Plus className="h-3.5 w-3.5" />
                Connect
              </span>
            </div>
            <p className="rounded-xl border border-themed px-3 py-2 text-sm text-themed">@phrasly</p>
          </Card>
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[15px] font-medium text-themed">TikTok</h3>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs text-themed-muted">
                <Plus className="h-3.5 w-3.5" />
                Connect
              </span>
            </div>
            <p className="rounded-xl border border-themed px-3 py-2 text-sm text-themed">@phrasly</p>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default function DealViewWindowBannerHarness() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

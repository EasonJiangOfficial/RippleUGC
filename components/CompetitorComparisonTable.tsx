"use client";

import { Check, X } from "lucide-react";
import { TRIAL_SHORT_LABEL } from "@/app/trial-copy";
import { PRICING, formatPrice } from "@/lib/pricing-display";

import { Table, type TableColumn } from "@/components/ui/Table";

const competitors = [
  {
    name: "RippleUGC",
    highlight: true,
    // READ FROM PRICING (lib/pricing-display.ts), never typed: Lite is the
    // entry tier, Max the top one. Monthly rates, to match the competitor
    // columns' basis. The ✓ feature rows are all real Ripple capabilities —
    // do not overclaim. ⬅️ No account warm-up since boosted posting ended
    // (2026-10-21).
    startingPrice: `$${formatPrice(PRICING.lite.monthly)}/mo`,
    freePlan: true,
    freePlanDetail: `${TRIAL_SHORT_LABEL} free, no card`,
    ugcVideoFirst: true,
    accountWarmup: false,
    creatorPayments: true,
    brandDeals: true,
    managedService: true,
    teamSeats: `From $${formatPrice(PRICING.max.monthly)}/mo`,
  },
  {
    name: "Repurpose.io",
    highlight: false,
    startingPrice: "$35/mo",
    freePlan: false,
    freePlanDetail: "14-day trial only",
    ugcVideoFirst: true,
    accountWarmup: false,
    creatorPayments: false,
    brandDeals: false,
    managedService: false,
    teamSeats: "$149/mo (Agency)",
  },
  {
    name: "Buffer",
    highlight: false,
    startingPrice: "$5/channel/mo",
    freePlan: true,
    freePlanDetail: "3 channels, 10 posts each",
    ugcVideoFirst: false,
    accountWarmup: false,
    creatorPayments: false,
    brandDeals: false,
    managedService: false,
    teamSeats: "$12/channel",
  },
  {
    name: "Later",
    highlight: false,
    startingPrice: "$25/mo",
    freePlan: false,
    freePlanDetail: "14-day trial only",
    ugcVideoFirst: false,
    accountWarmup: false,
    creatorPayments: false,
    brandDeals: false,
    managedService: false,
    teamSeats: "$50/mo (Growth)",
  },
  {
    name: "Hootsuite",
    highlight: false,
    startingPrice: "$99/mo",
    freePlan: false,
    freePlanDetail: "No free plan",
    ugcVideoFirst: false,
    accountWarmup: false,
    creatorPayments: false,
    brandDeals: false,
    managedService: false,
    teamSeats: "$249/mo (Team)",
  },
];

type Competitor = (typeof competitors)[number];

type RowDef = {
  label: string;
  key: keyof Competitor;
};

const rows: RowDef[] = [
  { label: "Starting price", key: "startingPrice" },
  { label: "Free plan", key: "freePlan" },
  { label: "UGC & short-form video first", key: "ugcVideoFirst" },
  { label: "Account warm-up (anti-shadowban)", key: "accountWarmup" },
  { label: "Creator payments & CPM tracking", key: "creatorPayments" },
  { label: "Brand-deal management", key: "brandDeals" },
  { label: "Done-for-you managed service", key: "managedService" },
  { label: "Team seats", key: "teamSeats" },
];

/**
 * One cell. Booleans render as a mark; everything else is a figure, so it
 * takes tabular numerals (Inter + `.nums`).
 */
function cellFor(row: RowDef, comp: Competitor) {
  const raw = comp[row.key];
  if (typeof raw === "boolean") {
    return raw ? (
      <Check
        aria-label="Yes"
        className="mx-auto h-4 w-4 text-[var(--color-success)]"
      />
    ) : (
      <X aria-label="No" className="mx-auto h-4 w-4 text-themed-dim" />
    );
  }
  return <span className="nums text-mono-data">{String(raw)}</span>;
}

export function CompetitorComparisonTable() {
  const columns: TableColumn<RowDef>[] = [
    {
      key: "__feature__",
      header: "Feature",
      className: "text-themed-muted",
      render: (row) => row.label,
    },
    ...competitors.map(
      (comp): TableColumn<RowDef> => ({
        key: comp.name,
        header: comp.name,
        align: "center",
        // The one column we're arguing for gets the selection treatment the
        // spec gives a selected row: the `sel` tint plus a 2px Klein edge.
        // Klein is spent here and nowhere else in this table.
        headClassName: comp.highlight
          ? "bg-[var(--sel)] border-b-2 border-b-[color:var(--color-primary)] text-[var(--color-primary)]"
          : undefined,
        className: comp.highlight
          ? "bg-[var(--sel)] font-medium text-themed"
          : "text-themed-muted",
        render: (row) => cellFor(row, comp),
      }),
    ),
  ];

  return (
    <div className="w-full">
      <div className="mb-10 text-center">
        <h3 className="text-heading-2 text-themed">How we stack up</h3>
        <p className="mt-2 text-body-sm text-themed-muted">
          Built for UGC creators and brand deals, not just another scheduler.
        </p>
      </div>

      <Table
        columns={columns}
        rows={rows}
        rowKey={(row) => row.key}
        className="min-w-[700px]"
      />

      <p className="mt-4 text-center text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
        Pricing as of July 2026. Subject to change by respective providers.
      </p>
    </div>
  );
}

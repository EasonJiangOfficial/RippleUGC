"use client";

/**
 * CompetitorComparisonTable — the "How we stack up" marketing matrix.
 *
 * Currently UNMOUNTED: the section was removed from both the landing page and
 * /pricing (owner, 2026-07-24) and the file is deliberately kept in the tree —
 * see `app/__tests__/landing-no-competitor-comparison.test.ts`, which pins both
 * the removal and this file's survival.
 *
 * Transposed on purpose: the ROWS are features, the COLUMNS are competitors, so
 * the column set is data-driven off `competitors` and each column's `render`
 * reads its own competitor's value for the row's field.
 *
 * The old `variant: "light" | "themed"` prop is gone. It existed because the
 * light marketing surface hardcoded raw gray/blue Tailwind colours while every
 * other surface used themed tokens; under V2.1 the tokens resolve per theme, so
 * the fork was ~60 lines of ternary that produced one output.
 */

import { Check, X } from "lucide-react";
import { Table, type TableColumn } from "@/components/ui/Table";
import { TRIAL_FREE_POSTS } from "@/app/trial-copy";

const competitors = [
  {
    name: "RippleUGC",
    highlight: true,
    // Pricing comes from PRICING (lib/pricing-display.ts). MONTHLY rates, to
    // match the competitor columns' basis: Lite $49 / Pro $129 / Max $349.
    // "Starting price" is therefore Lite's monthly.
    //
    // ⚠️ These were "$29/mo" and the comment claimed "Pro $29/mo, Max $49/mo" —
    // both stale by two price changes (the real prices were $69/$99 before
    // today). A hand-copied number in a marketing table is exactly what goes
    // stale; if this drifts again, derive it from PRICING rather than retyping.
    //
    // `freePlan` is now FALSE. It was `true`, which was defensible when a $0
    // tier existed; it does not (owner, 2026-07-31 — FREE is an internal
    // no-subscription state, not a product). Claiming a free plan we do not
    // sell, in a table whose whole purpose is an honest comparison against
    // competitors that DO have one (Buffer), is the one row here we cannot get
    // wrong. The trial is real and stays in the detail line.
    //
    // ⚠️ `freePlanDetail` was "7-day free trial, no card" — false since the
    // owner's 2026-08-15 ruling. The trial has NO clock; it is 5 posted videos
    // (`TRIAL_FREE_POSTS`, lib/trial-gate.ts). The number is interpolated from
    // `app/trial-copy.ts` for the same reason the prices above carry a warning:
    // a hand-typed number in a marketing table is exactly what goes stale.
    startingPrice: "$49/mo",
    freePlan: false,
    freePlanDetail: `${TRIAL_FREE_POSTS} free posted videos, no card`,
    ugcVideoFirst: true,
    accountWarmup: true,
    creatorPayments: true,
    brandDeals: true,
    managedService: true,
    teamSeats: "From $49/mo",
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
 * takes the mono data voice.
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
  return <span className="nums font-mono text-mono-data">{String(raw)}</span>;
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

      <p className="mt-4 text-center font-mono text-micro uppercase text-themed-dim">
        Pricing as of July 2026. Subject to change by respective providers.
      </p>
    </div>
  );
}

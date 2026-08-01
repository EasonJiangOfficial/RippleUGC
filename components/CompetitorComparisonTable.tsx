"use client";

import { Check, X } from "lucide-react";

type Variant = "light" | "themed";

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
    startingPrice: "$49/mo",
    freePlan: false,
    freePlanDetail: "7-day free trial, no card",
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

type RowDef = {
  label: string;
  key: string;
  type: "text" | "boolean";
};

const rows: RowDef[] = [
  { label: "Starting price", key: "startingPrice", type: "text" },
  { label: "Free plan", key: "freePlan", type: "boolean" },
  { label: "UGC & short-form video first", key: "ugcVideoFirst", type: "boolean" },
  { label: "Account warm-up (anti-shadowban)", key: "accountWarmup", type: "boolean" },
  { label: "Creator payments & CPM tracking", key: "creatorPayments", type: "boolean" },
  { label: "Brand-deal management", key: "brandDeals", type: "boolean" },
  { label: "Done-for-you managed service", key: "managedService", type: "boolean" },
  { label: "Team seats", key: "teamSeats", type: "text" },
];

function BoolCell({ value, variant }: { value: boolean; variant: Variant }) {
  return value ? (
    <Check className="w-4 h-4 text-emerald-500 mx-auto" />
  ) : (
    <X
      className={`w-4 h-4 mx-auto ${
        variant === "light" ? "text-gray-300" : "text-themed-dim"
      }`}
    />
  );
}

function CellValue({
  row,
  comp,
  variant,
}: {
  row: RowDef;
  comp: (typeof competitors)[number];
  variant: Variant;
}) {
  const raw = comp[row.key as keyof typeof comp];

  if (row.type === "boolean") {
    return <BoolCell value={raw as boolean} variant={variant} />;
  }

  // For approval workflows that are false (boolean), show X
  if (typeof raw === "boolean") {
    return <BoolCell value={raw} variant={variant} />;
  }

  return <span>{String(raw)}</span>;
}

export function CompetitorComparisonTable({
  variant = "light",
}: {
  variant?: Variant;
}) {
  const isLight = variant === "light";

  return (
    <div className="w-full">
      <div className="text-center mb-10">
        <h3
          className={`text-2xl md:text-3xl font-bold ${
            isLight ? "text-gray-900" : "text-themed"
          }`}
        >
          How we stack up
        </h3>
        <p
          className={`mt-2 text-sm ${
            isLight ? "text-gray-400" : "text-themed-muted"
          }`}
        >
          Built for UGC creators and brand deals — not just another scheduler.
        </p>
      </div>

      <div className="overflow-x-auto -mx-4 px-4">
        <table className="w-full text-sm border-collapse min-w-[700px]">
          <thead>
            <tr>
              <th
                className={`text-left py-3 px-4 font-medium ${
                  isLight
                    ? "text-gray-400 border-b border-gray-200"
                    : "text-themed-dim border-b border-themed"
                }`}
              >
                Feature
              </th>
              {competitors.map((comp) => (
                <th
                  key={comp.name}
                  className={`py-3 px-3 text-center font-semibold text-xs uppercase tracking-wider ${
                    comp.highlight
                      ? isLight
                        ? "text-blue-600 bg-blue-50/60 border-b-2 border-blue-500 rounded-t-lg"
                        : "text-blue-400 bg-blue-500/10 border-b-2 border-blue-500 rounded-t-lg"
                      : isLight
                        ? "text-gray-500 border-b border-gray-200"
                        : "text-themed-muted border-b border-themed"
                  }`}
                >
                  {comp.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr
                key={row.key}
                className={
                  i % 2 === 0
                    ? isLight
                      ? "bg-gray-50/50"
                      : "bg-white/[0.02]"
                    : ""
                }
              >
                <td
                  className={`py-3 px-4 font-medium ${
                    isLight ? "text-gray-700" : "text-themed-muted"
                  }`}
                >
                  {row.label}
                </td>
                {competitors.map((comp) => (
                  <td
                    key={comp.name}
                    className={`py-3 px-3 text-center ${
                      comp.highlight
                        ? isLight
                          ? "bg-blue-50/60 font-semibold text-gray-900"
                          : "bg-blue-500/10 font-semibold text-themed"
                        : isLight
                          ? "text-gray-500"
                          : "text-themed-muted"
                    }`}
                  >
                    <CellValue row={row} comp={comp} variant={variant} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p
        className={`text-center text-xs mt-4 ${
          isLight ? "text-gray-300" : "text-themed-dim"
        }`}
      >
        Pricing as of July 2026. Subject to change by respective providers.
      </p>
    </div>
  );
}

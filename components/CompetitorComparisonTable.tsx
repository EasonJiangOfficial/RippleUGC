"use client";

import { Check, X } from "lucide-react";

type Variant = "light" | "themed";

const competitors = [
  {
    name: "RippleUGC",
    highlight: true,
    // Keep pricing in sync with PRICING (lib/pricing-display.ts: Pro $29/mo,
    // Max $49/mo). Monthly rates, to match the competitor columns' basis. The
    // ✓ feature rows are all real Ripple capabilities — do not overclaim.
    startingPrice: "$29/mo",
    freePlan: true,
    freePlanDetail: "7-day free trial, no card",
    ugcVideoFirst: true,
    accountWarmup: true,
    creatorPayments: true,
    brandDeals: true,
    managedService: true,
    teamSeats: "From $29/mo",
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
    <Check className="w-4 h-4 text-[var(--color-success)] mx-auto" />
  ) : (
    <X
      className={`w-4 h-4 mx-auto ${
        variant === "light" ? "text-themed-muted" : "text-themed-dim"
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
            "text-themed"
          }`}
        >
          How we stack up
        </h3>
        <p
          className={`mt-2 text-sm ${
            "text-themed-muted"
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
                    ? "text-themed-muted border-b border-[var(--hairline)]"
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
                        ? "text-[var(--link)] bg-[color-mix(in_srgb,var(--link)_8%,transparent)] border-b-2 border-[var(--link)] rounded-t-lg"
                        : "text-[var(--link)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)] border-b-2 border-[var(--link)] rounded-t-lg"
                      : isLight
                        ? "text-themed-dim border-b border-[var(--hairline)]"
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
                      ? "bg-[var(--surface-secondary)]/50"
                      : "bg-[var(--surface)]/[0.02]"
                    : ""
                }
              >
                <td
                  className={`py-3 px-4 font-medium ${
                    "text-themed"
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
                          ? "bg-[color-mix(in_srgb,var(--link)_8%,transparent)] font-semibold text-themed"
                          : "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] font-semibold text-themed"
                        : isLight
                          ? "text-themed-dim"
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
          isLight ? "text-themed-muted" : "text-themed-dim"
        }`}
      >
        Pricing as of July 2026. Subject to change by respective providers.
      </p>
    </div>
  );
}

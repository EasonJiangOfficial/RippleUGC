"use client";

import { Check, X } from "lucide-react";

type Variant = "light" | "themed";

const competitors = [
  {
    name: "RippleUGC",
    highlight: true,
    // Keep in sync with PRICING (lib/pricing-display.ts: Pro $29/mo, Max
    // $49/mo) and PLAN_LIMITS (lib/plan.ts: Pro 10/day, Max 30/day). Monthly
    // rates, to match the competitor columns' monthly basis.
    startingPrice: "$29/mo",
    freePlan: true,
    freePlanDetail: "7-day free trial",
    maxPosts: "30/day ($49/mo)",
    videoFirst: true,
    creatorPayments: true,
    teamCollaboration: "Pro ($29/mo)",
    videoAutoApproval: true,
    platforms: "Instagram, TikTok",
  },
  {
    name: "Repurpose.io",
    highlight: false,
    startingPrice: "$35/mo",
    freePlan: false,
    freePlanDetail: "14-day trial only",
    maxPosts: "Unlimited ($79/mo)",
    videoFirst: true,
    creatorPayments: false,
    teamCollaboration: "$79/mo (Pro)",
    videoAutoApproval: false,
    platforms: "YouTube, Instagram, TikTok, +more",
  },
  {
    name: "Buffer",
    highlight: false,
    startingPrice: "$5/channel/mo",
    freePlan: true,
    freePlanDetail: "3 channels, 10 posts each",
    maxPosts: "2000/channel/mo",
    videoFirst: false,
    creatorPayments: false,
    teamCollaboration: "$10/channel (Team)",
    videoAutoApproval: false,
    platforms: "11+ platforms",
  },
  {
    name: "Later",
    highlight: false,
    startingPrice: "$25/mo",
    freePlan: false,
    freePlanDetail: "Free trial only",
    maxPosts: "150/mo ($110/mo)",
    videoFirst: false,
    creatorPayments: false,
    teamCollaboration: "$50/mo (Growth)",
    videoAutoApproval: false,
    platforms: "8 platforms",
  },
  {
    name: "Hootsuite",
    highlight: false,
    startingPrice: "$99/mo",
    freePlan: false,
    freePlanDetail: "No free plan",
    maxPosts: "Unlimited ($99/mo)",
    videoFirst: false,
    creatorPayments: false,
    teamCollaboration: "$249/mo (Team)",
    videoAutoApproval: false,
    platforms: "10+ platforms",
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
  { label: "Max posts", key: "maxPosts", type: "text" },
  { label: "Video-first scheduling", key: "videoFirst", type: "boolean" },
  { label: "Creator payments", key: "creatorPayments", type: "boolean" },
  { label: "Team collaboration", key: "teamCollaboration", type: "text" },
  { label: "Video auto-approval", key: "videoAutoApproval", type: "boolean" },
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
          See how RippleUGC compares to other popular scheduling tools.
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
        Pricing as of March 2026. Subject to change by respective providers.
      </p>
    </div>
  );
}

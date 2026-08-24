"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ChevronLeft, Pencil } from "lucide-react";
import { RevenueTrackingCard } from "@/components/campaigns/RevenueTrackingCard";
import { DealStatusControl } from "@/components/campaigns/DealStatusControl";
import {
  DEAL_PAY_TALL,
  TIER_SUMMARY_EARNING,
  TIER_SUMMARY_EMPTY,
} from "@/e2e/visual/fixtures/deal-revenue";

/**
 * Visual-MEASUREMENT harness — the REAL Revenue Tracking card from the UGC
 * deal page, against fixtures instead of a database. `/campaigns/[id]` is
 * behind auth and behind a database this checkout does not have, so the dead
 * space in the card could only ever be eyeballed; e2e/visual/tools/dealgap.mjs
 * drives this route and prints the largest empty rectangle as a number.
 *
 * `?mode=view|edit`     — pay form read-only (default) or in its tall edit state.
 * `?archived=1`          — the deal already deactivated (header control's other state).
 * `?earnings=empty|some` — the summary column with nothing earned (default) or with rows.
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

      <RevenueTrackingCard
        campaignId="harness-deal"
        brandControlled={false}
        brandLabel="brand"
        editingRevenue={editing}
        onStartEditing={() => setEditing(true)}
        onCancelEditing={() => setEditing(false)}
        savingRevenue={false}
        onSubmit={() => {}}
        payFormKey={editing ? "edit" : "view"}
        payFormInitial={DEAL_PAY_TALL}
        videoCount={earning ? 12 : 0}
        tierSummary={earning ? TIER_SUMMARY_EARNING : TIER_SUMMARY_EMPTY}
        payPerVideo={25}
        cpmRateVal={2}
        cpmViewUnitVal={1000}
        grandTotal={earning ? 374.5 : 0}
        retainerPerCycle={200}
      />
    </div>
  );
}

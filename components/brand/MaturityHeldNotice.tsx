/**
 * The brand-facing line for a HELD maturity settlement, driven by the RECORDED
 * hold reason rather than an assumption.
 *
 * Extracted from app/brand/payments/page.tsx, where this was a single hardcoded
 * sentence — "not enough escrow to cover it. Fund your balance and retry." —
 * rendered for EVERY hold regardless of cause. That copy was actively wrong in
 * two of the three cases the settle gate can produce: a FROZEN account cannot
 * be released by any deposit (the operator alert fired at the same moment said
 * "Requires owner unfreeze, not a top-up"), and NO_ACCOUNT means there is no
 * balance to fund yet.
 *
 * A hold whose reason was never recorded (legacy row, NULL column) renders as
 * an explicit unknown — never silently as one of the real causes. See
 * lib/escrow/maturity-held-reason.ts.
 */
"use client";

import { AlertOctagon } from "lucide-react";
import { describeMaturityHeldReason } from "@/lib/escrow/maturity-held-reason";

export interface MaturityHeldNoticeProps {
  /** This wave's incremental top-up that could not be funded, in cents. */
  totalDeltaCents: number | null;
  /** The recorded reason, or null when the hold predates provenance. */
  heldReason: string | null;
  /** Money formatter owned by the host page so both render identically. */
  formatMoney: (dollars: number) => string;
}

export function MaturityHeldNotice({
  totalDeltaCents,
  heldReason,
  formatMoney,
}: MaturityHeldNoticeProps) {
  const held = describeMaturityHeldReason(heldReason);
  const unknown = held.kind === "unknown";

  return (
    <>
      <AlertOctagon
        className={`w-3.5 h-3.5 shrink-0 ${unknown ? "text-amber-500" : "text-red-500"}`}
        aria-hidden="true"
      />
      <span className="text-themed-muted">
        Maturity top-up of{" "}
        <span className="font-semibold text-themed">
          {formatMoney((totalDeltaCents ?? 0) / 100)}
        </span>{" "}
        HELD — <span className="font-medium text-themed">{held.label}</span>. {held.action}
        {held.requiresOperator && (
          <span className="ml-1 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-red-500/10 text-red-600 dark:bg-red-400/10 dark:text-red-400">
            Needs Ripple
          </span>
        )}
      </span>
    </>
  );
}

"use client";

/**
 * Visual harness for the REAL `components/credits/SidebarCredits.tsx` — the
 * credit readout that hangs under the creator nav. Imported, never copied.
 *
 * It exists because two owner rulings landed on this block on 2026-08-31 and
 * neither could be SEEN without one: the meter and its `/ 190` denominator
 * were removed (*"there should be no ceiling cap"*), and the cost popover was
 * restacked one price per line (*"have a costs: then under that each of the
 * costs on separate lines"*). The component takes a `balance` prop, so no
 * fetch stub is needed here — only the 240px rail it actually lives in.
 *
 * Gated out of production builds; `next dev` only, like every other harness.
 */
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";

/** The exact balance the owner screenshotted: 500 held against a 190 allowance. */
const ROLLED_OVER: CreditBalanceView = {
  metered: true,
  plan: "MAX",
  balanceCredits: 500,
  monthlyAllotmentCredits: 190,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

const STATES: { id: string; label: string; balance: CreditBalanceView }[] = [
  { id: "rolled-over", label: "Rolled over (was 500 / 190)", balance: ROLLED_OVER },
  {
    id: "low",
    label: "Low",
    balance: { ...ROLLED_OVER, balanceCredits: 3, lowBalance: true },
  },
  {
    id: "frozen",
    label: "Frozen",
    balance: { ...ROLLED_OVER, balanceCredits: 12, accountStatus: "FROZEN" },
  },
  {
    id: "admin",
    label: "Admin",
    balance: { metered: false, unlimited: true, plan: "ADMIN" },
  },
];

export function SidebarCreditsStates() {
  return (
    <div className="min-h-screen bg-[var(--surface)] p-8">
      <h1 className="text-heading-3 text-themed">Sidebar credits</h1>
      <p className="mt-1 text-body-sm text-themed-muted">
        Each block sits in a 240px rail, the width it ships at. Hover one to
        open the cost popover.
      </p>
      <div className="mt-8 flex flex-wrap gap-10">
        {STATES.map((s) => (
          <div key={s.id} data-testid={`rail-${s.id}`}>
            <p className="mb-2 font-mono text-micro uppercase text-themed-dim">
              {s.label}
            </p>
            <div className="w-[240px] border border-[var(--hairline)] bg-[var(--surface-raised)] pt-10">
              <SidebarCredits balance={s.balance} />
            </div>
          </div>
        ))}
        <div data-testid="rail-collapsed">
          <p className="mb-2 font-mono text-micro uppercase text-themed-dim">
            Collapsed rail
          </p>
          <div className="w-[64px] border border-[var(--hairline)] bg-[var(--surface-raised)] pt-10">
            <SidebarCredits balance={ROLLED_OVER} collapsed />
          </div>
        </div>
      </div>
    </div>
  );
}

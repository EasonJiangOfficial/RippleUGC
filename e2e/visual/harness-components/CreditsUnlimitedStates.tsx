"use client";

/**
 * Visual harness: ADMIN vs CREATOR on the credit surfaces (2026-10-12).
 *
 * Every component here is the REAL one, imported, never copied; only
 * `window.fetch` is stubbed. `?who=admin|creator` picks the account and
 * `?surface=` picks ONE surface so each capture is a single judgeable crop:
 *
 *   card     `CreditBalanceCard`
 *   sidebar  `SidebarCredits` in the 240px rail it ships in
 *   credits  the real `/credits` page (reuses `CreditsPageStates`, which reads
 *            `?plan=admin` — the capture path carries both params)
 *   note     the cost notes + the schedule-button suffix
 *
 * The stub is installed in an effect and the children mount only AFTER it, so
 * no component can fire its mount-time fetch against the real network (and the
 * first render matches the server's, which has no `window`).
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import {
  EditCostNote,
  PremiumPostCostNote,
  PremiumPostCostSuffix,
} from "@/components/credits/ActionCostNote";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";
import { CreditsPageStates } from "@/e2e/visual/harness-components/CreditsPageStates";

const ADMIN: CreditBalanceView = { metered: false, unlimited: true, plan: "ADMIN" };
const CREATOR: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 142,
  monthlyAllotmentCredits: 90,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-10",
  lowBalance: false,
};

type Surface = "card" | "sidebar" | "credits" | "note";

export function CreditsUnlimitedStates() {
  const [ready, setReady] = useState<{ who: "admin" | "creator"; surface: Surface } | null>(
    null,
  );

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const who = q.get("who") === "admin" ? "admin" : "creator";
    const surface = (q.get("surface") as Surface | null) ?? "card";
    const body = who === "admin" ? ADMIN : CREATOR;
    const real = window.fetch.bind(window);
    // The credits page installs its own richer stub (balance + packs + ledger)
    // when it mounts, so leave that surface to it.
    if (surface !== "credits") {
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/credits/balance")) {
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return real(input as RequestInfo, init);
      }) as typeof window.fetch;
    }
    setReady({ who, surface });
  }, []);

  if (!ready) return null;
  const balance = ready.who === "admin" ? ADMIN : CREATOR;

  if (ready.surface === "credits") return <CreditsPageStates />;

  if (ready.surface === "sidebar") {
    return (
      <div className="w-[240px] border border-[var(--hairline)] bg-[var(--surface-raised)] pt-10">
        <SidebarCredits balance={balance} />
      </div>
    );
  }

  if (ready.surface === "note") {
    return (
      <div className="max-w-md space-y-4 surface-card p-5" data-testid="cost-notes">
        <div className="space-y-1.5">
          <Button variant="secondary">Send to editors</Button>
          <EditCostNote testId="harness-edit-note" />
        </div>
        <div className="space-y-1.5">
          <Button>
            Schedule
            <PremiumPostCostSuffix partnerRail boostLive platformCount={3} />
          </Button>
          <PremiumPostCostNote partnerRail boostLive platformCount={3} />
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl">
      <CreditBalanceCard balance={balance} />
    </div>
  );
}

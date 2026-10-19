"use client";

/**
 * Visual harness — a boosted UGC deal the plan no longer covers (owner,
 * 2026-10-19: "naw it'll just be there but u cant post more vids unless u
 * switch it back to normal campaign").
 *
 *   ?state=deal      the deal page panel: still boosted, the reason, the switch
 *                    to normal posting and the upgrade
 *   ?state=confirm   the same, after pressing "Switch to normal posting"
 *   ?state=unpaid    the deal page on a plan that INCLUDES the deal, paused
 *                    only because its monthly charge has not gone through:
 *                    its own sentence and a top-up instead of the upgrade
 *   ?state=planner   the planner slide-out on that deal as it opens: the rail
 *                    starts on Normal posting (a Boosted default could only fail)
 *                    The capture then picks Boosted to show the refusal with
 *                    both ways out (the composer mounts the same PostRailChoice).
 *   ?state=planner-unpaid  the same, for the unpaid reason
 *
 * LEVEL 3 (e2e/visual/README.md): real components, only `window.fetch` stubbed.
 * The route 404s in production.
 */
import { useSearchParams } from "next/navigation";
import { SessionProvider } from "next-auth/react";
import { useEffect, useState } from "react";

import { ToastProvider } from "@/lib/toast-context";
import { BoostCampaignPanel, type BoostPreviewWire } from "@/components/campaigns/BoostCampaignPanel";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";

const PREVIEW: BoostPreviewWire = {
  available: true, eligible: false, campaignId: "camp-lapsed", boosted: true, boostedAt: "2026-08-02T00:00:00.000Z",
  activeCount: 0, entitledCount: 0, remainingIncluded: 0, ceilingCount: 0, chargeCredits: 0, recurringCredits: 0,
  cycleKey: "2026-10-02", nextChargeAt: null, balanceCredits: null, shortfallCredits: 0, blockedReason: "PLAN_NOT_ELIGIBLE",
  partnerCallRequired: false, partnerCallBookingUrl: null, boostedPostingCovered: false, boostedPostingUncoveredReason: "PLAN",
};
/** MAX, deal included in the plan, its monthly charge has not gone through. */
const PREVIEW_UNPAID: BoostPreviewWire = {
  ...PREVIEW, eligible: true, activeCount: 4, entitledCount: 3, ceilingCount: null, chargeCredits: 30, recurringCredits: 30,
  nextChargeAt: "2026-11-02T00:00:00.000Z", balanceCredits: 4, blockedReason: null, boostedPostingUncoveredReason: "UNPAID",
};

const ACCOUNTS = [
  { id: "acc-partner-instagram", platform: "INSTAGRAM", username: "qrixx.partner", tokenExpiresAt: null, provider: PARTNER_PROVIDER, swelloInstagramAvailable: true },
  { id: "acc-partner-tiktok", platform: "TIKTOK", username: "qrixx.tiktok", tokenExpiresAt: null, provider: PARTNER_PROVIDER, swelloTikTokDefaultsAvailable: true },
];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function installStubs(unpaid: boolean) {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __lapseStubbed?: boolean; EventSource: unknown };
  if (w.__lapseStubbed) return;
  w.__lapseStubbed = true;
  w.EventSource = class { onmessage = null; onerror = null; close() {} };
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/boost")) return json(unpaid ? PREVIEW_UNPAID : PREVIEW);
    if (url.includes("/api/credits/balance")) return json({ plan: "LITE", balanceCredits: 0, metered: true });
    if (url.includes("/api/creator/editors")) return json({ sendClips: { allowed: false, hasAssignedEditor: false, editorName: null, label: "Send clips to an editor", editors: [], defaultEditorUserId: null, poolEligible: false }, autoEditing: { enabled: false }, remainingPostsToday: null });
    if (url.includes("/api/editing/requests")) return json({ requests: [] });
    return json({ ok: true });
  }) as typeof fetch;
}

export function BoostedPlanLapse() {
  const state = useSearchParams().get("state") ?? "deal";
  const unpaid = state === "unpaid" || state === "planner-unpaid";
  installStubs(unpaid);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (state !== "confirm") return setReady(true);
    const t = setInterval(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="boost-switch-to-normal"]');
      if (btn) { btn.click(); clearInterval(t); setReady(true); }
    }, 100);
    return () => clearInterval(t);
  }, [state]);

  return (
    <SessionProvider session={{ user: { id: "user-1", email: "creator@example.com" }, expires: "2999-01-01T00:00:00.000Z" } as unknown as React.ComponentProps<typeof SessionProvider>["session"]}>
      <ToastProvider>
        <main data-testid="plan-lapse-harness" data-ready={ready ? "1" : "0"} className="space-y-6">
          {state.startsWith("planner") ? (
            <PlannerSlideout
              {...({
                open: true, onClose: () => {}, campaignId: "camp-lapsed", campaignName: "Krea (Boosted)", campaignColor: "#6366f1",
                campaignAccounts: ACCOUNTS,
                campaigns: [{ id: "camp-lapsed", name: "Krea (Boosted)", color: "#6366f1", connectedAccounts: ACCOUNTS, brandId: null, requiredPlatforms: [], fulfilment: "BOOSTED", boostedPostingCovered: false, boostedPostingUncoveredReason: unpaid ? "UNPAID" : "PLAN" }],
                prefillDate: "2030-06-09", onPostCreated: () => {},
              } as unknown as React.ComponentProps<typeof PlannerSlideout>)}
            />
          ) : (
            <>
              <h1 className="text-heading-2 text-themed">Krea (Boosted)</h1>
              <div className="surface-card space-y-4 p-5">
                <BoostCampaignPanel campaignId="camp-lapsed" flush />
              </div>
            </>
          )}
        </main>
      </ToastProvider>
    </SessionProvider>
  );
}

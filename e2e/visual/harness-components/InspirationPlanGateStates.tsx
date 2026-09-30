"use client";

/**
 * Visual harness for the INSPIRATION LIBRARY'S PLAN GATE (owner, 2026-09-03:
 * *"limit the inspiration page to pro and max plan no lite"*).
 *
 * It renders the REAL `components/inspiration/InspirationCreatorsPage` —
 * imported, not copied, so it cannot drift from the shipped page (README
 * fidelity level 3) — against a stubbed `fetch` that returns the exact
 * `/api/user/plan` payload `getPlanStatus` (lib/plan.ts) would produce for one
 * plan cohort.
 *
 * ⛳ THE THREE COHORTS ARE THE THREE RUNGS, and the page renders a DIFFERENT
 * thing on each, which is the whole reason this harness exists:
 *   LITE  library ✗ agent ✗  → the upgrade gate (NEW today — LITE used to see
 *                              the full workspace)
 *   PRO   library ✓ agent ✗  → the workspace, with the HELP agent inside it
 *   MAX   library ✓ agent ✓  → the workspace, with the RESEARCH agent
 * A change that makes any two of these render the same has collapsed a tier.
 *
 * ⚠️ ONE COHORT PER PAGE LOAD, selected by `?plan=`, and that is NOT a
 * cosmetic choice. Rendering all three side by side was tried and is WRONG:
 * React runs every sibling's render body before ANY effect, so a `fetch` stub
 * installed per-case during render is overwritten by the last case before the
 * first case's mount effect ever calls it — all three would silently render
 * the same cohort, which is exactly the failure this harness exists to catch.
 *
 * The stub is installed in the render body rather than an effect, for the same
 * reason `TranscribeUrlPanelStates` does it: the page fetches from a mount
 * effect, and a stub installed in the harness's own effect loses that race.
 *
 * Nothing here reaches an endpoint or the database.
 */
import { useSearchParams } from "next/navigation";

import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

/**
 * The entitlement booleans, per cohort, EXACTLY as `/api/user/plan` ships
 * them. Written out rather than derived so this file STATES what the payload
 * looks like — if the page starts reading a field that is not here, the case
 * renders closed and the harness says so loudly.
 */
const PLANS = {
  lite: {
    label: "LITE — refused, the upgrade gate. NEW 2026-09-03.",
    payload: {
      plan: "LITE",
      isPro: false,
      isMax: false,
      trial: { isTrialing: false, trialExpired: false },
      proFeaturesAvailable: false,
      // Still TRUE — LITE keeps Drive batch import, AI Video Feedback,
      // Discord/Slack auto-feedback and view refreshes. Present precisely so a
      // regression that re-points the page at this field is VISIBLE here: this
      // case would start rendering the full workspace again.
      softwareFeaturesAvailable: true,
      inspirationAvailable: false,
      researchAgentAvailable: false,
    },
  },
  pro: {
    label: "PRO — the workspace, with the HELP agent (owner, 2026-08-31)",
    payload: {
      plan: "PRO",
      isPro: true,
      isMax: false,
      trial: { isTrialing: false, trialExpired: false },
      proFeaturesAvailable: true,
      softwareFeaturesAvailable: true,
      inspirationAvailable: true,
      researchAgentAvailable: false,
    },
  },
  max: {
    label: "MAX (and an active trial) — the workspace, RESEARCH agent",
    payload: {
      plan: "MAX",
      isPro: true,
      isMax: true,
      trial: { isTrialing: false, trialExpired: false },
      proFeaturesAvailable: true,
      softwareFeaturesAvailable: true,
      inspirationAvailable: true,
      researchAgentAvailable: true,
    },
  },
  // Owner, 2026-09-30: *"allow students in UGM to have access to inspriatoin
  // library even if theyre on lite"*. Same LITE payload, but the server's
  // `hasInspirationAccess` answers true for a User Generated Motion member.
  "lite-ugm": {
    label: "LITE + UGM student — the workspace, HELP agent (2026-09-30)",
    payload: {
      plan: "LITE",
      isPro: false,
      isMax: false,
      trial: { isTrialing: false, trialExpired: false },
      proFeaturesAvailable: false,
      softwareFeaturesAvailable: true,
      inspirationAvailable: true,
      researchAgentAvailable: false,
    },
  },
} as const;

type PlanKey = keyof typeof PLANS;

const isPlanKey = (v: string | null): v is PlanKey =>
  v !== null && Object.prototype.hasOwnProperty.call(PLANS, v);

/** An empty-but-valid answer for every non-plan endpoint the page touches. */
function stubbedBody(url: string): unknown {
  if (url.includes("/api/inspiration/niches")) return { niches: [] };
  if (url.includes("/api/inspiration/videos")) {
    return { items: [], nextCursor: null };
  }
  // Every remaining inspiration listing answers with the same empty page
  // shape; the sections render their own empty states from it.
  return { items: [] };
}

export function InspirationPlanGateStates() {
  const params = useSearchParams();
  const raw = params.get("plan");
  const key: PlanKey = isPlanKey(raw) ? raw : "lite";
  const { label, payload } = PLANS[key];

  // Installed during RENDER, before the page's mount effect fires. Never
  // restored: this harness route renders exactly one cohort and is reloaded to
  // change it, so there is no later consumer to hand the real `fetch` back to.
  //
  // ⚠️ THE `typeof window` GUARD IS LOAD-BEARING, NOT DEFENSIVE. A `"use
  // client"` component still renders ONCE ON THE SERVER, where `window` is
  // undefined — without this the render threw `ReferenceError: window is not
  // defined`, Next fell back to client rendering, and the harness still LOOKED
  // right in a screenshot while logging an error on every load. That is the
  // worst failure mode a verification harness can have.
  if (typeof window !== "undefined") {
    window.fetch = (async (input: RequestInfo | URL) => {
      const url = String(
        typeof input === "string" || input instanceof URL ? input : input.url,
      );
      const body = url.includes("/api/user/plan") ? payload : stubbedBody(url);
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as typeof fetch;
  }

  return (
    <div style={{ padding: 24 }}>
      <h2
        data-testid="inspiration-gate-label"
        style={{
          font: "600 12px/1.4 ui-monospace, monospace",
          textTransform: "uppercase",
          letterSpacing: "0.08em",
          opacity: 0.6,
          marginBottom: 20,
        }}
      >
        {label} · ?plan=lite | lite-ugm | pro | max
      </h2>
      <InspirationCreatorsPage />
    </div>
  );
}

"use client";

import { Suspense } from "react";
import { notFound } from "next/navigation";
import { InspirationPlanGateStates } from "@/e2e/visual/harness-components/InspirationPlanGateStates";

/**
 * Visual-verification harness — the inspiration library's PLAN GATE, one
 * cohort per load via `?plan=lite|pro|max`:
 *
 *   /review/harness/inspiration-plan-gate?plan=lite  → the upgrade gate
 *   /review/harness/inspiration-plan-gate?plan=pro   → workspace + help agent
 *   /review/harness/inspiration-plan-gate?plan=max   → workspace + research agent
 *
 * Added 2026-09-03 with the owner's ruling *"limit the inspiration page to pro
 * and max plan no lite"* — LITE reaching the upgrade gate is a NEW state with
 * no other way to see it: every other route into this page needs a real
 * session on a real plan.
 *
 * Gated out of production builds exactly like every other harness route: this
 * only renders under `next dev`, and it renders the REAL page against a
 * stubbed `fetch` — nothing here reaches an endpoint or the database.
 *
 * `Suspense` is required, not decorative: the states component reads
 * `useSearchParams`, and Next refuses to build a client page that calls it
 * outside a suspense boundary.
 */
export default function InspirationPlanGateHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <InspirationPlanGateStates />
    </Suspense>
  );
}

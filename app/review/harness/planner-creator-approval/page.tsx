"use client";

import { notFound } from "next/navigation";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PlannerCreatorApprovalStates } from "@/e2e/visual/harness-components/PlannerCreatorApprovalStates";

/**
 * Visual-verification harness — the creator-side "Require approval before
 * publishing" toggle on the Auto Poster slideout, plus the held-post release
 * control. See `e2e/visual/README.md` and PlannerCreatorApprovalStates.
 *
 * `?state=` selects the surface: `on` (default), `off`, `held`,
 * `existing-off`, `existing-on`, and — the shape the owner actually reported —
 * `draft-off` / `draft-on`, a target-less planner draft that renders the
 * COMPOSE form and must reflect its PERSISTED column.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL component against a stubbed `fetch` — never
 * a live query, never the (production) database, and the `/self-approve` POST
 * is stubbed so a capture can never release a real post.
 */
function Inner() {
  const state = useSearchParams().get("state") ?? "on";
  return <PlannerCreatorApprovalStates state={state} />;
}

export default function PlannerCreatorApprovalHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

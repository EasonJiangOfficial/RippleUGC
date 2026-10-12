"use client";

import { useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { usePlanStatus } from "@/lib/plan/use-plan-status";

/**
 * Downgrade-reconcile gate.
 *
 * When a creator's EFFECTIVE plan drops below their ACTIVE campaign count (a
 * trial-end downgrade to Free/Pro, or a Stripe downgrade), they have MORE
 * campaigns than the new plan allows. Before they can use the rest of the app
 * they must pick which campaigns to KEEP — the rest are archived. This client
 * guard reads `needsReconcile` from /api/user/plan and force-redirects to
 * `/reconcile`, blocking everything else.
 *
 * Mirrors TrialGate: same fail-CLOSED behavior (a failed plan check never lets
 * gated content through), same blocking RippleLoader while the check is in
 * flight, same skip for BRAND accounts (they have no creator campaign cap). It runs
 * INSIDE TrialGate, so a trial decision is resolved first; only then can the
 * over-cap reconcile fire.
 *
 * The gate never runs on `/reconcile` itself (the user must be able to see the
 * chooser) — that page lives under the same app shell but is exempt here.
 *
 * ReconcileGate reads the SAME /api/user/plan payload TrialGate already
 * fetched (shared via lib/plan/use-plan-status's PlanStatusProvider, which
 * TrialGate mounts as this component's ancestor) -- it does not issue its own
 * fetch. `needsReconcile` lives on the same response object as
 * `needsDecision` (see lib/plan.ts getPlanStatus()), so a single fetch per
 * navigation is enough to serve both gates' independent decision logic.
 */
export function ReconcileGate({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const role = (session?.user as { role?: string } | undefined)?.role;
  const planStatus = usePlanStatus();

  // BRAND accounts have no creator campaign cap, and the chooser page must
  // always be reachable even while over the cap -- neither is gated.
  // `planStatus.enabled` is false wherever TrialGate skips the fetch (non-plan
  // routes, confined staff); without it this gate would wait forever on a
  // payload that is never coming and show a spinner.
  const gated =
    planStatus.enabled &&
    status === "authenticated" &&
    role !== "BRAND" &&
    pathname !== "/reconcile";
  const needsReconcile =
    planStatus.phase === "resolved" && planStatus.data?.needsReconcile === true;

  useEffect(() => {
    if (!gated) return;
    if (needsReconcile) {
      router.replace("/reconcile");
    }
  }, [gated, needsReconcile, router]);

  if (!gated) return <>{children}</>;

  // Failed plan check -- blocked with a retry affordance. We do NOT render
  // the gated children here; the only way forward is a successful re-check.
  if (planStatus.phase === "error") {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
        <p className="text-body text-themed-muted">
          We couldn&apos;t verify your plan. Please try again.
        </p>
        <button
          type="button"
          onClick={planStatus.retry}
          className="glass-button h-9 px-6 text-body-sm font-medium text-themed"
        >
          Try again
        </button>
      </div>
    );
  }

  if (planStatus.phase !== "resolved" || needsReconcile) {
    return <RippleLoader variant="drop" />;
  }

  return <>{children}</>;
}

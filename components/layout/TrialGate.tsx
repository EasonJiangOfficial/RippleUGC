"use client";

import { useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Spinner } from "@/components/ui/Spinner";
import { PlanStatusProvider, usePlanStatus } from "@/lib/plan/use-plan-status";

/**
 * Trial-end pricing-decision gate.
 *
 * When a user's 7-day trial has expired and they have not yet chosen a plan
 * (`trialDecisionMade` is false), they must resolve it on /pricing/decide
 * before using anything else. This client guard checks /api/user/plan and
 * force-redirects to the decision page; it renders a blocking spinner while
 * the check is in flight so gated content never flashes.
 *
 * Brand accounts have no trial/plan and are never gated. The gate also skips
 * onboarding (a brand-new user is not past their trial) and never runs on
 * /pricing/decide itself.
 *
 * The actual GET /api/user/plan fetch (with capped exponential-backoff retry
 * for transient failures) lives in the shared lib/plan/use-plan-status hook.
 * TrialGate owns the PlanStatusProvider here so ReconcileGate -- always
 * rendered as this component's descendant -- reads the SAME resolved payload
 * instead of issuing its own duplicate fetch every navigation.
 */
export function TrialGate({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const role = (session?.user as { role?: string } | undefined)?.role;
  // Only authenticated creator accounts can be trial-gated -- skip the fetch
  // entirely for BRAND / not-yet-authenticated, rather than hitting a
  // saturating endpoint for accounts that never consume the result.
  const enabled = status === "authenticated" && role !== "BRAND";

  return (
    <PlanStatusProvider enabled={enabled}>
      <TrialGateContent status={status} role={role}>
        {children}
      </TrialGateContent>
    </PlanStatusProvider>
  );
}

function TrialGateContent({
  status,
  role,
  children,
}: {
  status: "authenticated" | "loading" | "unauthenticated";
  role: string | undefined;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const planStatus = usePlanStatus();

  const gated = status === "authenticated" && role !== "BRAND";
  const needsDecision =
    planStatus.phase === "resolved" && planStatus.data?.needsDecision === true;

  useEffect(() => {
    if (!gated) return;
    if (needsDecision) {
      router.replace("/pricing/decide");
    }
    // pathname is intentionally included so a redirect fires again if a
    // trial expires mid-session and the user has since navigated away from
    // the decision page.
  }, [gated, needsDecision, router, pathname]);

  // While unauthenticated/loading, AppLayout handles its own redirects --
  // let its children through unchanged.
  if (!gated) return <>{children}</>;

  // Failed plan check (retries exhausted, or a definitive non-retryable
  // failure) -- blocked with a retry affordance. We do NOT render the gated
  // children here; the only way forward is a successful re-check.
  if (planStatus.phase === "error") {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
        <p className="text-sm text-neutral-600">
          We couldn&apos;t verify your plan. Please try again.
        </p>
        <button
          type="button"
          onClick={planStatus.retry}
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
        >
          Try again
        </button>
      </div>
    );
  }

  if (planStatus.phase !== "resolved" || needsDecision) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return <>{children}</>;
}

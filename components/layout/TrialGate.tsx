"use client";

import { useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PlanStatusProvider, usePlanStatus } from "@/lib/plan/use-plan-status";

/**
 * Trial-end pricing-decision gate.
 *
 * When a user's 7-day trial has expired and they have not yet chosen a plan
 * (`trialDecisionMade` is false), they must resolve it on /pricing/decide
 * before using anything else. This client guard checks /api/user/plan and
 * force-redirects to the decision page; it renders a blocking RippleLoader
 * while the check is in flight so gated content never flashes.
 *
 * Brand accounts have no trial/plan and are never gated. The gate also skips
 * onboarding (a brand-new user has not spent their videos) and never runs on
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

  /**
   * ⛔ THE EDITOR WORKSPACE IS NEVER TRIAL-GATED.
   *
   * `POST /api/auth/register` mints the 7-day MAX creator trial for EVERY new
   * account, with no branch on the arrival path — including one created from
   * /editors → /become-editor. Seven days later `needsDecision` flips and this
   * gate redirected every /editor/** route to /pricing/decide, on every
   * navigation: an approved editor holding claimed jobs could not deliver them
   * (so they forfeited), could not open /editor/earnings, and could not request
   * a withdrawal, until they bought a CREATOR subscription they never asked for.
   *
   * Money owed to somebody is not a paywall lever, and delivering work already
   * claimed is not a creator feature. So the wall is scoped by PATH rather than
   * by lifting `needsTrialDecision` itself: an editor who ALSO uses the creator
   * product still meets the decision on the creator surfaces, which is the
   * behaviour the pricing wall exists for. Whether an editor account should
   * carry a creator trial at all is the register route's question, not this
   * component's.
   */
  const inEditorWorkspace =
    pathname === "/editor" || (pathname?.startsWith("/editor/") ?? false);

  const gated =
    status === "authenticated" && role !== "BRAND" && !inEditorWorkspace;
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

  if (planStatus.phase !== "resolved" || needsDecision) {
    return <RippleLoader variant="drop" />;
  }

  return <>{children}</>;
}

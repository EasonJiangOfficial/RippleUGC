"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Spinner } from "@/components/ui/Spinner";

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
 */
export function TrialGate({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  // "checking" until the plan API answers; "blocked" once we know a redirect
  // is happening; "clear" when the user may proceed; "error" when the plan
  // check failed — we fail CLOSED (never render children) and offer a retry.
  const [gateState, setGateState] = useState<
    "checking" | "blocked" | "clear" | "error"
  >("checking");
  // Bumping this re-runs the effect to retry a failed plan check.
  const [retryNonce, setRetryNonce] = useState(0);

  const role = (session?.user as { role?: string } | undefined)?.role;

  useEffect(() => {
    // Only authenticated creator accounts can be trial-gated.
    if (status !== "authenticated") return;
    if (role === "BRAND") {
      setGateState("clear");
      return;
    }

    let cancelled = false;
    // Re-check from scratch on navigation / retry — never leave a stale
    // "clear" that could let gated content through after a failure.
    setGateState("checking");

    fetch("/api/user/plan", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) {
          // A non-2xx response is a failed check — we cannot prove the user
          // is allowed, so fail closed rather than assume access.
          throw new Error(`plan check failed: ${res.status}`);
        }
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (data?.needsDecision) {
          setGateState("blocked");
          router.replace("/pricing/decide");
        } else {
          setGateState("clear");
        }
      })
      .catch((err) => {
        // Fail CLOSED — a plan-check error must NEVER bypass the gate (that
        // would be a paywall hole). Keep the gate blocking and surface a
        // retry instead of unblocking the user.
        if (cancelled) return;
        console.error("[TrialGate] plan check failed:", err);
        setGateState("error");
      });

    return () => {
      cancelled = true;
    };
    // pathname is intentionally included so the gate re-checks on navigation,
    // catching a trial that expires mid-session. retryNonce re-runs the check
    // when the user clicks "Try again".
  }, [status, role, router, pathname, retryNonce]);

  // While unauthenticated/loading, AppLayout handles its own redirects — let
  // its children through unchanged.
  if (status !== "authenticated") return <>{children}</>;

  // Failed plan check — blocked with a retry affordance. We do NOT render the
  // gated children here; the only way forward is a successful re-check.
  if (gateState === "error") {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
        <p className="text-sm text-neutral-600">
          We couldn&apos;t verify your plan. Please try again.
        </p>
        <button
          type="button"
          onClick={() => setRetryNonce((n) => n + 1)}
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
        >
          Try again
        </button>
      </div>
    );
  }

  if (gateState !== "clear") {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return <>{children}</>;
}

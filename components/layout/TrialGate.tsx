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
  // is happening; "clear" when the user may proceed.
  const [gateState, setGateState] = useState<"checking" | "blocked" | "clear">(
    "checking",
  );

  const role = (session?.user as { role?: string } | undefined)?.role;

  useEffect(() => {
    // Only authenticated creator accounts can be trial-gated.
    if (status !== "authenticated") return;
    if (role === "BRAND") {
      setGateState("clear");
      return;
    }

    let cancelled = false;

    fetch("/api/user/plan", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.needsDecision) {
          setGateState("blocked");
          router.replace("/pricing/decide");
        } else {
          setGateState("clear");
        }
      })
      .catch(() => {
        // Fail open — a transient plan-API error must not lock a user out.
        if (!cancelled) setGateState("clear");
      });

    return () => {
      cancelled = true;
    };
    // pathname is intentionally included so the gate re-checks on navigation,
    // catching a trial that expires mid-session.
  }, [status, role, router, pathname]);

  // While unauthenticated/loading, AppLayout handles its own redirects — let
  // its children through unchanged.
  if (status !== "authenticated") return <>{children}</>;

  if (gateState !== "clear") {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return <>{children}</>;
}

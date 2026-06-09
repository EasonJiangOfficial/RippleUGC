"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Spinner } from "@/components/ui/Spinner";

/**
 * Downgrade-reconcile gate.
 *
 * When a creator's EFFECTIVE plan drops below their ACTIVE campaign count (a
 * trial-end downgrade to Free/Pro, or a Stripe downgrade), they have MORE
 * campaigns than the new plan allows. Before they can use the rest of the app
 * they must pick which campaigns to KEEP — the rest are archived. This client
 * guard reads `needsReconcile` from `/api/user/plan` and force-redirects to
 * `/reconcile`, blocking everything else.
 *
 * Mirrors TrialGate: same fail-CLOSED behavior (a failed plan check never lets
 * gated content through), same blocking spinner while the check is in flight,
 * same skip for BRAND accounts (they have no creator campaign cap). It runs
 * INSIDE TrialGate, so a trial decision is resolved first; only then can the
 * over-cap reconcile fire.
 *
 * The gate never runs on `/reconcile` itself (the user must be able to see the
 * chooser) — that page lives under the same app shell but is exempt here.
 */
export function ReconcileGate({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [gateState, setGateState] = useState<
    "checking" | "blocked" | "clear" | "error"
  >("checking");
  const [retryNonce, setRetryNonce] = useState(0);

  const role = (session?.user as { role?: string } | undefined)?.role;

  useEffect(() => {
    if (status !== "authenticated") return;
    // BRAND accounts have no creator campaign cap — never reconcile-gate them.
    if (role === "BRAND") {
      setGateState("clear");
      return;
    }
    // The chooser page must always be reachable, even while over the cap.
    if (pathname === "/reconcile") {
      setGateState("clear");
      return;
    }

    let cancelled = false;
    setGateState("checking");

    fetch("/api/user/plan", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`plan check failed: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (data?.needsReconcile) {
          setGateState("blocked");
          router.replace("/reconcile");
        } else {
          setGateState("clear");
        }
      })
      .catch((err) => {
        // Fail CLOSED — a plan-check error must never bypass the gate.
        if (cancelled) return;
        console.error("[ReconcileGate] plan check failed:", err);
        setGateState("error");
      });

    return () => {
      cancelled = true;
    };
  }, [status, role, router, pathname, retryNonce]);

  if (status !== "authenticated") return <>{children}</>;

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

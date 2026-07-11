"use client";

/**
 * Client-safe status hook for the admin "Log in as" (full act-as) surface.
 *
 * The `admin_impersonation` cookie is httpOnly, so client components cannot
 * read the act-as state directly — they ask the server via
 * GET /api/admin/impersonate/status (the same endpoint the
 * AdminImpersonationBanner polls). Any client guard or nav (Sidebar, the
 * brand/community layout redirects) can branch on whether a live act-as
 * session is in effect and render as the TARGET account.
 *
 * IMPORTANT — client-safe by construction. This module imports NOTHING from
 * the server side: no Prisma, no next-auth, no lib/admin/impersonation (which
 * would drag Prisma into the browser bundle and break `next build`). It only
 * fetches the status route. Mirrors lib/community/use-impersonation.ts.
 *
 * Non-admin users: middleware 403s the /api/admin/* status fetch before it
 * reaches the handler. A 403 is a DEFINITIVE answer (the server spoke), so it
 * resolves to a confirmed "not-impersonating", never the UNKNOWN/error state.
 *
 * THREE-VALUED by design (see `AdminImpersonationPhase`). A guard must be able
 * to tell "the server confirmed you are NOT acting as anyone" (bounce is safe)
 * apart from "we could not reach the server" (bouncing here would blank the
 * whole workspace on a cold-start / transient-latency blip while every API
 * call may still be acting as the target — split-brain). The security boundary
 * is unchanged: access is granted ONLY on a confirmed `impersonating: true`;
 * UNKNOWN/error NEVER coerces to a definitive false.
 */
import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const STATUS_PATH = "/api/admin/impersonate/status";

// Retry budget for UNKNOWN (network / non-2xx / parse failure) responses.
// Capped exponential backoff (500ms → 8s cap) retried until the cumulative
// scheduled delay crosses ~30s — well past cold-serverless-start territory
// (the old 4-retry / ~7.5s budget blanked the brand surface when a cold start
// exceeded it). A DEFINITIVE 200/403 short-circuits the retries immediately.
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8000;
const TOTAL_BUDGET_MS = 30000;

export interface AdminImpersonationTarget {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  orgType: string;
  brandName: string | null;
  isCoachingAccount: boolean;
  teamMemberships: {
    brandId: string;
    role: string;
    brandName: string | null;
    orgType: string;
  }[];
}

/**
 * Resolution phase of the act-as status check.
 *
 * - "loading": first resolution still pending — includes UNKNOWN retries that
 *   are still in flight (the guards' wait posture).
 * - "impersonating": the server CONFIRMED a live act-as session (200 with
 *   `impersonating: true` and a parseable target).
 * - "not-impersonating": the server CONFIRMED no act-as session (200 with
 *   `impersonating: false`, or a definitive 403 for a non-admin).
 * - "error": UNKNOWN — network error / non-2xx / parse failure, retries
 *   exhausted. NEVER coerced to "not-impersonating": a live cookie may still
 *   validate server-side, so a guard must NOT redirect on this.
 */
export type AdminImpersonationPhase =
  | "loading"
  | "impersonating"
  | "not-impersonating"
  | "error";

export interface AdminImpersonationStatusState {
  /**
   * True ONLY when the phase is a CONFIRMED "impersonating". Never true for
   * loading/error/not-impersonating. Existing consumers that branch on this
   * boolean keep their prior semantics (access on confirmed-true only).
   */
  impersonating: boolean;
  /** The TARGET account's identity, or null when not confirmed impersonating. */
  target: AdminImpersonationTarget | null;
  /** True until the first status resolution (or while UNKNOWN retries run). */
  loading: boolean;
  /** Three-valued resolution phase — the real signal for guards. */
  status: AdminImpersonationPhase;
  /** Re-run the status check (e.g. from an "access check failed" Retry). */
  retry: () => void;
}

interface CoreState {
  impersonating: boolean;
  target: AdminImpersonationTarget | null;
  loading: boolean;
  status: AdminImpersonationPhase;
}

const INITIAL: CoreState = {
  impersonating: false,
  target: null,
  loading: true,
  status: "loading",
};

function parseTarget(raw: unknown): AdminImpersonationTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.id !== "string" || typeof t.email !== "string") return null;
  return {
    id: t.id,
    name: typeof t.name === "string" ? t.name : null,
    email: t.email,
    image: typeof t.image === "string" ? t.image : null,
    role: typeof t.role === "string" ? t.role : "CREATOR",
    orgType: typeof t.orgType === "string" ? t.orgType : "BRAND",
    brandName: typeof t.brandName === "string" ? t.brandName : null,
    isCoachingAccount: t.isCoachingAccount === true,
    teamMemberships: Array.isArray(t.teamMemberships)
      ? (t.teamMemberships as AdminImpersonationTarget["teamMemberships"])
      : [],
  };
}

/**
 * Fetch the admin act-as status. Re-fetches on every client navigation (the
 * act-as session starts via a full navigation from the admin panel, but the
 * root AppLayout and Sidebar stay mounted across later soft navigations —
 * keying on the pathname keeps the state fresh) and on window focus
 * (visibilitychange), and can be re-run on demand via `retry()`.
 *
 * On UNKNOWN (network/non-2xx/parse failure) it retries with capped
 * exponential backoff for ~30s while holding `loading: true`, then surfaces
 * `status: "error"` — it NEVER concludes a definitive "not-impersonating".
 */
export function useAdminImpersonationStatus(): AdminImpersonationStatusState {
  const [state, setState] = useState<CoreState>(INITIAL);
  // `reloadTick` re-arms the fetch effect: a plain focus/nav re-check bumps it
  // WITHOUT resetting to loading (no flicker over a resolved state); an
  // explicit retry() resets to loading first, then bumps.
  const [reloadTick, setReloadTick] = useState(0);
  const pathname = usePathname();

  const retry = useCallback(() => {
    setState(INITIAL);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    // A failed/non-OK status fetch is UNKNOWN, not "not-impersonating": a live
    // act-as cookie may still validate server-side, so concluding false here
    // would let the layout redirects run as the real admin while every API
    // call still acts as the target (split-brain), and blank the workspace.
    // Retry with capped exponential backoff while holding `loading: true`; only
    // once the cumulative delay budget is spent do we surface a terminal
    // "error" — still NOT a definitive false.
    const scheduleOrFail = (attempt: number, elapsedMs: number) => {
      if (cancelled) return;
      if (elapsedMs >= TOTAL_BUDGET_MS) {
        setState({
          impersonating: false,
          target: null,
          loading: false,
          status: "error",
        });
        return;
      }
      const delay = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
      retryTimer = setTimeout(
        () => void load(attempt + 1, elapsedMs + delay),
        delay,
      );
    };

    const load = async (attempt: number, elapsedMs: number) => {
      try {
        const res = await fetch(STATUS_PATH, { cache: "no-store" });
        if (!res.ok) {
          // A 403 is the server's DEFINITIVE "you are not an admin acting as
          // anyone" — a confirmed not-impersonating, not an UNKNOWN. Any other
          // non-2xx (5xx, gateway, cold-start) is UNKNOWN → retry.
          if (res.status === 403) {
            if (cancelled) return;
            setState({
              impersonating: false,
              target: null,
              loading: false,
              status: "not-impersonating",
            });
            return;
          }
          scheduleOrFail(attempt, elapsedMs);
          return;
        }
        const data = (await res.json()) as {
          impersonating?: unknown;
          target?: unknown;
        };
        if (cancelled) return;
        const target =
          data.impersonating === true ? parseTarget(data.target) : null;
        setState({
          impersonating: target !== null,
          target,
          loading: false,
          status: target !== null ? "impersonating" : "not-impersonating",
        });
      } catch {
        scheduleOrFail(attempt, elapsedMs);
      }
    };

    void load(0, 0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [pathname, reloadTick]);

  // Re-check on window focus (visibilitychange) — mirrors the app's polling
  // hooks. Bumps the reload tick WITHOUT resetting to loading, so a resolved
  // state never flickers to a spinner on tab-return.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setReloadTick((t) => t + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () =>
      document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  return { ...state, retry };
}

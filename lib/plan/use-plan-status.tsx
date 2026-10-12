"use client";

/**
 * Shared plan-status fetch for TrialGate and ReconcileGate.
 *
 * Both gates read GET /api/user/plan every navigation to decide whether to
 * block the app (trial-decision-needed / over-cap-reconcile-needed). Before
 * this hook, each gate fetched the endpoint independently -- doubling load on
 * a route that already suffers bursty transient 500s (DB pooler saturation,
 * being fixed separately), and each gate failed CLOSED (blocked the whole
 * app with a "couldn't verify your plan" error card) on the very first
 * non-2xx or thrown fetch. One transient 500 walled off the entire app.
 *
 * This hook centralizes the fetch with capped exponential backoff -- same
 * shape as lib/admin/use-admin-impersonation.ts (500ms -> 8s cap, ~30s total
 * budget) -- and exposes the result via Context so a single fetch per
 * navigation serves BOTH gates. TrialGate owns the Provider (it is the
 * outermost of the two in AppLayout); ReconcileGate, always rendered as
 * TrialGate's descendant, reads the same resolved payload with zero extra
 * network calls. Each gate keeps its OWN decision logic (needsDecision vs.
 * needsReconcile) on top of the shared payload -- see lib/plan.ts
 * getPlanStatus(), which returns both fields on the same response object.
 *
 * Retries ONLY non-definitive failures: a thrown fetch (network error or a
 * JSON-parse failure -- mirrors the prior art's catch-all, which treats both
 * as UNKNOWN/transient), a 5xx, or a 429. Any other non-2xx (401/403/404,
 * etc.) is DEFINITIVE and fails immediately with NO retry on the first load.
 * A foreground recheck keeps the last verified snapshot on any failed
 * response, because the authenticated shell owns session expiry and a tab
 * return must not destroy in-progress work. A parseable 2xx is definitive and
 * resolves immediately.
 * The paywall stays fail-closed either way: retry exhaustion or a
 * non-retryable failure both land in the "error" phase, which both gates
 * render as the existing "couldn't verify your plan" / "Try again" card.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";

const PLAN_STATUS_PATH = "/api/user/plan";

// Same constants/shape as lib/admin/use-admin-impersonation.ts.
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8000;
const TOTAL_BUDGET_MS = 30000;

/**
 * The GET /api/user/plan response shape, as far as the client gates care.
 * The real payload (lib/plan.ts getPlanStatus()) has many more fields; gates
 * only read `needsDecision` / `needsReconcile`, so the rest is left open.
 */
export interface PlanStatusPayload {
  needsDecision?: boolean;
  needsReconcile?: boolean;
  [key: string]: unknown;
}

export type PlanStatusPhase = "loading" | "resolved" | "error";

export interface PlanStatusState {
  /** False when the provider skips the fetch; consumers must not wait on it. */
  enabled: boolean;
  phase: PlanStatusPhase;
  data: PlanStatusPayload | null;
  /** Re-run the fetch from scratch (fresh retry budget). */
  retry: () => void;
}

// Safe inert default for a gate rendered without a PlanStatusProvider
// ancestor (should never happen in production -- both gates are always
// nested under TrialGate's Provider) -- renders as a permanent spinner
// rather than crashing, mirroring the repo's ThemeContext default-value
// convention.
const IDLE_STATE: PlanStatusState = {
  enabled: true,
  phase: "loading",
  data: null,
  retry: () => {},
};

const PlanStatusContext = createContext<PlanStatusState>(IDLE_STATE);

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * The core fetch+retry hook, exported for direct unit testing (mirrors
 * lib/admin/use-admin-impersonation.ts's testing shape via renderHook).
 * Production code should use PlanStatusProvider / usePlanStatus below so the
 * fetch is shared across both gates instead of duplicated per hook instance.
 */
export function usePlanStatusFetch(enabled: boolean): Omit<PlanStatusState, "enabled"> {
  const [phase, setPhase] = useState<PlanStatusPhase>("loading");
  const [data, setData] = useState<PlanStatusPayload | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const pathname = usePathname();
  /**
   * First load, navigation, and the error-card "Try again" are hard: blank
   * the UI so gated content cannot flash. A focus/visibility recheck is
   * soft: keep the last good snapshot until a new one lands.
   *
   * An OS file picker blurs the window, then fires `focus` when it closes.
   * TrialGate unmounts its children whenever phase leaves "resolved", so a
   * hard reset there wipes the posting flow the moment a creator picks a
   * video.
   */
  const resetModeRef = useRef<"hard" | "soft">("hard");
  const lastGoodRef = useRef<PlanStatusPayload | null>(null);

  const retry = useCallback(() => {
    resetModeRef.current = "hard";
    lastGoodRef.current = null;
    setPhase("loading");
    setData(null);
    setRetryNonce((n) => n + 1);
  }, []);

  // Billing may have changed in another tab. Recheck when this tab becomes
  // active; cleanup still rejects stale replies. Do NOT hard-reset — that
  // unmounts in-progress composer state on every file picker.
  useEffect(() => {
    if (!enabled) return;
    const revalidate = () => {
      if (document.visibilityState !== "visible") return;
      resetModeRef.current = "soft";
      setRetryNonce((n) => n + 1);
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const hard = resetModeRef.current === "hard";
    resetModeRef.current = "hard";
    if (hard) {
      // Re-check from scratch on navigation / retry -- never leave a stale
      // "resolved" that could let gated content through after a failure.
      lastGoodRef.current = null;
      setPhase("loading");
      setData(null);
    }

    const keepLastGood = () => !hard && lastGoodRef.current !== null;

    const scheduleOrFail = (attempt: number, elapsedMs: number) => {
      if (cancelled) return;
      if (elapsedMs >= TOTAL_BUDGET_MS) {
        if (keepLastGood()) return;
        setPhase("error");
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
        const res = await fetch(PLAN_STATUS_PATH, { cache: "no-store" });
        if (!res.ok) {
          if (isRetryableStatus(res.status)) {
            scheduleOrFail(attempt, elapsedMs);
            return;
          }
          // Definitive non-2xx (401/403/404/etc.) -- no retry, immediate
          // fail-closed error exactly like today's un-retried behavior.
          if (cancelled) return;
          // A foreground recheck is advisory until it returns a new, valid
          // plan payload. The authenticated shell owns session expiry, and
          // API routes still enforce authorization. Do not destroy a mounted
          // composer because a returning tab saw one stale 401/403 response.
          if (keepLastGood()) return;
          lastGoodRef.current = null;
          setData(null);
          setPhase("error");
          return;
        }
        const json = (await res.json()) as PlanStatusPayload;
        if (cancelled) return;
        lastGoodRef.current = json;
        setData(json);
        setPhase("resolved");
      } catch {
        // Network error or JSON-parse failure -- treated as transient,
        // mirrors use-admin-impersonation's catch-all retry shape.
        scheduleOrFail(attempt, elapsedMs);
      }
    };

    void load(0, 0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled, pathname, retryNonce]);

  return { phase, data, retry };
}

/**
 * Runs the single shared fetch+retry cycle and provides it to descendants.
 * `enabled` lets a caller skip the fetch entirely (e.g. BRAND accounts, which
 * are never gated) without violating the Rules of Hooks.
 */
export function PlanStatusProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  const { phase, data, retry } = usePlanStatusFetch(enabled);
  const value = useMemo(
    () => ({ enabled, phase, data, retry }),
    [enabled, phase, data, retry],
  );
  return (
    <PlanStatusContext.Provider value={value}>
      {children}
    </PlanStatusContext.Provider>
  );
}

/** The shared hook both gates consume to read the single fetch result. */
export function usePlanStatus(): PlanStatusState {
  return useContext(PlanStatusContext);
}

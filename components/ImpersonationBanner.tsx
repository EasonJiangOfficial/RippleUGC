"use client";

/**
 * Persistent read-only "View as" banner.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx).
 * The impersonation cookie is httpOnly, so this client component cannot read it
 * directly — it fetches GET /api/community/impersonate/status to learn whether a
 * live session is in effect and the impersonated creator's display name.
 *
 * While impersonating, the middleware blocks every non-GET /api/ request (the
 * security boundary). This banner is the visible affordance: it shows
 * "Viewing as <name> — read-only — Exit" and exposes the read-only state to the
 * rest of the UI via `useImpersonation()` so action buttons can disable
 * themselves. The Exit button POSTs /api/community/impersonate/exit (the one
 * mutation allowed while impersonating) and returns the leader to their
 * community dashboard.
 *
 * See docs/plans/community-feature.md.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { Eye, LogOut } from "lucide-react";

interface ImpersonationStatus {
  impersonating: boolean;
  name: string | null;
  /** Leader's correct dashboard (community vs brand) — used as the exit
   *  fallback so a failed exit POST doesn't bounce them to the wrong surface. */
  home: string | null;
}

interface ImpersonationContextValue {
  /** True while a live read-only "View as" session is in effect. */
  readOnly: boolean;
  /** Display name of the member being viewed, when impersonating. */
  viewingName: string | null;
}

const ImpersonationContext = createContext<ImpersonationContextValue>({
  readOnly: false,
  viewingName: null,
});

/**
 * Read the read-only impersonation state. Mutating action buttons across the
 * creator UI can call this and disable themselves when `readOnly` is true.
 * Returns `{ readOnly: false }` outside the provider (safe default).
 */
export function useImpersonation(): ImpersonationContextValue {
  return useContext(ImpersonationContext);
}

const STATUS_PATH = "/api/community/impersonate/status";
const EXIT_PATH = "/api/community/impersonate/exit";
// Fallback when the exit response does not carry a `home` (e.g. network/parse
// failure). The exit route returns the leader's correct dashboard — /community/
// dashboard for a COMMUNITY leader, /brand/dashboard for a plain brand owner/
// manager — so brand impersonators are not bounced to the community surface.
const LEADER_HOME_FALLBACK = "/brand/dashboard";

/**
 * Provider + banner. Wraps the app shell children so descendants can consult
 * `useImpersonation()`, and renders the fixed banner when a session is live.
 */
export function ImpersonationBanner({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [status, setStatus] = useState<ImpersonationStatus>({
    impersonating: false,
    name: null,
    home: null,
  });
  const [exiting, setExiting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(STATUS_PATH, { cache: "no-store" });
      if (!res.ok) {
        setStatus({ impersonating: false, name: null, home: null });
        return;
      }
      const data = (await res.json()) as Partial<ImpersonationStatus>;
      setStatus({
        impersonating: data.impersonating === true,
        name: typeof data.name === "string" ? data.name : null,
        home: typeof data.home === "string" ? data.home : null,
      });
    } catch {
      // Network/parse failure → assume not impersonating (fail closed for UX;
      // the backend still enforces read-only regardless of this banner).
      setStatus({ impersonating: false, name: null, home: null });
    }
  }, []);

  // Re-check on mount and on every route change (entering /community/view/...
  // sets the cookie before navigating into the creator dashboard).
  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);

  const handleExit = useCallback(async () => {
    if (exiting) return;
    setExiting(true);
    // Prefer the leader's home learned from the status poll; the exit response
    // refines it, and only a total failure falls back to the brand default.
    let home = status.home ?? LEADER_HOME_FALLBACK;
    try {
      const res = await fetch(EXIT_PATH, { method: "POST" });
      // The exit route returns the leader's correct dashboard (community vs
      // brand) so we don't bounce a brand impersonator to the community surface.
      const data = (await res.json().catch(() => null)) as {
        home?: unknown;
      } | null;
      if (data && typeof data.home === "string") home = data.home;
    } catch {
      // Even on failure, navigate away; the cookie is cleared server-side and
      // a stale cookie simply yields no impersonation on the next read.
    } finally {
      // Full navigation so the now-cleared cookie is re-read by the server and
      // the leader lands back on their own dashboard.
      window.location.assign(home);
    }
  }, [exiting, status.home]);

  const value: ImpersonationContextValue = {
    readOnly: status.impersonating,
    viewingName: status.name,
  };

  return (
    <ImpersonationContext.Provider value={value}>
      {status.impersonating && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-3 border-b border-[color-mix(in_srgb,var(--warning-fill-label)_40%,transparent)] bg-[var(--warning-fill)] px-4 py-2 text-sm font-medium text-[var(--warning-fill-label)]"
        >
          <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">
            Viewing as{" "}
            <span className="font-semibold">
              {status.name ?? "member"}
            </span>{" "}
            (read-only)
          </span>
          <button
            type="button"
            onClick={handleExit}
            disabled={exiting}
            className="ml-2 inline-flex items-center gap-1.5 rounded-md bg-[var(--loud)] px-3 py-1 text-xs font-semibold text-[var(--loud-text)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            {exiting ? "Exiting…" : "Exit"}
          </button>
        </div>
      )}
      {children}
    </ImpersonationContext.Provider>
  );
}

"use client";

/**
 * Client-safe impersonation-status hook for the read-only "View as" surface.
 *
 * The `rc_impersonate` cookie is httpOnly, so client components cannot read the
 * impersonation state directly — they ask the server via
 * GET /api/community/impersonate/status (the same endpoint the
 * ImpersonationBanner polls). This hook wraps that fetch so any client guard or
 * nav (Sidebar, layout redirects) can branch on whether a live "View as"
 * session is in effect WITHOUT bouncing the leader off the creator pages.
 *
 * IMPORTANT — client-safe by construction. This module imports NOTHING from the
 * server side: no Prisma, no next-auth, and NOT the `@/lib/community` barrel
 * (which re-exports impersonation.ts/auth.ts and would drag Prisma/ioredis into
 * the browser bundle and break `next build`). It only fetches the status route.
 *
 * See docs/plans/navigable-impersonation.md.
 */
import { useEffect, useState } from "react";

const STATUS_PATH = "/api/community/impersonate/status";

export interface ImpersonationStatusState {
  /** True while a live read-only "View as" session is in effect. */
  impersonating: boolean;
  /** Impersonated creator's user id, or null when not impersonating. */
  creatorId: string | null;
  /** Impersonated creator's display name, or null. */
  name: string | null;
  /** True until the first status fetch resolves (avoids guard flicker). */
  loading: boolean;
}

const INITIAL: ImpersonationStatusState = {
  impersonating: false,
  creatorId: null,
  name: null,
  loading: true,
};

/**
 * Fetch the read-only impersonation status once on mount.
 *
 * Returns `{ impersonating, creatorId, name, loading }`. On network/parse
 * failure it resolves to "not impersonating" (the backend still enforces
 * read-only regardless of this hook — failing open here only affects nav/UX,
 * never the security boundary).
 */
export function useImpersonationStatus(): ImpersonationStatusState {
  const [state, setState] = useState<ImpersonationStatusState>(INITIAL);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(STATUS_PATH, { cache: "no-store" });
        if (!res.ok) {
          if (!cancelled) setState({ ...INITIAL, loading: false });
          return;
        }
        const data = (await res.json()) as {
          impersonating?: unknown;
          creatorId?: unknown;
          name?: unknown;
        };
        if (cancelled) return;
        setState({
          impersonating: data.impersonating === true,
          creatorId: typeof data.creatorId === "string" ? data.creatorId : null,
          name: typeof data.name === "string" ? data.name : null,
          loading: false,
        });
      } catch {
        if (!cancelled) setState({ ...INITIAL, loading: false });
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

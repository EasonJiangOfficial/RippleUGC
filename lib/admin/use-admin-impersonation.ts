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
 * reaches the handler — treated as "not impersonating" (fail closed for UX;
 * the server guards enforce the trust model regardless of this hook).
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const STATUS_PATH = "/api/admin/impersonate/status";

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

export interface AdminImpersonationStatusState {
  /** True while a live admin act-as session is in effect. */
  impersonating: boolean;
  /** The TARGET account's identity, or null when not impersonating. */
  target: AdminImpersonationTarget | null;
  /** True until the first status fetch resolves (avoids guard flicker). */
  loading: boolean;
}

const INITIAL: AdminImpersonationStatusState = {
  impersonating: false,
  target: null,
  loading: true,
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
 * keying on the pathname keeps the state fresh, mirroring
 * useImpersonationStatus). On network/parse failure it resolves to "not
 * impersonating" — UX only, never the security boundary.
 */
export function useAdminImpersonationStatus(): AdminImpersonationStatusState {
  const [state, setState] = useState<AdminImpersonationStatusState>(INITIAL);
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    // A failed/non-OK status fetch is UNKNOWN, not "not impersonating": a
    // live act-as cookie may still validate server-side, so concluding false
    // here would let the layout redirects run as the real admin while every
    // API call still acts as the target (split-brain). Retry with backoff
    // while holding `loading: true` (the layouts' wait posture — they skip
    // redirects until the status resolves); only after the retries are
    // exhausted fail open, matching the community hook's documented posture.
    const MAX_ATTEMPTS = 4;
    const retryDelayMs = (attempt: number) => 500 * 2 ** attempt;

    const load = async (attempt: number) => {
      const unknown = () => {
        if (cancelled) return;
        if (attempt + 1 < MAX_ATTEMPTS) {
          retryTimer = setTimeout(
            () => void load(attempt + 1),
            retryDelayMs(attempt),
          );
        } else {
          setState({ ...INITIAL, loading: false });
        }
      };
      try {
        const res = await fetch(STATUS_PATH, { cache: "no-store" });
        if (!res.ok) {
          unknown();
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
        });
      } catch {
        unknown();
      }
    };

    void load(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [pathname]);

  return state;
}

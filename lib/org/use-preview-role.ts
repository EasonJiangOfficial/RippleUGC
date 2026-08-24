"use client";

/**
 * Client-safe status hook for the read-only "Preview as a team-member role"
 * session.
 *
 * The `rc_preview_role` cookie is httpOnly, so a client guard cannot read the
 * preview state directly — it asks the server via
 * GET /api/org/preview-role/status (the SAME endpoint PreviewRoleBanner polls;
 * no new endpoint, no second source of truth).
 *
 * Why a guard needs it: the /editor and /va route-group layouts admit a session
 * on `sessionIsEditor` / `sessionIsVa` (a JWT claim the previewing OWNER does
 * not carry) or a confirmed admin act-as. An owner previewing a seat has
 * neither, so the layout redirected them to /dashboard the moment middleware
 * let them through — the preview would start, the banner would appear, and the
 * workspace would never render.
 *
 * THREE-VALUED, mirroring `useAdminImpersonationStatus`, and for the same
 * reason: a guard must tell "the server confirmed you are NOT previewing"
 * (bouncing is safe) apart from "we could not reach the server" (bouncing there
 * blanks the workspace on a cold-start blip). Access is granted ONLY on a
 * confirmed `previewing: true`; "loading"/"error" NEVER coerce to a definitive
 * false, and never to a true either.
 *
 * Client-safe by construction: imports nothing server-side (no Prisma, no
 * next-auth) — it only fetches the status route.
 */
import { useCallback, useEffect, useState } from "react";

const STATUS_PATH = "/api/org/preview-role/status";

/**
 * - "loading": first resolution still pending.
 * - "previewing": the server CONFIRMED a live preview (200, `previewing: true`).
 * - "not-previewing": the server CONFIRMED no preview (200, `previewing: false`).
 * - "error": network / non-2xx / parse failure. NOT a definitive answer.
 */
export type PreviewRolePhase =
  | "loading"
  | "previewing"
  | "not-previewing"
  | "error";

export interface PreviewRoleStatusState {
  /** True ONLY on a CONFIRMED live preview. */
  previewing: boolean;
  /** The previewed seat's role ("EDITOR" | "HEAD_EDITOR" | "VA" | "MANAGER"). */
  role: string | null;
  status: PreviewRolePhase;
  retry: () => void;
}

interface CoreState {
  previewing: boolean;
  role: string | null;
  status: PreviewRolePhase;
}

const INITIAL: CoreState = {
  previewing: false,
  role: null,
  status: "loading",
};

export function usePreviewRoleStatus(): PreviewRoleStatusState {
  const [state, setState] = useState<CoreState>(INITIAL);
  const [reloadTick, setReloadTick] = useState(0);

  const retry = useCallback(() => {
    setState(INITIAL);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(STATUS_PATH, { cache: "no-store" });
        if (!res.ok) {
          if (cancelled) return;
          // The route answers 200 for every reachable case (including "no
          // cookie"), so a non-2xx is a transport problem, never a definitive
          // "not previewing".
          setState({ previewing: false, role: null, status: "error" });
          return;
        }
        const data = (await res.json()) as {
          previewing?: unknown;
          role?: unknown;
        };
        if (cancelled) return;
        const previewing = data.previewing === true;
        setState({
          previewing,
          role: previewing && typeof data.role === "string" ? data.role : null,
          status: previewing ? "previewing" : "not-previewing",
        });
      } catch {
        if (cancelled) return;
        setState({ previewing: false, role: null, status: "error" });
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
    // Mount + explicit retry only. A preview always begins with a FULL
    // navigation (`window.location.assign`, OrgTeamCard), so the guard
    // remounts and re-asks — no pathname keying, and no dependency on
    // `usePathname` (which every consumer's tests would then have to mock).
  }, [reloadTick]);

  return { ...state, retry };
}

/** True when a CONFIRMED preview is for one of `roles`. */
export function isPreviewingRole(
  state: PreviewRoleStatusState,
  roles: readonly string[],
): boolean {
  return state.status === "previewing" && roles.includes(state.role ?? "");
}

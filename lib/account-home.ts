/**
 * Deterministic post-login home path for a session user.
 *
 * THE landing rule — applied at sign-in (app/login/page.tsx) and when an
 * admin starts "Log in as" (lib/admin/impersonation.ts). Order matters:
 * org-account BRAND users first, then team-staff EDITOR/VA seats, then
 * coaching-only accounts, else the creator dashboard.
 *
 * Client-safe: pure functions, no server imports.
 */
import {
  resolveHomeWorkspace,
  workspaceDashboard,
  type WorkspaceMembership,
} from "@/lib/team/workspace";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { safeInternalPath } from "@/lib/safe-redirect";

/** Minimal session-user shape for home resolution. */
export interface AccountHomeUser {
  role?: string;
  orgType?: string | null;
  isCoachingAccount?: boolean;
  teamMemberships?: WorkspaceMembership[];
}

/**
 * Resolve the natural home path for a user after sign-in or admin act-as.
 */
export function resolveAccountHomePath(user: AccountHomeUser): string {
  if (user.role === "BRAND") {
    return user.orgType === "COMMUNITY"
      ? "/community/dashboard"
      : "/brand/dashboard";
  }

  if (sessionIsEditor(user)) {
    return "/editor/dashboard";
  }

  if (sessionIsVa(user)) {
    return "/va/dashboard";
  }

  const homeKind = resolveHomeWorkspace(user.teamMemberships ?? []);
  if (user.isCoachingAccount && homeKind) {
    return workspaceDashboard(homeKind);
  }

  // Creators land on Auto Poster (owner directive) — Analytics (/dashboard)
  // moved to second position in the nav.
  return "/posts/create";
}

/**
 * Resolve the destination for an ALREADY-ESTABLISHED session — the ONE rule
 * shared by:
 *  - app/login/page.tsx's post-credential-sign-in redirect (once the BRAND
 *    signout bounce, which is specific to the credential flow, has been
 *    ruled out — see that file), and
 *  - the already-signed-in guard in middleware.ts that sends a visitor with
 *    a valid session on /login or /login/brand straight past the form.
 *
 * ONE function so the two destinations can never drift apart (a session that
 * counts as "signed in" for the guard must land in exactly the same place a
 * fresh sign-in would have sent it).
 *
 * Order mirrors the original inline logic in app/login/page.tsx: VA/editor
 * land unconditionally on their bare workspace root — a deep-link
 * `callbackUrl` into a creator/brand page would just be bounced back there by
 * the role-confinement middleware anyway, so this skips the extra hop.
 * Everyone else honors an explicit `callbackUrl` over the account-home
 * default (note: an explicit-but-INVALID callbackUrl still takes the
 * `/posts/create` fallback over a coaching account's workspace home — that
 * quirk is preserved verbatim from the original logic, not introduced here).
 */
export function resolveLoginRedirect(
  user: AccountHomeUser | undefined,
  rawCallbackUrl: string | null | undefined,
): string {
  if (sessionIsVa(user)) return "/va";
  if (sessionIsEditor(user)) return "/editor";

  const callbackUrl = safeInternalPath(rawCallbackUrl, "/posts/create");
  const homeKind = resolveHomeWorkspace(user?.teamMemberships ?? []);
  const coachHome =
    user?.isCoachingAccount && homeKind ? workspaceDashboard(homeKind) : null;

  return rawCallbackUrl ? callbackUrl : (coachHome ?? resolveAccountHomePath(user ?? {}));
}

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

  // Creators land on Auto Posting (owner directive) — Analytics (/dashboard)
  // moved to second position in the nav.
  return "/posts/create";
}

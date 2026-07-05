/**
 * Client-safe routing helpers for admin "Log in as" (full act-as) sessions.
 *
 * While impersonating, the NextAuth JWT still belongs to the REAL admin, so
 * client guards must consult the TARGET identity from the status endpoint —
 * not session.user — to land on the correct workspace surface.
 */
import {
  resolveAccountHomePath,
  type AccountHomeUser,
} from "@/lib/account-home";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";

/**
 * When an admin is acting as a target account, return the path they should be
 * on for the current pathname, or null when already on the right surface.
 */
export function adminActAsWorkspaceRedirect(
  pathname: string,
  target: AccountHomeUser,
): string | null {
  const home = resolveAccountHomePath(target);

  if (sessionIsEditor(target)) {
    return pathname.startsWith("/editor") ? null : home;
  }

  if (sessionIsVa(target)) {
    return pathname.startsWith("/va") ? null : home;
  }

  if (target.role === "BRAND") {
    const prefix =
      target.orgType === "COMMUNITY" ? "/community" : "/brand";
    return pathname.startsWith(prefix) ? null : home;
  }

  // Creator / student targets must not browse staff-only surfaces.
  if (pathname.startsWith("/editor") || pathname.startsWith("/va")) {
    return home;
  }

  return null;
}

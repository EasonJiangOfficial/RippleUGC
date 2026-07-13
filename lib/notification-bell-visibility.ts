/**
 * Pure predicate for the global notification-bell gate
 * (components/layout/GlobalNotificationBell.tsx, mounted by AppLayout).
 *
 * `showNotificationBell` only exists as a claim on role=BRAND (org OWNER)
 * sessions — it is propagated onto the JWT/session in lib/auth.ts exactly
 * like `orgType`, refreshed on the same ~5-min re-check. Every other
 * session (creators, admins, team members reading their OWN row instead of
 * the org's, and any session whose JWT predates this claim) carries no
 * claim at all — `undefined` — which MUST read as "show" (default-on,
 * preserves current behavior). Only an explicit `false` hides the bell.
 *
 * Extracted as a pure function (mirrors lib/route-classification.ts and
 * lib/auth.ts's shouldRefreshRole) so the gate is unit-testable without
 * rendering the full authenticated AppLayout shell.
 */
export interface BellVisibilitySession {
  user?: {
    showNotificationBell?: boolean;
  } | null;
}

export function shouldShowNotificationBell(
  session: BellVisibilitySession | null | undefined,
): boolean {
  return session?.user?.showNotificationBell !== false;
}

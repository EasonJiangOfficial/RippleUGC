/**
 * Pure helper: choose the name shown in the dashboard greeting.
 *
 * While a community/brand LEADER is doing a read-only "View as" of a creator,
 * the dashboard greeting must show the IMPERSONATED CREATOR's name — not the
 * leader's/brand's (which would read "Good morning, Creator Catalyst"). This
 * mirrors how the Sidebar swaps its profile name/avatar via the same
 * impersonation status hook (`useImpersonationStatus`).
 *
 * Extracted into its own module so it is trivially unit-testable in the fast
 * `node` env without importing the heavy dashboard client page (framer-motion,
 * recharts, next-auth). No client-only imports here — safe to import anywhere.
 *
 * Falls back to "Creator" so the greeting never renders empty.
 */
export function resolveGreetingName(
  impersonating: boolean,
  impersonatedName: string | null,
  sessionName: string | null | undefined,
): string {
  if (impersonating) return impersonatedName || "Creator";
  return sessionName || "Creator";
}

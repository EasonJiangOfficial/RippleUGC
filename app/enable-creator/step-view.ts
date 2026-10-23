/**
 * The enable-creator bridge's panel decision, pure and unit-testable.
 *
 * ═══ WHY THIS IS NOT IN page.tsx ═══════════════════════════════════════════
 * It used to be, exported so `__tests__/page.test.tsx` could import it. But a
 * Next App Router page module may only export `default` plus the framework's
 * own fixed set, so the extra export failed the generated dev type file:
 *
 *   .next/dev/types/app/enable-creator/page.ts(14,13): error TS2344
 *   ... does not satisfy the constraint '{ [x: string]: never; }'
 *
 * That does not break `next build` (the assertion is only emitted into
 * `.next/dev/types/**`), but it DOES break `npx tsc --noEmit` the moment a dev
 * server compiles this page — so the local gate went red or green depending on
 * which pages someone had visited. Moving the function into a sibling module
 * keeps it importable by both the page and its test while leaving the page's
 * export surface exactly what Next permits.
 *
 * See app/__tests__/page-module-export-surface.test.ts, which fails if any page
 * module regrows a named export.
 */

/** Minimal session-user shape this step reads. */
export interface EnableStepUser {
  role?: string;
  adminRole?: string;
  isCreatorEnabled?: boolean;
}

export type EnableStepView =
  | "admin"
  | "va-ineligible"
  | "already-creator"
  | "already-enabled"
  | "enable";

/**
 * Which panel to show for an AUTHENTICATED session. Order is adversarial: ADMIN
 * and the dedicated VA role are decided BEFORE the enable CTA so neither is ever
 * offered (or flipped into) a creator account by this bridge.
 */
export function resolveEnableStepView(
  user: EnableStepUser | undefined,
): EnableStepView {
  if (user?.adminRole === "ADMIN") return "admin";
  if (user?.role === "VA") return "va-ineligible";
  if (user?.role === "CREATOR") return "already-creator";
  if (user?.role === "BRAND" && user.isCreatorEnabled === true)
    return "already-enabled";
  // role === "BRAND" && !isCreatorEnabled — the main bridge case. Any other
  // unexpected role also lands here and simply attempts the self-scoped enable
  // (the endpoint is the real authority; a non-brand/creator session it can't
  // meaningfully enable still only ever touches its OWN row).
  return "enable";
}

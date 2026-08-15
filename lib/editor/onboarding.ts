/**
 * lib/editor/onboarding.ts — server-side loader for the editor onboarding
 * roadmap (Prisma + the Discord payout gate; see the shared module for the
 * pure builder and the completion predicate).
 *
 * ═══ THE CLAIM GATE, ON OR OFF IN ONE PLACE ═════════════════════════════════
 * Owner, verbatim (2026-08-14): *"and if the editor isnt onboarded they
 * shouldnt be able to access the pages, they should be locked"* — and, in the
 * same round, listing Discord + PayPal + the signed tax form as what comes
 * "before they're able to accept jobs". `lib/editor/requests.ts`'s
 * `claimEditRequest` reads this flag; the roadmap card and `app/editor/layout.tsx`
 * read `isEditorOnboardingComplete` directly. ONE switch, so a future decision
 * to relax the claim gate (while keeping the roadmap itself) is one line, not
 * a hunt through three files.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { assertEditorPayoutAllowed } from "@/lib/discord/payout-gate";
import { getEditorPayoutAccountView } from "./payout-account";
import { getEditorTaxFormStatus } from "./tax-form";
import {
  buildEditorOnboardingRoadmap,
  type EditorOnboardingRoadmap,
} from "./onboarding-roadmap-shared";

export * from "./onboarding-roadmap-shared";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/** See the module docblock. Flip to `false` to make onboarding informational
 *  only (still shown, still tracked) without touching either call site. */
export const EDITOR_ONBOARDING_BLOCKS_CLAIMING = true;

/**
 * Load one editor's onboarding roadmap. Read-only, scoped to their OWN rows —
 * the same three reads `getEditorWithdrawalSummary` composes (destination,
 * tax, discord), so the two surfaces can never disagree about what "done"
 * means for any one of the three steps.
 */
export async function getEditorOnboardingRoadmap(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorOnboardingRoadmap> {
  const [destination, tax, discord] = await Promise.all([
    getEditorPayoutAccountView(editorUserId, client),
    getEditorTaxFormStatus(editorUserId, client),
    // Same reasoning as `getEditorWithdrawalSummary`: never throws (see
    // `assertEditorPayoutAllowed`), so it cannot turn a roadmap read into a
    // 500, and it is memoised per-process so repeated page loads make one
    // Discord call, not one each.
    assertEditorPayoutAllowed(editorUserId),
  ]);

  return buildEditorOnboardingRoadmap({
    discord,
    hasDestination: destination.configured,
    paypalEmailMasked: destination.paypalEmailMasked,
    usPerson: tax.usPerson,
    hasTaxForm: tax.filed !== null,
    taxSatisfied: tax.satisfied,
  });
}

/** One honest sentence naming what's still outstanding. Used by the claim
 *  gate's refusal message — never a bare "not onboarded". */
export function editorOnboardingRefusalMessage(
  roadmap: EditorOnboardingRoadmap,
): string {
  if (roadmap.nextStep) {
    return (
      `Finish onboarding before you can accept jobs: ${roadmap.nextStep.title}. ` +
      `See your onboarding checklist for details.`
    );
  }
  return "Finish onboarding before you can accept jobs.";
}

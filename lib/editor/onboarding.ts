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
import {
  assertEditorPayoutAllowed,
  type EditorPayoutDiscordGate,
} from "@/lib/discord/payout-gate";
import { discordJoinBlocks } from "@/lib/discord/creator-join-gate";
import { getEditorPayoutAccountView } from "./payout-account";
import { getEditorTaxFormStatus } from "./tax-form";
import {
  buildEditorOnboardingRoadmap,
  type EditorDiscordRequirement,
  type EditorOnboardingRoadmap,
} from "./onboarding-roadmap-shared";

export * from "./onboarding-roadmap-shared";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/** See the module docblock. Flip to `false` to make onboarding informational
 *  only (still shown, still tracked) without touching either call site. */
export const EDITOR_ONBOARDING_BLOCKS_CLAIMING = true;

/**
 * ⛳ THE ONE DISCORD VERDICT, FOR EVERY EDITOR SURFACE.
 *
 * Read by the onboarding roadmap (what the editor is TOLD they must do) AND by
 * `lib/editor/withdrawal.ts` (what they must have done to be PAID). Sharing the
 * FUNCTION, not a comment, is the point: on 2026-08-15 the two disagreed and an
 * editor could onboard successfully, claim work, deliver it, earn — and then be
 * refused their money with `NO_DISCORD`. A requirement for getting paid has to
 * be enforced BEFORE the work, or it is a trap.
 *
 * It does NOT re-derive the definitive/indeterminate split: it asks
 * `discordJoinBlocks`, the same predicate the creator roadmap and the
 * auto-editing gate ask. There is one answer to "which Discord failures are
 * real" in this repo and this is not a second copy of it.
 *
 * ⚠️ WHAT EACH SURFACE DOES WITH THE VERDICT DIFFERS, ON PURPOSE:
 *   met / not_required → work allowed, money allowed.
 *   unmet             → work blocked, money blocked. A real answer about them.
 *   indeterminate     → WORK ALLOWED (an outage must not stop anyone earning),
 *                       MONEY BLOCKED (cash does not move on a guess) — but
 *                       under its own honest refusal, never `NO_DISCORD`.
 */
export function editorDiscordRequirement(
  gate: Pick<EditorPayoutDiscordGate, "allowed" | "reason">,
): EditorDiscordRequirement {
  if (gate.allowed) return "met";
  // No bot token / no guild id ⇒ there is no requirement on this deployment.
  // The roadmap skips the step, so the payout gate must not enforce it either.
  if (gate.reason === "not_configured") return "not_required";
  return discordJoinBlocks(gate) ? "unmet" : "indeterminate";
}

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
    discordRequirement: editorDiscordRequirement(discord),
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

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
import {
  isProdLikeDiscordRuntime,
  missingDiscordMembershipEnvVars,
} from "@/lib/discord/community-config";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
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
 *
 * ⛔ `not_configured` IS `indeterminate`, NOT `not_required` (owner, 2026-08-29).
 *
 * It used to answer `not_required`, which means MONEY ALLOWED, on the reasoning
 * that a deployment with no bot token has no requirement to enforce. That
 * reasoning has one fatal step: it lets a MISCONFIGURATION silently waive the
 * owner's payout rule for every editor, and says so nowhere. Production ran in
 * exactly that state — every Discord env var was an 11-character placeholder
 * until 2026-08-29 — so the rule the owner asked for (2026-08-14: *"only if
 * theyre on the discord they should be able to be paid out"*) applied to
 * nobody, and the roadmap, the payout and the screen all looked correct.
 *
 * The distinction the old code drew is not one WE CAN MAKE FROM HERE. "There is
 * no Discord to join" and "we forgot to configure the Discord we do have" are
 * the same env-var reading. Only one of them is safe to pay out on, so the
 * honest verdict is the one that already exists for exactly this shape:
 * indeterminate. Work keeps flowing, cash does not move on a guess, and the
 * editor is told WE cannot verify rather than being accused of not joining.
 *
 * It is also the one gate answer that never fixes itself, so it is the one that
 * has to shout — see `noteEditorDiscordGateConfig` below.
 */
export function editorDiscordRequirement(
  gate: Pick<EditorPayoutDiscordGate, "allowed" | "reason">,
): EditorDiscordRequirement {
  if (gate.allowed) return "met";
  return discordJoinBlocks(gate) ? "unmet" : "indeterminate";
}

/**
 * ⛳ THE MISCONFIGURATION HAS TO BE LOUD, OR IT COMES BACK.
 *
 * The waiver above survived because it was INVISIBLE: the payout went through,
 * the roadmap skipped the step, the screen looked fine, and no line anywhere
 * said the owner's rule was switched off. Refusing the withdrawal fixes the
 * money; it does not fix the silence — it just moves the silence onto the
 * editor, who now cannot be paid for a reason nobody on our side is told about.
 *
 * So `not_configured` files an OPERATOR incident, on the same
 * `recordAlert`/`resolveAlert` pair every other operator fault in this codebase
 * uses (see worker/discord-member-provision.ts).
 *
 * ⚠️ ONE INCIDENT, NOT ONE PER EDITOR PER PAGE LOAD. This is called from a read
 * path, so the anti-spam is load-bearing and it is entirely borrowed:
 *   · `recordAlert` fingerprints on source+code with NO entity pointer, so every
 *     editor and every request collapse into ONE row with an occurrence count,
 *     and it is distributed-throttled on top of that;
 *   · the resolve is `resolveAlert`, called directly rather than through
 *     `noteAlertRecovery`, because this path POSITIVELY RE-EVALUATES the
 *     condition — it has just read the live config answer — which is the case
 *     lib/alerts/recovery.ts explicitly reserves for a direct resolve. Fixing
 *     the env closes the incident on the next editor page load, not an hour
 *     later, and a reopen is automatic if it regresses.
 *
 * ⚠️ PROD-LIKE ONLY, exactly like `shouldAlertOnStop`. Discord env is absent BY
 * DESIGN on a laptop, in CI and on a Vercel preview; alerting there is the noise
 * that trains everyone to ignore the alert that matters.
 *
 * Never throws (neither helper does), so it can only add visibility.
 */
export async function noteEditorDiscordGateConfig(
  gate: Pick<EditorPayoutDiscordGate, "reason">,
  prodLike: boolean = isProdLikeDiscordRuntime(),
): Promise<void> {
  if (!prodLike) return;
  if (gate.reason !== "not_configured") {
    // Any other answer proves the membership check is configured and running.
    await resolveAlert({
      source: ALERT_SOURCES.EDITOR_PAYOUT_DISCORD_GATE,
      code: ALERT_CODES.EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED,
      resolvedBy: "auto/discord-membership-configured",
    });
    return;
  }
  const missing = missingDiscordMembershipEnvVars();
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.EDITOR_PAYOUT_DISCORD_GATE,
    code: ALERT_CODES.EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED,
    message:
      "Editor payouts are BLOCKED: the Discord membership check is not " +
      "configured, so no editor can be paid until it is. Missing: " +
      (missing.length > 0 ? missing.join(", ") : "unknown"),
    context: { missingEnvVars: missing },
  });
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

  // Both surfaces that read the gate raise the operator incident, so an editor
  // who only ever opens the onboarding page still makes the fault visible.
  await noteEditorDiscordGateConfig(discord);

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

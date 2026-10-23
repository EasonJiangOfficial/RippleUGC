/**
 * editing-assignment-09 (SERIOUS) — an APPROVED editor who finished all three
 * onboarding steps but never pressed the acknowledgement was admitted to the
 * workspace by the layout and refused by every editor API.
 *
 * The layout's lock read the ROADMAP (`isEditorOnboardingComplete`) while
 * `requireEditor` reads the ACKNOWLEDGEMENT (`editorOnboardingBlocks`,
 * lib/editor/auth.ts). Lane screenshots shot-E3unack-dashboard.png ("Dashboard
 * failed (403)") and shot-E3unack-marketplace.png ("Could not load the
 * marketplace…" beside a fabricated "6 OF 6 ACTIVE JOBS" strip from the
 * board's at-capacity fallback, components/editor/EditorMarketplaceBoard.tsx:
 * 733/1082/1469) — nothing on screen said "press confirm on
 * /editor/onboarding".
 *
 * ═══ MOVED TO THE RULING (fix lane C8) ═════════════════════════════════════
 * ⚠️ THIS FILE ORIGINALLY ASSERTED `editorOnboardingBlocks(...) === false` —
 * i.e. it proposed reconciling the two predicates by making `requireEditor`
 * STOP reading the acknowledgement. That direction was rejected, and the
 * assertion is restated below rather than deleted, so the reasoning survives:
 *
 *   The acknowledgement is a read-and-confirm brief the editor owes before
 *   their first job. `completeEditorOnboarding` is, verbatim,
 *   *"the one write that clears the gate in `requireEditor`"*
 *   (lib/editor/provisioning.ts), and `setEditorOnboardingDismissed`'s
 *   docblock beside it states the two-fact design outright:
 *   *"`onboardingCompletedAt` stays the truth for the acknowledged brief, and
 *   the roadmap's Discord / PayPal / tax steps stay live predicates."*
 *   Making the two agree by deleting one of them removes a real gate; making
 *   the LAYOUT ask both removes only the trap. Conjunction admits strictly
 *   fewer people and loses nothing, and the bounce lands on the very page the
 *   confirm button is on.
 *
 * So the fix is `editorWorkspaceOnboarded` — ONE predicate, the conjunction —
 * read by the layout lock, with `GET /api/editor/onboarding` serving
 * `acknowledged` computed from the gate's OWN `editorOnboardingBlocks` rather
 * than a second copy of it. The behavioural half of this is pinned in the main
 * suite by app/editor/__tests__/layout-onboarding-nudge.component.test.tsx.
 */
import { describe, expect, it } from "vitest";
import { editorOnboardingBlocks } from "@/lib/editor/auth";
import {
  buildEditorOnboardingRoadmap,
  editorWorkspaceOnboarded,
  isEditorOnboardingComplete,
} from "@/lib/editor/onboarding-roadmap-shared";

const ALL_STEPS_DONE = buildEditorOnboardingRoadmap({
  discord: { allowed: true, reason: "member" } as never,
  discordRequirement: "met",
  hasDestination: true,
  paypalEmailMasked: "e***@x",
  usPerson: true,
  hasTaxForm: true,
  taxSatisfied: true,
} as never);

const UNACKNOWLEDGED = { status: "APPROVED", onboardingCompletedAt: null };

describe("editing-assignment-09: the layout no longer admits an editor every API 403s", () => {
  it("the two facts are still SEPARATE — the steps do not imply the brief", () => {
    // Unchanged from the original finding: this disagreement is real and is
    // the design (see the ruling above). It is the LOCK that had to stop
    // reading only half of it.
    expect(isEditorOnboardingComplete(ALL_STEPS_DONE)).toBe(true);
    expect(editorOnboardingBlocks(UNACKNOWLEDGED)).toBe(true);
  });

  it("the workspace predicate refuses the editor requireEditor refuses", () => {
    const acknowledged = !editorOnboardingBlocks(UNACKNOWLEDGED);
    expect(
      editorWorkspaceOnboarded({ ...ALL_STEPS_DONE, acknowledged }),
    ).toBe(false);
  });

  it("and still admits an editor who did the steps AND pressed confirm", () => {
    const acknowledged = !editorOnboardingBlocks({
      status: "APPROVED",
      onboardingCompletedAt: new Date("2026-09-01T00:00:00Z"),
    });
    expect(
      editorWorkspaceOnboarded({ ...ALL_STEPS_DONE, acknowledged }),
    ).toBe(true);
  });

  it("an editor seated the old way (no profile) is acknowledged by definition", () => {
    // The rule `editorOnboardingBlocks` exists for: "no row" means "seated
    // before this table existed", never "has not onboarded". Inverting it is
    // how the feature locks out the entire existing roster on deploy — and the
    // conjunction must not reintroduce that.
    const acknowledged = !editorOnboardingBlocks(null);
    expect(acknowledged).toBe(true);
    expect(
      editorWorkspaceOnboarded({ ...ALL_STEPS_DONE, acknowledged }),
    ).toBe(true);
  });
});

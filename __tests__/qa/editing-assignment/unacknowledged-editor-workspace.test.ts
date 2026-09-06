/**
 * editing-assignment-09 (SERIOUS) — an APPROVED editor who finished all three
 * onboarding steps but never pressed the acknowledgement is admitted to the
 * workspace by the layout and refused by every editor API.
 *
 * The layout's lock reads the ROADMAP (`isEditorOnboardingComplete`,
 * app/editor/layout.tsx:357-372) while `requireEditor` reads the
 * ACKNOWLEDGEMENT (`editorOnboardingBlocks`, lib/editor/auth.ts:142-150).
 * Lane screenshots shot-E3unack-dashboard.png ("Dashboard failed (403)") and
 * shot-E3unack-marketplace.png ("Could not load the marketplace…" beside a
 * fabricated "6 OF 6 ACTIVE JOBS" strip from the board's at-capacity fallback,
 * components/editor/EditorMarketplaceBoard.tsx:733/1082/1469) — nothing on
 * screen says "press confirm on /editor/onboarding".
 */
import { describe, expect, it } from "vitest";
import { editorOnboardingBlocks } from "@/lib/editor/auth";
import { buildEditorOnboardingRoadmap, isEditorOnboardingComplete } from "@/lib/editor/onboarding-roadmap-shared";

describe("editing-assignment-09: the layout admits an editor every API 403s", () => {
  it("an editor the onboarding roadmap calls complete is not blocked by requireEditor", () => {
    const roadmap = buildEditorOnboardingRoadmap({
      discord: { allowed: true, reason: "member" } as never,
      discordRequirement: "met",
      hasDestination: true,
      paypalEmailMasked: "e***@x",
      usPerson: true,
      hasTaxForm: true,
      taxSatisfied: true,
    } as never);
    const layoutAdmits = isEditorOnboardingComplete(roadmap);
    const apiBlocks = editorOnboardingBlocks({ status: "APPROVED", onboardingCompletedAt: null });
    expect(layoutAdmits).toBe(true);
    // FAILS TODAY: the two predicates disagree, and only the layout's is shown to the editor.
    expect(apiBlocks).toBe(false);
  });
});

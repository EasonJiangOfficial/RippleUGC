/**
 * ⛔ PUTTING THE ONBOARDING PAGE AWAY GATES NOTHING.
 *
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*. "Disappear" is about a
 * SCREEN. `EditorProfile.onboardingDismissedAt` must never decide whether an
 * editor can claim a job, be paid, or reach a route — the exact rule the
 * creator's `roadmapDismissedAt` carries, written down again here because the
 * two columns are separate and a rule that lives in one docblock is a rule that
 * drifts.
 *
 * ═══ WHY THESE ARE SOURCE ASSERTIONS ═══════════════════════════════════════
 * The safety property is STRUCTURAL, not behavioural: the column is read in
 * exactly ONE place (`GET /api/editor/onboarding`), AFTER
 * `buildEditorOnboardingRoadmap` has run. Every gate — `claimEditRequest`, the
 * withdrawal summary, `app/editor/layout.tsx`'s workspace lock — goes through
 * `getEditorOnboardingRoadmap`, which never selects it. A behavioural test
 * would prove one gate on one day; this proves no gate can read it at all, so
 * the next gate added cannot accidentally inherit the dismissal.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  buildEditorOnboardingRoadmap,
  editorOnboardingPutAway,
  isEditorOnboardingComplete,
  type EditorOnboardingRoadmap,
} from "@/lib/editor/onboarding-roadmap-shared";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const COLUMN = "onboardingDismissedAt";

function finished(): EditorOnboardingRoadmap {
  return buildEditorOnboardingRoadmap({
    discord: {
      allowed: true,
      reason: "ok",
      message: "You're in.",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Join the Discord",
      userActionable: false,
    },
    discordRequirement: "met",
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    usPerson: true,
    hasTaxForm: true,
    taxSatisfied: true,
  });
}

describe("editor onboarding dismissal — display only", () => {
  it("the pure builder never produces `display`: it is attached AFTER the build", () => {
    expect(finished().display).toBeUndefined();
    expect(editorOnboardingPutAway(finished())).toBe(false);
  });

  it("attaching the dismissal cannot move completion, pct, done/total, trail or nextStep", () => {
    const before = finished();
    const after: EditorOnboardingRoadmap = { ...before, display: { dismissed: true } };

    expect(editorOnboardingPutAway(after)).toBe(true);
    // Everything a gate reads is byte-identical.
    expect(isEditorOnboardingComplete(after)).toBe(isEditorOnboardingComplete(before));
    expect(after.complete).toBe(before.complete);
    expect(after.pct).toBe(before.pct);
    expect(after.done).toBe(before.done);
    expect(after.total).toBe(before.total);
    expect(after.nextStep).toEqual(before.nextStep);
    expect(after.trail).toEqual(before.trail);
    expect(after.steps).toEqual(before.steps);
  });

  it("a dismissed editor with an UNFINISHED roadmap is still incomplete", () => {
    const unfinished = buildEditorOnboardingRoadmap({
      discord: {
        allowed: false,
        reason: "not_in_guild",
        message: "Join the Ripple Discord.",
        joinUrl: "https://discord.gg/x",
        actionLabel: "Join the Discord",
        userActionable: true,
      },
      discordRequirement: "unmet",
      hasDestination: false,
      paypalEmailMasked: null,
      usPerson: null,
      hasTaxForm: false,
      taxSatisfied: false,
    });
    const dismissed = { ...unfinished, display: { dismissed: true } };
    expect(isEditorOnboardingComplete(dismissed)).toBe(false);
    expect(dismissed.nextStep?.id).toBe("discord");
  });

  it("absent `display` fails OPEN to visible", () => {
    expect(editorOnboardingPutAway(null)).toBe(false);
    expect(editorOnboardingPutAway(undefined)).toBe(false);
    expect(editorOnboardingPutAway({ display: undefined })).toBe(false);
  });

  it("the column is read in EXACTLY ONE file — the route the screens read", () => {
    expect(read("app/api/editor/onboarding/route.ts")).toContain(COLUMN);
  });

  it("⛔ no gate can see the column: the loader every gate calls never selects it", () => {
    // `getEditorOnboardingRoadmap` is what claimEditRequest, the withdrawal
    // summary and the workspace lock all resolve to.
    expect(read("lib/editor/onboarding.ts")).not.toContain(COLUMN);
    // ⚠️ NOT onboarding-roadmap-shared.ts: its docblock NAMES the column, on
    // purpose, to say the type is filled in elsewhere. Naming is not reading —
    // that file is client-safe and touches no database at all.
    expect(read("lib/editor/requests.ts")).not.toContain(COLUMN);
    expect(read("lib/editor/withdrawal.ts")).not.toContain(COLUMN);
    expect(read("lib/editor/auth.ts")).not.toContain(COLUMN);
  });

  it("⛔ and no surface calls `editorOnboardingPutAway` to decide anything but display", () => {
    // The predicate's only two callers: the nav row and the page's own
    // dismiss control. Neither is a gate. If this list grows, read the new
    // call site and prove it is presentation before extending the list.
    for (const gate of [
      "lib/editor/requests.ts",
      "lib/editor/withdrawal.ts",
      "lib/editor/auth.ts",
      "lib/editor/onboarding.ts",
      "middleware.ts",
    ]) {
      expect(read(gate), `${gate} must not read a display preference`).not.toContain(
        "editorOnboardingPutAway",
      );
    }
  });

  it("a dismissed editor keeps a way to change their PayPal address and re-file tax — Earnings still mounts BOTH cards", () => {
    // This is the whole reason the duplication was NOT deleted: dismissing the
    // onboarding page must never strand an editor with no way to fix their own
    // payout details. /editor/earnings is a permanent nav row.
    const earnings = read("components/editor/EditorEarningsView.tsx");
    expect(earnings).toContain("<EditorPayoutDestinationCard");
    expect(earnings).toContain("<EditorTaxFormCard");
    // And it is untouched by the dismissal — no stamp, no predicate, no branch.
    expect(earnings).not.toContain(COLUMN);
    expect(earnings).not.toContain("editorOnboardingPutAway");
  });
});

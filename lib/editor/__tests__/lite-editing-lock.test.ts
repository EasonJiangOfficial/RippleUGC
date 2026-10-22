// Spec change 2026-10-21. Owner: "keep everythign about editors the same only
// availbe on max and pro plan unless assigned an editor". The second parameter
// is now hasAssignedEditor (it was the ignored hasActiveBoostedCampaign), and
// an assignment unlocks editing on ANY plan. The old "flag changes nothing"
// assertions are replaced, not weakened: they pinned the boosted rule.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EDITING_UNLOCKED_PLANS,
  LITE_EDITING_NAV_HREF,
  LITE_EDITING_UPGRADE_TOOLTIP,
  applyLiteEditingLock,
  isLiteEditingLocked,
} from "@/lib/editor/lite-editing-lock";
import { EDIT_REQUEST_ELIGIBLE_PLANS } from "@/lib/editor/requests";

describe("isLiteEditingLocked", () => {
  it("unlocks Pro, Max and Admin with no assigned editor", () => {
    expect(isLiteEditingLocked("PRO")).toBe(false);
    expect(isLiteEditingLocked("MAX")).toBe(false);
    expect(isLiteEditingLocked("ADMIN")).toBe(false);
  });

  it("locks Lite and Free with no assigned editor", () => {
    expect(isLiteEditingLocked("LITE")).toBe(true);
    expect(isLiteEditingLocked("FREE")).toBe(true);
    expect(isLiteEditingLocked("LITE", false)).toBe(true);
  });

  it("unlocks ANY plan once an editor is assigned (owner, 2026-10-21)", () => {
    expect(isLiteEditingLocked("LITE", true)).toBe(false);
    expect(isLiteEditingLocked("FREE", true)).toBe(false);
    expect(isLiteEditingLocked("PRO", true)).toBe(false);
  });

  it("does not lock before a plan is known", () => {
    expect(isLiteEditingLocked(null)).toBe(false);
    expect(isLiteEditingLocked(undefined)).toBe(false);
    expect(isLiteEditingLocked("")).toBe(false);
  });

  it("uses the same plan list as the Ripple editor pool", () => {
    expect([...EDITING_UNLOCKED_PLANS].sort()).toEqual([...EDIT_REQUEST_ELIGIBLE_PLANS].sort());
  });

  it("no longer reads the boosted publish-routing table (source scan)", () => {
    const source = readFileSync("lib/editor/lite-editing-lock.ts", "utf8");
    expect(source).not.toMatch(/from\s+["']@\/lib\/plan\/publish-routing["']/);
    expect(source).not.toContain("isExternalHandoffPlan(");
  });
});

describe("applyLiteEditingLock", () => {
  const editing = { name: "Editing", href: LITE_EDITING_NAV_HREF };
  const finances = { name: "Finances", href: "/finances" };

  it("does not lock until the plan payload has loaded", () => {
    expect(applyLiteEditingLock(editing, "LITE", false)).toEqual(editing);
  });

  it("greys Editing for Lite and Free with no editor, with the upgrade tooltip", () => {
    expect(applyLiteEditingLock(editing, "LITE", true)).toEqual({
      ...editing,
      locked: true,
      lockReason: LITE_EDITING_UPGRADE_TOOLTIP,
    });
    expect(applyLiteEditingLock(editing, "FREE", true, false)).toEqual({
      ...editing,
      locked: true,
      lockReason: LITE_EDITING_UPGRADE_TOOLTIP,
    });
  });

  it("leaves Editing unlocked for Pro and Max", () => {
    expect(applyLiteEditingLock(editing, "PRO", true)).toEqual(editing);
    expect(applyLiteEditingLock(editing, "MAX", true)).toEqual(editing);
  });

  it("leaves Editing unlocked for a Lite creator with an assigned editor", () => {
    expect(applyLiteEditingLock(editing, "LITE", true, true)).toBe(editing);
    expect(applyLiteEditingLock(editing, "FREE", true, true)).toBe(editing);
  });

  it("never locks a different nav item", () => {
    expect(applyLiteEditingLock(finances, "LITE", true)).toEqual(finances);
  });
});

describe("tooltip copy", () => {
  it("is title-case Upgrade to Pro or Max with no em dash", () => {
    expect(LITE_EDITING_UPGRADE_TOOLTIP).toBe("Upgrade to Pro or Max");
    expect(LITE_EDITING_UPGRADE_TOOLTIP).not.toMatch(/[—–]/);
  });
});

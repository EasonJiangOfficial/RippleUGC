import { describe, expect, it } from "vitest";
import {
  LITE_EDITING_NAV_HREF,
  LITE_EDITING_UPGRADE_TOOLTIP,
  applyLiteEditingLock,
  isLiteEditingLocked,
} from "@/lib/editor/lite-editing-lock";

describe("isLiteEditingLocked", () => {
  it("unlocks a Boosted-entitled plan (same signal as the Boosted radio)", () => {
    expect(isLiteEditingLocked("PRO")).toBe(false);
    expect(isLiteEditingLocked("MAX")).toBe(false);
    expect(isLiteEditingLocked("ADMIN")).toBe(false);
  });

  it("locks a normal-only plan (Lite / Free, no live boosted deal)", () => {
    expect(isLiteEditingLocked("LITE")).toBe(true);
    expect(isLiteEditingLocked("FREE")).toBe(true);
  });

  it("unlocks a live boosted campaign even on Lite", () => {
    expect(isLiteEditingLocked("LITE", true)).toBe(false);
    expect(isLiteEditingLocked("FREE", true)).toBe(false);
  });

  it("does not lock before a plan is known", () => {
    expect(isLiteEditingLocked(null)).toBe(false);
    expect(isLiteEditingLocked(undefined)).toBe(false);
    expect(isLiteEditingLocked("")).toBe(false);
  });
});

describe("applyLiteEditingLock", () => {
  const editing = { name: "Editing", href: LITE_EDITING_NAV_HREF };
  const finances = { name: "Finances", href: "/finances" };

  it("does not lock until the plan payload has loaded", () => {
    expect(applyLiteEditingLock(editing, "LITE", false)).toEqual(editing);
  });

  it("greys Editing for Lite and Free with the upgrade tooltip", () => {
    expect(applyLiteEditingLock(editing, "LITE", true)).toEqual({
      ...editing,
      locked: true,
      lockReason: LITE_EDITING_UPGRADE_TOOLTIP,
    });
    expect(applyLiteEditingLock(editing, "FREE", true)).toEqual({
      ...editing,
      locked: true,
      lockReason: LITE_EDITING_UPGRADE_TOOLTIP,
    });
  });

  it("leaves Editing unlocked for Pro and Max", () => {
    expect(applyLiteEditingLock(editing, "PRO", true)).toEqual(editing);
    expect(applyLiteEditingLock(editing, "MAX", true)).toEqual(editing);
  });

  it("unlocks Lite when they already have a boosted deal", () => {
    expect(applyLiteEditingLock(editing, "LITE", true, true)).toEqual(editing);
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

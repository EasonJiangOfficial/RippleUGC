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

  it("a boosted deal does NOT buy editing: the gate is plan tier alone", () => {
    // ⛔ INVERTED 2026-08-27, and it used to assert the opposite:
    //   expect(isLiteEditingLocked("LITE", true)).toBe(false);
    //
    // Owner: *"the auto editing isnt restricted to boosted campaigns … its
    // restricted to plan tier"*. The old arm let a Lite creator buy a
    // 30-credit boost and collect a Pro-tier feature with it, and it only
    // looked safe while Lite could not choose Boosted at all — which stopped
    // being true when joined UGC Deals became boostable the same day.
    expect(isLiteEditingLocked("LITE", true)).toBe(true);
    expect(isLiteEditingLocked("FREE", true)).toBe(true);
    // …and the flag changes nothing in either direction, on any plan.
    expect(isLiteEditingLocked("LITE", true)).toBe(isLiteEditingLocked("LITE", false));
    expect(isLiteEditingLocked("PRO", false)).toBe(false);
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

  it("still greys the nav row for Lite, boosted deal or not", () => {
    // ⛔ INVERTED 2026-08-27 with its sibling above. Was:
    //   expect(applyLiteEditingLock(editing, "LITE", true, true)).toEqual(editing);
    const locked = applyLiteEditingLock<{
      name: string;
      href: string;
      locked?: boolean;
      lockReason?: string;
    }>(editing, "LITE", true, true);
    expect(locked.locked).toBe(true);
    expect(locked.lockReason).toBe(LITE_EDITING_UPGRADE_TOOLTIP);
    // Greyed, never hidden: the row keeps its href so the creator can see what
    // they would be upgrading for (owner, 2026-08-17, still standing).
    expect(locked.href).toBe(editing.href);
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

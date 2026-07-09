/**
 * deriveChromeProfileName — the derived {Student}-{Brand} Chrome profile label
 * (ultra-workflow-v2.md §2.1). Pure; these pin the sanitization + fallbacks and
 * the Codex MEDIUM fix that an email-shaped name must not leak into the label.
 */
import { describe, it, expect } from "vitest";
import { deriveChromeProfileName } from "@/lib/va/profile-name";

describe("deriveChromeProfileName", () => {
  it("derives {FirstToken}-{Brand} and preserves internal capitalization", () => {
    expect(
      deriveChromeProfileName({ creatorFirstName: "Jake Miller", brandName: "NutriCo" }),
    ).toBe("Jake-NutriCo");
    expect(
      deriveChromeProfileName({ creatorFirstName: "Mia", brandName: "GlowSkin" }),
    ).toBe("Mia-GlowSkin");
  });

  it("does NOT leak an email-shaped name — falls back to the @handle (Codex MEDIUM)", () => {
    expect(
      deriveChromeProfileName({
        creatorFirstName: "alex@example.com",
        handle: "alexcreates",
        brandName: "NutriCo",
      }),
    ).toBe("Alexcreates-NutriCo");
  });

  it("falls back to Student when the name is email-shaped and there is no handle", () => {
    expect(
      deriveChromeProfileName({ creatorFirstName: "alex@example.com", brandName: "NutriCo" }),
    ).toBe("Student-NutriCo");
  });

  it("uses the @handle when the name is missing/blank", () => {
    expect(
      deriveChromeProfileName({ creatorFirstName: null, handle: "jakeugc", brandName: "GymShark" }),
    ).toBe("Jakeugc-GymShark");
    expect(
      deriveChromeProfileName({ creatorFirstName: "   ", handle: "jakeugc", brandName: "GymShark" }),
    ).toBe("Jakeugc-GymShark");
  });

  it("does NOT collapse a non-Latin name to Student — falls back to the @handle (refuter 1.2)", () => {
    // '王伟' has no ASCII alphanumerics: sanitizeSegment would strip it to ''
    // and return the shared 'Student' fallback, discarding the usable handle.
    // The fix routes it to the handle instead.
    expect(
      deriveChromeProfileName({
        creatorFirstName: "王伟",
        handle: "wangwei_ugc",
        brandName: "NutriCo",
      }),
    ).toBe("Wangweiugc-NutriCo");
    // Arabic name, same rule.
    expect(
      deriveChromeProfileName({
        creatorFirstName: "محمد",
        handle: "mo.creates",
        brandName: "GlowSkin",
      }),
    ).toBe("Mocreates-GlowSkin");
  });

  it("prevents the two-non-Latin-creators-in-one-brand COLLISION (distinct handles ⇒ distinct labels)", () => {
    // Both names sanitize to empty → both would become 'Student-NutriCo' under
    // the old code, so the VA could not tell the profiles apart. With the fix
    // each derives from its distinct handle.
    const a = deriveChromeProfileName({
      creatorFirstName: "王伟",
      handle: "wangwei",
      brandName: "NutriCo",
    });
    const b = deriveChromeProfileName({
      creatorFirstName: "李娜",
      handle: "lina",
      brandName: "NutriCo",
    });
    expect(a).toBe("Wangwei-NutriCo");
    expect(b).toBe("Lina-NutriCo");
    expect(a).not.toBe(b);
  });

  it("a non-Latin name with NO handle still degrades to Student-Brand (unavoidable, but not a wrong ASCII leak)", () => {
    expect(
      deriveChromeProfileName({ creatorFirstName: "王伟", brandName: "NutriCo" }),
    ).toBe("Student-NutriCo");
  });

  it("a punctuation-only name with a handle now falls through to the handle (not Student)", () => {
    expect(
      deriveChromeProfileName({
        creatorFirstName: "!!!",
        handle: "realname",
        brandName: "VoltEnergy",
      }),
    ).toBe("Realname-VoltEnergy");
  });

  it("a mixed name whose FIRST token is ASCII still uses the name, not the handle", () => {
    // Only the first whitespace token becomes {Student}; 'Kevin' survives.
    expect(
      deriveChromeProfileName({
        creatorFirstName: "Kevin 王",
        handle: "shouldnotwin",
        brandName: "NutriCo",
      }),
    ).toBe("Kevin-NutriCo");
  });

  it("a name whose FIRST token is non-Latin falls through even if a later token is ASCII", () => {
    // First token '王' sanitizes to empty; the fix ignores later tokens (parity
    // with sanitizeSegment, which only ever reads the first token) → handle.
    expect(
      deriveChromeProfileName({
        creatorFirstName: "王 Kevin",
        handle: "kevin_h",
        brandName: "NutriCo",
      }),
    ).toBe("Kevinh-NutriCo");
  });

  it("falls back to Student/Brand when everything is missing (never renders empty)", () => {
    expect(deriveChromeProfileName({})).toBe("Student-Brand");
    expect(deriveChromeProfileName({ creatorFirstName: "!!!", brandName: "###" })).toBe(
      "Student-Brand",
    );
  });

  it("is deterministic — identical inputs yield the identical name", () => {
    const input = { creatorFirstName: "Sam Lee", brandName: "VoltEnergy" };
    expect(deriveChromeProfileName(input)).toBe(deriveChromeProfileName(input));
  });
});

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

import { expect, it } from "vitest";
import { selectablePlatform } from "../selectable-platform";

it("offers Snapchat on the Boosted rail only", () => {
  expect(selectablePlatform("SNAPCHAT", "BOOSTED")).toBe(true);
  expect(selectablePlatform("SNAPCHAT", "NORMAL")).toBe(false);
  expect(selectablePlatform("SNAPCHAT", null)).toBe(false);
  expect(selectablePlatform("snapchat", undefined)).toBe(false);
});

it("keeps the Boosted Facebook rule and every other platform as before", () => {
  expect(selectablePlatform("FACEBOOK", "BOOSTED")).toBe(false);
  expect(selectablePlatform("FACEBOOK", "NORMAL")).toBe(true);
  for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"]) {
    expect(selectablePlatform(platform, "BOOSTED")).toBe(true);
    expect(selectablePlatform(platform, "NORMAL")).toBe(true);
  }
});

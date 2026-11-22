import { expect, it } from "vitest";
import { onDeal, postingBlock } from "../deal-posting";

it.each([
  [{ platform: "INSTAGRAM", provider: "META_DIRECT", tokenExpired: false }, null],
  [{ platform: "TIKTOK", provider: "TIKTOK_DIRECT" }, null],
  [{ platform: "FACEBOOK", provider: "POST_FOR_ME", tokenExpired: false }, null],
  [{ platform: "INSTAGRAM", disconnectedAt: "2026-11-01T00:00:00Z" }, "disconnected"],
  [{ platform: "INSTAGRAM", provider: "PUBLIC_HANDLE" }, "tracking_only"],
  [{ platform: "INSTAGRAM", trackingOnly: true }, "tracking_only"],
  [{ platform: "INSTAGRAM", provider: "PARTNER" }, "tracking_only"],
  [{ platform: "SNAPCHAT", provider: "SWELLO" }, "tracking_only"],
  [{ platform: "YOUTUBE", tokenExpired: true }, "needs_reconnect"],
  [{ platform: "YOUTUBE", tokenExpiresAt: "2000-01-01T00:00:00Z" }, "needs_reconnect"],
] as const)("the composer's posting rule: %j → %s", (account, expected) => {
  expect(postingBlock(account)).toBe(expected);
});
it("an account is on a deal only through its own campaignId", () => {
  expect(onDeal({ campaignId: "d1" }, "d1")).toBe(true);
  expect(onDeal({ campaignId: "d2" }, "d1")).toBe(false);
  expect(onDeal({ campaignId: null }, "d1")).toBe(false);
  expect(onDeal({ campaign: { id: "d1" } }, "d1")).toBe(true);
});

import { expect, it } from "vitest";
import { instagramLinkIdentity } from "../platform-post-link";
import { readBoostedFeedSyncState } from "@/lib/sync/boosted-feed-refresh";
it("normalizes only an allowed Instagram post identity, never a remote opaque ID", () => {
  expect(
    instagramLinkIdentity("https://instagram.com/p/ABC_123/?token=hidden"),
  ).toBe("ABC_123");
  expect(instagramLinkIdentity("https://www.instagram.com/reel/ABC_123/")).toBe(
    "ABC_123",
  );
  for (const raw of [
    null,
    "instagram_123",
    "https://instagram.com.evil.invalid/p/ABC_123/",
    "https://user:secret@instagram.com/p/ABC_123/",
    "https://instagram.com/profile/",
  ])
    expect(instagramLinkIdentity(raw)).toBeNull();
});
it("preserves the optional freeze cursor and rejects malformed cursor values", () => {
  const state = {
    v: 1,
    platform: "INSTAGRAM",
    campaignId: "campaign",
    handle: "handle",
    pageId: "page",
    phase: "refresh",
    cursor: "feed-next",
    previousCursor: "feed-prev",
    startDate: null,
    completedAt: null,
    nextSyncAt: "2026-09-07T00:00:00Z",
    revision: 1,
  };
  expect(
    readBoostedFeedSyncState({
      ...state,
      swelloFreezeAfterId: "last-native-row",
    }),
  ).toEqual({ ...state, swelloFreezeAfterId: "last-native-row" });
  expect(readBoostedFeedSyncState(state)).toEqual(state);
  expect(() =>
    readBoostedFeedSyncState({ ...state, swelloFreezeAfterId: 12 }),
  ).toThrow();
});

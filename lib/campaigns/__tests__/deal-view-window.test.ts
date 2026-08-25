import { describe, expect, it } from "vitest";
import {
  isPostViewsFrozen,
  shouldShowDealViewWindowBanner,
} from "@/lib/campaigns/deal-view-window";

const DEAL_CREATED = "2026-08-01T00:00:00.000Z";
const NOW = new Date("2026-08-24T12:00:00.000Z");

function post(postedAt: string | null) {
  return { postedAt, platform: "INSTAGRAM" };
}

describe("isPostViewsFrozen", () => {
  it("matches the sync-path rule: frozen only when days > freezeDays", () => {
    // Aug 10 12:00 → Aug 24 12:00 is 14 full days. 14 > 14 is false.
    expect(
      isPostViewsFrozen(new Date("2026-08-10T12:00:00.000Z"), 14, NOW),
    ).toBe(false);
    // 14 > 13 is true — a shorter window freezes the same post.
    expect(
      isPostViewsFrozen(new Date("2026-08-10T12:00:00.000Z"), 13, NOW),
    ).toBe(true);
    // Aug 9 12:00 → Aug 24 12:00 is 15 full days. 15 > 14 is true.
    expect(
      isPostViewsFrozen(new Date("2026-08-09T12:00:00.000Z"), 14, NOW),
    ).toBe(true);
  });
});

describe("shouldShowDealViewWindowBanner", () => {
  it("hides when there are no dated posts", () => {
    expect(
      shouldShowDealViewWindowBanner({
        posts: [],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 14,
        now: NOW,
      }),
    ).toBe(false);
    expect(
      shouldShowDealViewWindowBanner({
        posts: [post(null)],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 14,
        now: NOW,
      }),
    ).toBe(false);
  });

  it("hides when every post is after the deal start and still in the window", () => {
    expect(
      shouldShowDealViewWindowBanner({
        posts: [
          post("2026-08-12T00:00:00.000Z"),
          post("2026-08-20T00:00:00.000Z"),
        ],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 14,
        now: NOW,
      }),
    ).toBe(false);
  });

  it("shows when a post was made before the UGC Deal existed", () => {
    expect(
      shouldShowDealViewWindowBanner({
        posts: [
          post("2026-07-15T00:00:00.000Z"),
          post("2026-08-20T00:00:00.000Z"),
        ],
        dealCreatedAt: DEAL_CREATED,
        // 365 keeps the July post inside the freeze window so this
        // asserts the "posted before the deal" arm on its own.
        freezeDays: 365,
        now: NOW,
      }),
    ).toBe(true);
  });

  it("shows when a post is outside the resolved view-freeze window", () => {
    expect(
      shouldShowDealViewWindowBanner({
        posts: [post("2026-08-05T00:00:00.000Z")],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 14,
        now: NOW,
      }),
    ).toBe(true);
  });

  it("does not invent a freeze: a 30-day window keeps a 19-day-old post hidden", () => {
    expect(
      shouldShowDealViewWindowBanner({
        posts: [post("2026-08-05T12:00:00.000Z")],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 30,
        now: NOW,
      }),
    ).toBe(false);
  });
});

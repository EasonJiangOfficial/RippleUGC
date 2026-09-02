import { describe, expect, it } from "vitest";
import {
  dealViewWindowRisk,
  isPostViewsFrozen,
  shouldShowDealViewWindowBanner,
} from "@/lib/campaigns/deal-view-window";
import {
  dealViewWindowDismissValue,
  isDealViewWindowDismissed,
} from "@/lib/campaigns/deal-view-window-dismiss";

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

describe("dealViewWindowRisk", () => {
  it("sums the views of exactly the at-risk posts", () => {
    const risk = dealViewWindowRisk({
      posts: [
        // pre-deal → at risk
        { postedAt: "2026-07-15T00:00:00.000Z", viewCount: 1000 },
        // past the freeze window → at risk
        { postedAt: "2026-08-05T00:00:00.000Z", viewCount: 500 },
        // inside the window, after the deal → not at risk
        { postedAt: "2026-08-20T00:00:00.000Z", viewCount: 9999 },
        // undated → ignored
        { postedAt: null, viewCount: 7 },
      ],
      dealCreatedAt: DEAL_CREATED,
      freezeDays: 14,
      now: NOW,
    });
    expect(risk).toEqual({ atRiskPosts: 2, atRiskViews: 1500 });
  });

  it("treats a missing viewCount as zero", () => {
    expect(
      dealViewWindowRisk({
        posts: [{ postedAt: "2026-08-05T00:00:00.000Z" }],
        dealCreatedAt: DEAL_CREATED,
        freezeDays: 14,
        now: NOW,
      }),
    ).toEqual({ atRiskPosts: 1, atRiskViews: 0 });
  });
});

describe("dismissal re-arms only on materially new drift", () => {
  it("is not dismissed when nothing is stored", () => {
    expect(isDealViewWindowDismissed(null, 1000)).toBe(false);
  });

  it("stays dismissed while the at-risk exposure has not materially grown", () => {
    const stored = dealViewWindowDismissValue(1000);
    expect(isDealViewWindowDismissed(stored, 1000)).toBe(true);
    expect(isDealViewWindowDismissed(stored, 1200)).toBe(true);
    // A shrinking figure is not new information either.
    expect(isDealViewWindowDismissed(stored, 10)).toBe(true);
  });

  it("re-arms once the at-risk exposure grows past the materiality threshold", () => {
    const stored = dealViewWindowDismissValue(1000);
    expect(isDealViewWindowDismissed(stored, 1250)).toBe(false);
    expect(isDealViewWindowDismissed(stored, 50000)).toBe(false);
  });

  it("re-arms on any real exposure when the dismissal baseline was zero", () => {
    const stored = dealViewWindowDismissValue(0);
    expect(isDealViewWindowDismissed(stored, 0)).toBe(true);
    expect(isDealViewWindowDismissed(stored, 1)).toBe(false);
  });

  it("keeps a legacy '1' dismissal hidden (it carries no baseline)", () => {
    expect(isDealViewWindowDismissed("1", 999999)).toBe(true);
  });
});

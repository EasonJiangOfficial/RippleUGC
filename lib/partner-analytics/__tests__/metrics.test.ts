/**
 * Pure partner-metrics helpers: never persist a 0, keep the higher stored
 * view count, and match a guessed partner item back onto a PlatformPost.
 */
import { describe, expect, it } from "vitest";
import {
  buildPartnerMetricsUpdate,
  extractPostIdFromPermalink,
  isPartnerManagedAccount,
  keepHigherCount,
  matchPartnerPostToRow,
  partnerHandleFromAccount,
  toPositiveCount,
} from "../metrics";

describe("toPositiveCount", () => {
  it.each([null, undefined, "x", NaN, -1, 0, 0.4])(
    "drops unusable / zero %j",
    (value) => {
      expect(toPositiveCount(value)).toBeUndefined();
    },
  );

  it("truncates a positive number", () => {
    expect(toPositiveCount(12.9)).toBe(12);
  });
});

describe("keepHigherCount", () => {
  it("keeps the stored value when the incoming read is lower", () => {
    expect(keepHigherCount(400, 12)).toBeUndefined();
  });

  it("returns the incoming value when it is strictly higher", () => {
    expect(keepHigherCount(12, 400)).toBe(400);
  });

  it("returns incoming when stored is 0 / missing", () => {
    expect(keepHigherCount(0, 9)).toBe(9);
    expect(keepHigherCount(undefined, 9)).toBe(9);
  });

  it("returns nothing when incoming is missing", () => {
    expect(keepHigherCount(9, undefined)).toBeUndefined();
  });
});

describe("buildPartnerMetricsUpdate — never write 0", () => {
  const now = new Date("2026-08-15T12:00:00.000Z");

  it("writes nothing when every incoming count is 0 / absent", () => {
    expect(
      buildPartnerMetricsUpdate({
        stored: { viewCount: 80, likeCount: 4, commentCount: 1 },
        incoming: { views: 0, likes: 0, comments: null },
        now,
      }),
    ).toEqual({});
  });

  it("keeps the higher stored view count instead of writing a drop", () => {
    expect(
      buildPartnerMetricsUpdate({
        stored: { viewCount: 500, likeCount: 1, commentCount: 0 },
        incoming: { views: 40, likes: 8, comments: 3 },
        now,
      }),
    ).toEqual({
      likeCount: 8,
      commentCount: 3,
    });
  });

  it("writes views + viewsSyncedAt only when the incoming view count is higher", () => {
    expect(
      buildPartnerMetricsUpdate({
        stored: { viewCount: 10, likeCount: 0, commentCount: 0 },
        incoming: { views: 99, likes: undefined, comments: undefined },
        now,
      }),
    ).toEqual({
      viewCount: 99,
      viewsSyncedAt: now,
    });
  });
});

describe("isPartnerManagedAccount / partnerHandleFromAccount", () => {
  it("accepts the PARTNER provider marker", () => {
    expect(
      isPartnerManagedAccount({
        provider: "PARTNER",
        platformUserId: "anything",
      }),
    ).toBe(true);
  });

  it("accepts the synthetic partner: platformUserId even without the marker", () => {
    expect(
      isPartnerManagedAccount({
        provider: "META_DIRECT",
        platformUserId: "partner:foo",
      }),
    ).toBe(true);
  });

  it("rejects an ordinary OAuth row", () => {
    expect(
      isPartnerManagedAccount({
        provider: "META_DIRECT",
        platformUserId: "178414000",
      }),
    ).toBe(false);
  });

  it("prefers the live username, then strips the partner: prefix", () => {
    expect(
      partnerHandleFromAccount({
        username: "RealHandle",
        platformUserId: "partner:other",
      }),
    ).toBe("RealHandle");
    expect(
      partnerHandleFromAccount({
        username: "  ",
        platformUserId: "partner:other",
      }),
    ).toBe("other");
  });
});

describe("extractPostIdFromPermalink + matchPartnerPostToRow", () => {
  it("pulls a TikTok / YouTube / Facebook id out of a pasted permalink", () => {
    expect(
      extractPostIdFromPermalink(
        "https://www.tiktok.com/@x/video/7412345678901234567",
        "TIKTOK",
      ),
    ).toBe("7412345678901234567");
    expect(
      extractPostIdFromPermalink("https://youtu.be/abcdefghijk", "YOUTUBE"),
    ).toBe("abcdefghijk");
    expect(
      extractPostIdFromPermalink(
        "https://www.facebook.com/reel/9999/",
        "FACEBOOK",
      ),
    ).toBe("9999");
  });

  it("matches on platformPostId, then permalinkUrl, then an id parsed from url", () => {
    const rows = [
      {
        id: "row-id",
        platformPostId: "7412345678901234567",
        permalinkUrl: "https://www.tiktok.com/@x/video/7412345678901234567",
      },
    ];
    expect(
      matchPartnerPostToRow({ id: "7412345678901234567" }, rows)?.id,
    ).toBe("row-id");
    expect(
      matchPartnerPostToRow(
        { url: "https://www.tiktok.com/@x/video/7412345678901234567" },
        rows,
      )?.id,
    ).toBe("row-id");
    expect(
      matchPartnerPostToRow(
        { url: "https://www.tiktok.com/@x/video/7412345678901234567" },
        [{ id: "row-id", platformPostId: "7412345678901234567", permalinkUrl: null }],
      )?.id,
    ).toBe("row-id");
  });

  it("returns null when nothing matches — never invents a row", () => {
    expect(
      matchPartnerPostToRow({ id: "nope" }, [
        { id: "row-id", platformPostId: "other", permalinkUrl: null },
      ]),
    ).toBeNull();
  });
});

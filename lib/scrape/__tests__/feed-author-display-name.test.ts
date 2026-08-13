/**
 * The FEED scrape's author-name capture — PR #1119's deferred free win.
 *
 * Covers the two mappers that now populate
 * `InspirationVideoData.authorDisplayName`, which is what lets
 * `lib/popular-creator-sync.ts` and `lib/scrape/refresh-public-creator.ts`
 * fill `PublicCreator.displayName` at zero extra API cost.
 */
import { describe, it, expect } from "vitest";
import { extractFeedAuthorDisplayName } from "@/lib/scrape/instagram-inspiration";
import { mapTikTokItem } from "@/lib/scrape/tiktok-inspiration";

describe("extractFeedAuthorDisplayName (Instagram)", () => {
  it("reads owner.full_name — the GraphQL media-node shape", () => {
    expect(
      extractFeedAuthorDisplayName(
        { owner: { username: "aymaranursingstudent", full_name: "Aymara the nursing student" } },
        "aymaranursingstudent",
      ),
    ).toBe("Aymara the nursing student");
  });

  it("reads user.full_name — the V1 item shape /user-feeds returns", () => {
    expect(
      extractFeedAuthorDisplayName(
        { user: { pk: 12345, username: "natgeo", full_name: "National Geographic" } },
        "natgeo",
      ),
    ).toBe("National Geographic");
  });

  it("prefers owner over user when both are present", () => {
    expect(
      extractFeedAuthorDisplayName(
        {
          owner: { full_name: "Owner Name" },
          user: { full_name: "User Name" },
        },
        "somehandle",
      ),
    ).toBe("Owner Name");
  });

  it("falls through to user when owner carries no usable name", () => {
    expect(
      extractFeedAuthorDisplayName(
        { owner: { full_name: "   " }, user: { full_name: "User Name" } },
        "somehandle",
      ),
    ).toBe("User Name");
  });

  it("returns null when the name merely echoes the handle", () => {
    expect(
      extractFeedAuthorDisplayName(
        { user: { full_name: "maria_lifts" } },
        "maria_lifts",
      ),
    ).toBeNull();
  });

  it("returns null — never throws — for absent/garbage author objects", () => {
    // The whole no-op-on-miss guarantee: if /user-feeds items carry no user
    // object at all, nothing regresses.
    expect(extractFeedAuthorDisplayName({}, "x")).toBeNull();
    expect(extractFeedAuthorDisplayName({ owner: null }, "x")).toBeNull();
    expect(extractFeedAuthorDisplayName({ user: "nope" }, "x")).toBeNull();
    expect(extractFeedAuthorDisplayName({ user: [] }, "x")).toBeNull();
    expect(extractFeedAuthorDisplayName({ user: { full_name: 42 } }, "x")).toBeNull();
  });
});

describe("mapTikTokItem — author.nickname capture", () => {
  const base = {
    id: "7412345678901234567",
    desc: "caption",
    createTime: 1750000000,
    stats: { playCount: 100, diggCount: 10, commentCount: 1 },
    video: { cover: "https://cdn/cover.jpg" },
  };

  it("captures author.nickname as authorDisplayName", () => {
    const out = mapTikTokItem(
      { ...base, author: { uniqueId: "maria_lifts", nickname: "Maria Lifts" } },
      "maria_lifts",
    );
    expect(out?.authorDisplayName).toBe("Maria Lifts");
  });

  it("returns null authorDisplayName when the nickname echoes the handle", () => {
    const out = mapTikTokItem(
      { ...base, author: { uniqueId: "maria_lifts", nickname: "maria_lifts" } },
      "maria_lifts",
    );
    expect(out?.authorDisplayName).toBeNull();
  });

  it("returns null authorDisplayName when there is no author object", () => {
    expect(mapTikTokItem(base, "maria_lifts")?.authorDisplayName).toBeNull();
    expect(
      mapTikTokItem({ ...base, author: {} }, "maria_lifts")?.authorDisplayName,
    ).toBeNull();
  });

  it("does not disturb the rest of the mapping", () => {
    const out = mapTikTokItem(
      { ...base, author: { uniqueId: "m", nickname: "Maria Lifts" } },
      "maria_lifts",
    );
    expect(out).toMatchObject({
      platformVideoId: "7412345678901234567",
      caption: "caption",
      viewCount: 100,
      likeCount: 10,
      commentCount: 1,
    });
  });
});

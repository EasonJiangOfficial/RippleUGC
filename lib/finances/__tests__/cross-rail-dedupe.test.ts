import { describe, it, expect } from "vitest";
import { clipKey, clipSearchToken, dropCrossRailCopies, type CrossRailPost } from "../cross-rail-dedupe";

function post(o: Partial<CrossRailPost> & { id: string }): CrossRailPost {
  return {
    platform: "INSTAGRAM",
    connectedAccountId: "partner",
    permalinkUrl: null,
    viewCount: 100,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    unifiedVideoLink: null,
    ...o,
  };
}

describe("clipKey", () => {
  it("treats /p/, /reel/ and /reels/ of one Instagram media as one clip", () => {
    const a = clipKey("INSTAGRAM", "https://www.instagram.com/reel/DauKYFGEryw/");
    expect(a).toBe("INSTAGRAM:DauKYFGEryw");
    expect(clipKey("INSTAGRAM", "https://instagram.com/p/DauKYFGEryw?igsh=x")).toBe(a);
    expect(clipKey("INSTAGRAM", "https://www.instagram.com/handle/reels/DauKYFGEryw")).toBe(a);
  });
  it("keeps the YouTube ?v= id and drops other query noise", () => {
    expect(clipKey("YOUTUBE", "https://www.youtube.com/watch?v=abc&t=3")).toBe(
      clipKey("YOUTUBE", "https://m.youtube.com/watch?v=abc"),
    );
    expect(clipKey("YOUTUBE", "https://youtube.com/watch?v=abc")).not.toBe(
      clipKey("YOUTUBE", "https://youtube.com/watch?v=xyz"),
    );
  });
  it("keys every YouTube URL form of one video on its id", () => {
    const watch = clipKey("YOUTUBE", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(watch).toBe("YOUTUBE:dQw4w9WgXcQ");
    for (const url of [
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://youtube.com/shorts/dQw4w9WgXcQ/",
      "https://m.youtube.com/embed/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ?si=x",
      "https://youtu.be/dQw4w9WgXcQ",
    ]) {
      expect(clipKey("YOUTUBE", url)).toBe(watch);
    }
    // The id is case-sensitive.
    expect(clipKey("YOUTUBE", "https://youtu.be/dqw4w9wgxcq")).not.toBe(watch);
  });

  it("keys a TikTok clip on its numeric id, whatever the handle segment", () => {
    const login = clipKey("TIKTOK", "https://www.tiktok.com/@_/video/7301234567890123456");
    expect(login).toBe("TIKTOK:7301234567890123456");
    expect(clipKey("TIKTOK", "https://www.tiktok.com/@Maya.UGC/video/7301234567890123456?lang=en")).toBe(login);
    expect(clipKey("TIKTOK", "https://m.tiktok.com/@maya.ugc/photo/7301234567890123456")).toBe(login);
    expect(clipKey("TIKTOK", "https://www.tiktok.com/@maya.ugc/video/7301234567890000000")).not.toBe(login);
  });

  it("returns null for a missing or broken permalink", () => {
    expect(clipKey("TIKTOK", null)).toBeNull();
    expect(clipKey("TIKTOK", "not a url")).toBeNull();
  });
});

// The coach post slideout finds a clip's other rail copies with one
// `permalinkUrl contains <token>` read, then confirms each hit by clipKey. So
// every permalink that shares a clip key must contain the token.
describe("clipSearchToken", () => {
  it("is inside every permalink with the same clip key", () => {
    const groups: [string, string[]][] = [
      ["INSTAGRAM", ["https://www.instagram.com/reel/DauKYFGEryw/", "https://instagram.com/p/DauKYFGEryw?igsh=x", "https://www.instagram.com/handle/reels/DauKYFGEryw"]],
      ["YOUTUBE", ["https://www.youtube.com/watch?v=abc&t=3", "https://m.youtube.com/watch?v=abc"]],
      ["TIKTOK", ["https://www.tiktok.com/@francis/video/7301", "https://m.tiktok.com/@francis/video/7301/"]],
    ];
    for (const [platform, links] of groups) {
      expect(new Set(links.map((l) => clipKey(platform, l))).size).toBe(1);
      for (const a of links) {
        const token = clipSearchToken(a);
        expect(token).toBeTruthy();
        for (const b of links) expect(b).toContain(token!);
      }
    }
  });
  it("is null for a missing, broken or path-less permalink", () => {
    expect(clipSearchToken(null)).toBeNull();
    expect(clipSearchToken("not a url")).toBeNull();
    expect(clipSearchToken("https://www.tiktok.com/")).toBeNull();
  });
});

describe("dropCrossRailCopies", () => {
  const url = "https://www.instagram.com/reel/AAA/";

  it("keeps one copy of a clip seen on two accounts, preferring the grouped one", () => {
    const partner = post({ id: "p1", permalinkUrl: url, paymentPerVideoSnapshot: 30, unifiedVideoLink: { unifiedVideoId: "uv1" } });
    const pfm = post({ id: "p2", connectedAccountId: "pfm", permalinkUrl: url, viewCount: 500 });
    expect(dropCrossRailCopies([pfm, partner]).map((p) => p.id)).toEqual(["p1"]);
  });

  it("never drops a creator or brand decision; the kept copy inherits the group", () => {
    const grouped = post({ id: "p1", permalinkUrl: url, unifiedVideoLink: { unifiedVideoId: "uv1" } });
    const excluded = post({ id: "p2", connectedAccountId: "pfm", permalinkUrl: url, excludeFromEarnings: true });
    const out = dropCrossRailCopies([grouped, excluded]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("p2");
    expect(out[0].excludeFromEarnings).toBe(true);
    expect(out[0].unifiedVideoLink).toEqual({ unifiedVideoId: "uv1" });
  });

  it("leaves same-account rows, other platforms and rows with no permalink alone", () => {
    const rows = [
      post({ id: "a", permalinkUrl: url }),
      post({ id: "b", permalinkUrl: url }),
      post({ id: "c", platform: "TIKTOK", connectedAccountId: "pfm", permalinkUrl: url }),
      post({ id: "d", connectedAccountId: "pfm" }),
    ];
    expect(dropCrossRailCopies(rows).map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the original order", () => {
    const rows = [
      post({ id: "x" }),
      post({ id: "dup-low", connectedAccountId: "pfm", permalinkUrl: url, viewCount: 1 }),
      post({ id: "y" }),
      post({ id: "dup-high", permalinkUrl: url, viewCount: 9 }),
    ];
    expect(dropCrossRailCopies(rows).map((p) => p.id)).toEqual(["x", "y", "dup-high"]);
  });
});

// D10: a tracking-only row (public feed) and the student's login row (its own
// sync) hold the same clip under different permalink spellings.
describe("dropCrossRailCopies across a tracking-only and a login row", () => {
  it("counts one TikTok clip once when the handle segments differ", () => {
    const out = dropCrossRailCopies([
      post({ id: "feed", platform: "TIKTOK", connectedAccountId: "handle-row", permalinkUrl: "https://www.tiktok.com/@maya.ugc/video/7301234567890123456", viewCount: 900 }),
      post({ id: "login", platform: "TIKTOK", connectedAccountId: "login-row", permalinkUrl: "https://www.tiktok.com/@_/video/7301234567890123456", viewCount: 1000 }),
    ]);
    expect(out.map((p) => p.id)).toEqual(["login"]);
  });

  it("counts one YouTube Short once across /shorts/ and watch?v=", () => {
    const out = dropCrossRailCopies([
      post({ id: "feed", platform: "YOUTUBE", connectedAccountId: "handle-row", permalinkUrl: "https://www.youtube.com/shorts/abcDEF12345", viewCount: 50 }),
      post({ id: "login", platform: "YOUTUBE", connectedAccountId: "login-row", permalinkUrl: "https://www.youtube.com/watch?v=abcDEF12345", viewCount: 60 }),
    ]);
    expect(out.map((p) => p.id)).toEqual(["login"]);
  });
});

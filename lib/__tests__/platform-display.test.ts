/**
 * Tests for lib/platform-display — public post URLs and per-platform styling.
 *
 * Regression guard for the "video cards don't show YouTube" bug class: a
 * YouTube post must get its own URL and its own (red) styling — it must
 * NOT fall through to TikTok's null URL / neutral styling.
 */
import { describe, it, expect } from "vitest";
import {
  formatHandle,
  getPlatformPostUrl,
  getPlatformProfileUrl,
  getPlatformVideoUrl,
  isProviderPlaceholderUsername,
  extractTikTokHandle,
  platformStyles,
  platformShortLabel,
  isScrapablePlatform,
} from "@/lib/platform-display";

describe("getPlatformPostUrl", () => {
  it("builds an Instagram reel URL", () => {
    expect(getPlatformPostUrl("INSTAGRAM", "abc123", "eason.lifts")).toBe(
      "https://www.instagram.com/reel/abc123/",
    );
  });

  it("builds a TikTok video URL", () => {
    expect(getPlatformPostUrl("TIKTOK", "999", "eason.lifts")).toBe(
      "https://www.tiktok.com/@eason.lifts/video/999",
    );
  });

  it("builds a YouTube short URL — not null", () => {
    expect(getPlatformPostUrl("YOUTUBE", "dQw4w9WgXcQ", "eason.lifts")).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
  });

  it("builds a Facebook Reel URL — not null", () => {
    expect(getPlatformPostUrl("FACEBOOK", "1234567890", "eason.lifts")).toBe(
      "https://www.facebook.com/reel/1234567890",
    );
  });

  it("is case-insensitive on the platform name", () => {
    expect(getPlatformPostUrl("youtube", "id1", "u")).toBe("https://youtu.be/id1");
    expect(getPlatformPostUrl("instagram", "id1", "u")).toBe(
      "https://www.instagram.com/reel/id1/",
    );
    expect(getPlatformPostUrl("facebook", "id1", "u")).toBe(
      "https://www.facebook.com/reel/id1",
    );
  });

  it("returns null for an unknown platform", () => {
    expect(getPlatformPostUrl("MYSPACE", "id1", "u")).toBeNull();
  });

  it("returns null for a TikTok post with NO handle (the URL needs one) — never a broken @-less link", () => {
    expect(getPlatformPostUrl("TIKTOK", "999", "")).toBeNull();
    expect(getPlatformPostUrl("TIKTOK", "999", "   ")).toBeNull();
  });

  it("strips a stray leading @ from a TikTok handle", () => {
    expect(getPlatformPostUrl("TIKTOK", "999", "@eason.lifts")).toBe(
      "https://www.tiktok.com/@eason.lifts/video/999",
    );
  });

  // ── Stored permalink (B3) ──────────────────────────────────────────────

  it("PREFERS a stored permalink over constructing, on every platform", () => {
    expect(
      getPlatformPostUrl(
        "INSTAGRAM",
        "18354684430209500",
        "eason.lifts",
        "https://www.instagram.com/reel/DAbCd123xYz/",
      ),
    ).toBe("https://www.instagram.com/reel/DAbCd123xYz/");
    expect(
      getPlatformPostUrl(
        "TIKTOK",
        "999",
        "eason.lifts",
        "https://www.tiktok.com/@eason.lifts/video/999",
      ),
    ).toBe("https://www.tiktok.com/@eason.lifts/video/999");
    // Even an unknown platform links out when the platform itself told us
    // the canonical URL.
    expect(
      getPlatformPostUrl("MYSPACE", "id1", "u", "https://example.com/post/1"),
    ).toBe("https://example.com/post/1");
  });

  it("ignores a blank or non-http permalink and falls through to construction", () => {
    expect(getPlatformPostUrl("YOUTUBE", "id1", "u", "")).toBe(
      "https://youtu.be/id1",
    );
    expect(getPlatformPostUrl("YOUTUBE", "id1", "u", "   ")).toBe(
      "https://youtu.be/id1",
    );
    expect(getPlatformPostUrl("YOUTUBE", "id1", "u", null)).toBe(
      "https://youtu.be/id1",
    );
    expect(
      getPlatformPostUrl("YOUTUBE", "id1", "u", "javascript:alert(1)"),
    ).toBe("https://youtu.be/id1");
  });

  // ── Instagram numeric-id fallback (B3: never a known-dead /reel/ URL) ──

  it("numeric IG media id with no permalink falls back to the PROFILE page", () => {
    expect(
      getPlatformPostUrl("INSTAGRAM", "18354684430209500", "eason.lifts"),
    ).toBe("https://www.instagram.com/eason.lifts/");
  });

  it("numeric IG media id with no permalink AND no username yields null — never a dead link", () => {
    expect(getPlatformPostUrl("INSTAGRAM", "18354684430209500", "")).toBeNull();
    expect(
      getPlatformPostUrl("INSTAGRAM", "18354684430209500", "   "),
    ).toBeNull();
  });

  it("shortcode-looking IG id still constructs the /reel/ URL", () => {
    expect(getPlatformPostUrl("INSTAGRAM", "DAbCd123-_z", "eason.lifts")).toBe(
      "https://www.instagram.com/reel/DAbCd123-_z/",
    );
  });

  it("publish-path phantom refs (v_pub_url~…) never construct a /reel/ URL", () => {
    expect(
      getPlatformPostUrl("INSTAGRAM", "v_pub_url~abc123", "eason.lifts"),
    ).toBe("https://www.instagram.com/eason.lifts/");
  });
});

describe("getPlatformVideoUrl — the post-or-nothing builder (clickable thumbnails)", () => {
  it("PREFERS a stored permalink over constructing", () => {
    expect(
      getPlatformVideoUrl(
        "INSTAGRAM",
        "18354684430209500",
        "eason.lifts",
        "https://www.instagram.com/reel/DAbCd123xYz/",
      ),
    ).toBe("https://www.instagram.com/reel/DAbCd123xYz/");
  });

  it("constructs per platform exactly like getPlatformPostUrl on working ids", () => {
    expect(getPlatformVideoUrl("INSTAGRAM", "DAbCd123-_z", "u")).toBe(
      "https://www.instagram.com/reel/DAbCd123-_z/",
    );
    expect(getPlatformVideoUrl("TIKTOK", "999", "eason.lifts")).toBe(
      "https://www.tiktok.com/@eason.lifts/video/999",
    );
    expect(getPlatformVideoUrl("YOUTUBE", "dQw4w9WgXcQ", "u")).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
    expect(getPlatformVideoUrl("FACEBOOK", "123", "u")).toBe(
      "https://www.facebook.com/reel/123",
    );
  });

  it("numeric IG media id with no permalink yields NULL — never the profile substitute", () => {
    // The whole point of this builder: a thumbnail promising the VIDEO must
    // not land on the creator's profile page (getPlatformPostUrl keeps that
    // fallback for surfaces where it is wanted).
    expect(
      getPlatformVideoUrl("INSTAGRAM", "18354684430209500", "eason.lifts"),
    ).toBeNull();
    expect(
      getPlatformPostUrl("INSTAGRAM", "18354684430209500", "eason.lifts"),
    ).toBe("https://www.instagram.com/eason.lifts/");
  });

  it("an EMPTY external id yields null on every platform (payloads without the id)", () => {
    expect(getPlatformVideoUrl("INSTAGRAM", "", "u")).toBeNull();
    expect(getPlatformVideoUrl("TIKTOK", "", "u")).toBeNull();
    expect(getPlatformVideoUrl("YOUTUBE", "", "u")).toBeNull();
    expect(getPlatformVideoUrl("FACEBOOK", "", "u")).toBeNull();
  });

  it("publish-path phantom refs (v_pub_url~…) yield null — no dead youtu.be/v_pub_url link", () => {
    expect(getPlatformVideoUrl("YOUTUBE", "v_pub_url~abc", "u")).toBeNull();
    expect(getPlatformVideoUrl("INSTAGRAM", "v_pub_url~abc", "u")).toBeNull();
    // …but a stored permalink still wins even for a phantom row.
    expect(
      getPlatformVideoUrl(
        "YOUTUBE",
        "v_pub_url~abc",
        "u",
        "https://youtu.be/real-id",
      ),
    ).toBe("https://youtu.be/real-id");
  });

  it("TikTok without a handle and unknown platforms yield null", () => {
    expect(getPlatformVideoUrl("TIKTOK", "999", "")).toBeNull();
    expect(getPlatformVideoUrl("MYSPACE", "id1", "u")).toBeNull();
  });
});

describe("getPlatformProfileUrl", () => {
  // 2026-11-04: a Post for Me `spc_<id>` username is an id, not a handle:
  // tiktok.com/@spc_… 404s. Only a hint (permalink, channel id) can link it.
  it("never builds a profile URL from a provider spc_ id; a hint still links it", () => {
    expect(getPlatformProfileUrl("TIKTOK", "spc_tclXIrbK3fRx")).toBeNull();
    expect(getPlatformProfileUrl("TIKTOK", "@SPC_tclXIrbK3fRx")).toBeNull();
    expect(getPlatformProfileUrl("INSTAGRAM", "spc_tclXIrbK3fRx")).toBeNull();
    expect(
      getPlatformProfileUrl("TIKTOK", "spc_tclXIrbK3fRx", {
        sampleVideoUrl: "https://www.tiktok.com/@maya.daily/video/123",
      }),
    ).toBe("https://www.tiktok.com/@maya.daily");
    // A real handle that merely contains the letters is untouched.
    expect(getPlatformProfileUrl("TIKTOK", "maya_spc_fan")).toBe("https://www.tiktok.com/@maya_spc_fan");
  });

  // Verifier, 2026-11-04: the prefix alone caught real handles. The predicate
  // matches the stored PFM id's SHAPE (sa_/spc_, base62, <= 16).
  it("a real handle that starts with spc_ or sa_ still links; PFM-shaped sa_ and spc_ ids do not", () => {
    expect(getPlatformProfileUrl("INSTAGRAM", "spc_studio")).toBe("https://www.instagram.com/spc_studio/");
    expect(getPlatformProfileUrl("TIKTOK", "spc_designs")).toBe("https://www.tiktok.com/@spc_designs");
    expect(getPlatformProfileUrl("INSTAGRAM", "sa_maria.lifts")).toBe("https://www.instagram.com/sa_maria.lifts/");
    expect(getPlatformProfileUrl("INSTAGRAM", "sa_1AbCdEfGhIjKl")).toBeNull();
    expect(getPlatformProfileUrl("TIKTOK", "spc_zN5luhJMvD6U")).toBeNull();
  });

  it("a permalink whose handle is a provider id gives no profile URL", () => {
    expect(
      getPlatformProfileUrl("TIKTOK", "spc_tclXIrbK3fRx", {
        sampleVideoUrl: "https://www.tiktok.com/@spc_tclXIrbK3fRx/video/123",
      }),
    ).toBeNull();
    // Over a real username, such a permalink falls back to the username.
    expect(
      getPlatformProfileUrl("TIKTOK", "maya.daily", {
        sampleVideoUrl: "https://www.tiktok.com/@spc_tclXIrbK3fRx/video/123",
      }),
    ).toBe("https://www.tiktok.com/@maya.daily");
  });

  it("builds an Instagram profile URL", () => {
    expect(getPlatformProfileUrl("INSTAGRAM", "eason.lifts")).toBe(
      "https://www.instagram.com/eason.lifts/",
    );
  });

  it("builds a TikTok profile URL", () => {
    expect(getPlatformProfileUrl("TIKTOK", "eason.lifts")).toBe(
      "https://www.tiktok.com/@eason.lifts",
    );
  });

  it("builds a YouTube channel URL — not null", () => {
    expect(getPlatformProfileUrl("YOUTUBE", "easonlifts")).toBe(
      "https://www.youtube.com/@easonlifts",
    );
  });

  it("builds a Facebook profile URL — not null", () => {
    expect(getPlatformProfileUrl("FACEBOOK", "eason.lifts")).toBe(
      "https://www.facebook.com/eason.lifts",
    );
  });

  it("is case-insensitive on the platform name", () => {
    expect(getPlatformProfileUrl("tiktok", "u")).toBe(
      "https://www.tiktok.com/@u",
    );
    expect(getPlatformProfileUrl("instagram", "u")).toBe(
      "https://www.instagram.com/u/",
    );
  });

  it("strips a stray leading @ from the handle", () => {
    expect(getPlatformProfileUrl("TIKTOK", "@eason")).toBe(
      "https://www.tiktok.com/@eason",
    );
  });

  it("returns null for an unknown platform", () => {
    expect(getPlatformProfileUrl("MYSPACE", "u")).toBeNull();
  });

  it("returns null for an empty/blank handle — never a broken link", () => {
    expect(getPlatformProfileUrl("INSTAGRAM", "")).toBeNull();
    expect(getPlatformProfileUrl("TIKTOK", "  ")).toBeNull();
    expect(getPlatformProfileUrl("YOUTUBE", "@")).toBeNull();
  });
});

describe("getPlatformProfileUrl — ref: placeholder handles never link out (2026-07-26)", () => {
  // A `ref:<platform>:<id>` username (lib/posts/reference-from-url.ts:
  // deriveCreatorUsername) has no real account behind it — a constructed
  // instagram.com/tiktok.com/youtube.com URL from that raw key would 404.
  // Checked BEFORE any platform branch, so no hint can bypass it.
  it("returns null for a ref: placeholder handle on INSTAGRAM", () => {
    expect(
      getPlatformProfileUrl("INSTAGRAM", "ref:instagram:3917425314200894411"),
    ).toBeNull();
  });

  it("returns null for a ref: placeholder handle on TIKTOK", () => {
    expect(getPlatformProfileUrl("TIKTOK", "ref:tiktok:7300000000000000001")).toBeNull();
  });

  it("returns null for a ref: placeholder handle on YOUTUBE", () => {
    expect(getPlatformProfileUrl("YOUTUBE", "ref:youtube:dQw4w9WgXcQ")).toBeNull();
  });

  it("is case-insensitive on the ref: prefix", () => {
    expect(getPlatformProfileUrl("INSTAGRAM", "REF:instagram:123")).toBeNull();
  });

  it("a placeholder handle stays null even with a TikTok permalink hint", () => {
    // A hint should never let a placeholder row bypass the guard.
    expect(
      getPlatformProfileUrl("TIKTOK", "ref:tiktok:123", {
        sampleVideoUrl: "https://www.tiktok.com/@realhandle/video/123",
      }),
    ).toBeNull();
  });

  it("a real handle at the same call shape is unaffected", () => {
    expect(getPlatformProfileUrl("INSTAGRAM", "eason.lifts")).toBe(
      "https://www.instagram.com/eason.lifts/",
    );
  });
});

describe("getPlatformProfileUrl — hints for YouTube channel id + TikTok handle", () => {
  it("YouTube: a channel id beats the (title) username — the @title 404s", () => {
    // Stored username is the channel TITLE ("Ryan Vee Thomas"), which makes a
    // broken @handle URL; the UC channel id always resolves.
    expect(
      getPlatformProfileUrl("YOUTUBE", "Ryan Vee Thomas", {
        channelId: "UCj2jPCdNn6f5reN4kPStkUw",
      }),
    ).toBe("https://www.youtube.com/channel/UCj2jPCdNn6f5reN4kPStkUw");
  });

  it("YouTube: a non-channel-id hint is ignored → username @handle fallback", () => {
    expect(
      getPlatformProfileUrl("YOUTUBE", "easonlifts", {
        channelId: "not-a-channel-id",
      }),
    ).toBe("https://www.youtube.com/@easonlifts");
  });

  it("YouTube: a TikTok open_id-shaped string is NOT treated as a channel id", () => {
    expect(
      getPlatformProfileUrl("YOUTUBE", "easonlifts", {
        channelId: "-000HrTfPffv8iO8_0QqXNjJaA",
      }),
    ).toBe("https://www.youtube.com/@easonlifts");
  });

  it("TikTok: the real handle from a permalink beats the display-name username", () => {
    // username is the display name "Sina"; the permalink carries "@ssina9".
    expect(
      getPlatformProfileUrl("TIKTOK", "Sina", {
        sampleVideoUrl:
          "https://www.tiktok.com/@ssina9/video/7645105560680926495?utm_source=x",
      }),
    ).toBe("https://www.tiktok.com/@ssina9");
  });

  it("TikTok: no permalink → falls back to the username", () => {
    expect(getPlatformProfileUrl("TIKTOK", "maedrives", {})).toBe(
      "https://www.tiktok.com/@maedrives",
    );
  });

  it("TikTok: a non-TikTok sample url is ignored → username fallback", () => {
    expect(
      getPlatformProfileUrl("TIKTOK", "maedrives", {
        sampleVideoUrl: "https://example.com/@notreal/video/1",
      }),
    ).toBe("https://www.tiktok.com/@maedrives");
  });
});

describe("extractTikTokHandle", () => {
  it("pulls the @handle out of a TikTok video permalink", () => {
    expect(
      extractTikTokHandle(
        "https://www.tiktok.com/@beschy.liquidated/video/7619542616425712916?utm_campaign=x",
      ),
    ).toBe("beschy.liquidated");
  });

  it("returns null for a non-TikTok url and for null/empty", () => {
    expect(extractTikTokHandle("https://youtube.com/watch?v=abc")).toBeNull();
    expect(extractTikTokHandle(null)).toBeNull();
    expect(extractTikTokHandle("")).toBeNull();
  });
});

describe("platformStyles", () => {
  it("uses blue styling for Instagram", () => {
    const s = platformStyles("INSTAGRAM");
    expect(s.iconClass).toContain("blue");
    expect(s.badgeClass).toContain("blue");
  });

  it("uses red styling for YouTube — not the neutral TikTok fallback", () => {
    const s = platformStyles("YOUTUBE");
    expect(s.iconClass).toContain("red");
    expect(s.badgeClass).toContain("red");
    // A YouTube post must not get TikTok's neutral muted styling.
    expect(s.iconClass).not.toBe(platformStyles("TIKTOK").iconClass);
  });

  it("uses Facebook-blue styling for FACEBOOK — not the neutral TikTok fallback", () => {
    const s = platformStyles("FACEBOOK");
    expect(s.iconClass).toContain("blue");
    expect(s.badgeClass).toContain("blue");
    // Must not fall through to TikTok's neutral muted styling…
    expect(s.iconClass).not.toBe(platformStyles("TIKTOK").iconClass);
    // …and must stay visually distinct from Instagram's blue badge.
    expect(s.iconClass).not.toBe(platformStyles("INSTAGRAM").iconClass);
  });

  it("uses neutral styling for TikTok", () => {
    const s = platformStyles("TIKTOK");
    expect(s.iconClass).toContain("themed-muted");
  });

  it("is case-insensitive on the platform name", () => {
    expect(platformStyles("youtube")).toEqual(platformStyles("YOUTUBE"));
  });
});

// ─── platformShortLabel / isScrapablePlatform ───────────────────────────────
//
// Regression guard for the "TT badge on a YouTube creator" bug: the admin
// creator list derived its badge with a BINARY
// `platform === "INSTAGRAM" ? "IG" : "TT"`, so all 127 production YOUTUBE
// rows and all 20 FACEBOOK rows rendered as "TT". Admins clicked refresh on a
// row badged TikTok and got the YouTube-not-implemented 501 back. The stored
// platform was always correct — the badge lied.

describe("platformShortLabel", () => {
  it("labels YOUTUBE 'YT' — NOT 'TT' (the binary-fallback bug)", () => {
    expect(platformShortLabel("YOUTUBE")).toBe("YT");
    expect(platformShortLabel("YOUTUBE")).not.toBe(
      platformShortLabel("TIKTOK"),
    );
  });

  it("labels FACEBOOK 'FB' — also swallowed by the old binary fallback", () => {
    expect(platformShortLabel("FACEBOOK")).toBe("FB");
    expect(platformShortLabel("FACEBOOK")).not.toBe(
      platformShortLabel("TIKTOK"),
    );
  });

  it("keeps the two labels the old code got right", () => {
    expect(platformShortLabel("INSTAGRAM")).toBe("IG");
    expect(platformShortLabel("TIKTOK")).toBe("TT");
  });

  it("gives every supported platform a DISTINCT label", () => {
    const labels = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"].map(
      platformShortLabel,
    );
    expect(new Set(labels).size).toBe(4);
  });

  it("falls back to '?' for an unknown platform — never to a real one", () => {
    expect(platformShortLabel("MYSPACE")).toBe("?");
    expect(platformShortLabel("")).toBe("?");
  });

  it("is case-insensitive on the platform name", () => {
    expect(platformShortLabel("youtube")).toBe("YT");
  });
});

describe("isScrapablePlatform", () => {
  it("is TRUE for YOUTUBE — it has the Data API v3 source as of 2026-09-02", () => {
    expect(isScrapablePlatform("YOUTUBE")).toBe(true);
    expect(isScrapablePlatform("youtube")).toBe(true);
  });

  it("is still false for FACEBOOK — it has no source and none is planned", () => {
    expect(isScrapablePlatform("FACEBOOK")).toBe(false);
    expect(isScrapablePlatform("facebook")).toBe(false);
  });

  it("is true for the two platforms the worker can actually scrape", () => {
    expect(isScrapablePlatform("INSTAGRAM")).toBe(true);
    expect(isScrapablePlatform("TIKTOK")).toBe(true);
  });

  it("is false for an unknown platform", () => {
    expect(isScrapablePlatform("MYSPACE")).toBe(false);
  });

  it("is case-insensitive on the platform name", () => {
    expect(isScrapablePlatform("instagram")).toBe(true);
  });
});

/**
 * YouTube's own handle format INCLUDES the "@", so some ConnectedAccount rows
 * store "@name" while every other platform stores "name". The UI used to
 * prepend "@" unconditionally, rendering "@@writingwitheason".
 */
describe("formatHandle", () => {
  it("adds the @ to a bare handle", () => {
    expect(formatHandle("writingwitheason")).toBe("@writingwitheason");
  });

  it("does NOT double the @ on a stored YouTube handle", () => {
    expect(formatHandle("@writingwitheason")).toBe("@writingwitheason");
  });

  it("collapses an already-doubled @ from legacy data", () => {
    expect(formatHandle("@@writingwitheason")).toBe("@writingwitheason");
  });

  it("trims whitespace on both sides of the @", () => {
    expect(formatHandle("  @ writingwitheason  ")).toBe("@writingwitheason");
    expect(formatHandle("\t writingwitheason \n")).toBe("@writingwitheason");
  });

  it("renders nothing rather than a lone @ when there is no handle", () => {
    expect(formatHandle("")).toBe("");
    expect(formatHandle("   ")).toBe("");
    expect(formatHandle("@")).toBe("");
    expect(formatHandle(null)).toBe("");
    expect(formatHandle(undefined)).toBe("");
  });
});

describe("isProviderPlaceholderUsername", () => {
  it("matches the stored Post for Me id: sa_/spc_, letters and digits, at most 16, with a capital", () => {
    // Raw, and lowercased (the inspiration sync compares lowercased): 16 long.
    for (const id of ["spc_tclXIrbK3fRx", "spc_zN5luhJMvD6U", "@spc_9QwErTy7uIoP", "sa_1AbCdEfGh", "sa_1AbCdEfGhIjKl", "SPC_UPPER", "spc_zn5iuhjmvd6u", "sa_0tzxyeuexnlgq", "sa_abc123"]) {
      expect(isProviderPlaceholderUsername(id), id).toBe(true);
    }
  });

  it("never matches a real handle", () => {
    for (const h of ["spc_studio", "spc_designs", "sa_maria.lifts", "salsa_dancer", "my_spc_handle", "spc_tclXIrbK3fRxLonger", "", null]) {
      expect(isProviderPlaceholderUsername(h), String(h)).toBe(false);
    }
  });
});

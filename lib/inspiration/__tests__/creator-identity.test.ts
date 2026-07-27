/**
 * Tests for lib/inspiration/creator-identity.ts — the canonical-form rules
 * every PublicCreator.username producer must go through.
 *
 * The regression these lock down: the connected-account reconciler wrote
 * `account.username.toLowerCase()`, which (a) did not trim, so "Lokiemployed "
 * and "lokiemployed" became two rows, and (b) had no shape guard, so YouTube
 * channel titles and Post-for-Me `spc_…` placeholder ids were stored as if
 * they were handles.
 */
import { describe, it, expect } from "vitest";
import {
  canonicalCreatorUsername,
  isCanonicalCreatorUsername,
  isHandleShapedUsername,
  creatorIdentityKey,
  isTitleOnlyAccountUsernamePlatform,
  resolveCreatorIdentityFromConnectedAccount,
} from "@/lib/inspiration/creator-identity";

describe("canonicalCreatorUsername", () => {
  it("lower-cases", () => {
    expect(canonicalCreatorUsername("Rence")).toBe("rence");
    expect(canonicalCreatorUsername("HENRYSCreations")).toBe("henryscreations");
  });

  it("TRIMS — the trailing-space collisions that lower() alone leaves behind", () => {
    // Real production rows: YOUTUBE "Lokiemployed " vs "lokiemployed",
    // "Jiro " vs "jiro", FACEBOOK "Autonomotion Joshua " vs the untrimmed twin.
    expect(canonicalCreatorUsername("Lokiemployed ")).toBe("lokiemployed");
    expect(canonicalCreatorUsername("Jiro ")).toBe("jiro");
    expect(canonicalCreatorUsername("  spaced  ")).toBe("spaced");
  });

  it("strips a leading @", () => {
    expect(canonicalCreatorUsername("@maria_lifts")).toBe("maria_lifts");
    expect(canonicalCreatorUsername(" @Maria_Lifts ")).toBe("maria_lifts");
  });

  it("is idempotent", () => {
    const once = canonicalCreatorUsername(" @Loki | Fitness ");
    expect(canonicalCreatorUsername(once)).toBe(once);
  });

  it("folds every collision pair in production onto ONE key", () => {
    const pairs: Array<[string, string]> = [
      ["Eason Jiang", "eason jiang"],
      ["Creating Digital Art with Ryan", "creating digital art with ryan"],
      ["Lokiemployed ", "lokiemployed "],
      ["Jiro ", "jiro"],
      ["Autonomotion Joshua ", "Autonomotion Joshua"],
      ["spc_0tzXyeuEXNlG", "spc_0tzxyeuexnlg"],
      ["Loki | Fitness and Health", "loki | fitness and health"],
    ];
    for (const [a, b] of pairs) {
      expect(canonicalCreatorUsername(a)).toBe(canonicalCreatorUsername(b));
    }
  });
});

describe("isCanonicalCreatorUsername", () => {
  it("is the exact predicate the partial unique index uses", () => {
    expect(isCanonicalCreatorUsername("rence")).toBe(true);
    expect(isCanonicalCreatorUsername("loki | fitness and health")).toBe(true);
    expect(isCanonicalCreatorUsername("Rence")).toBe(false);
    expect(isCanonicalCreatorUsername("lokiemployed ")).toBe(false);
  });
});

describe("isHandleShapedUsername", () => {
  it("accepts real IG/TikTok handles", () => {
    expect(isHandleShapedUsername("rence")).toBe(true);
    expect(isHandleShapedUsername("baio.peter")).toBe(true);
    expect(isHandleShapedUsername("phrasly_yaz")).toBe(true);
  });

  it("rejects display-name strings — the YouTube channel titles", () => {
    expect(isHandleShapedUsername("eason jiang")).toBe(false);
    expect(isHandleShapedUsername("creating digital art with ryan")).toBe(false);
    expect(isHandleShapedUsername("loki | fitness and health")).toBe(false);
    expect(isHandleShapedUsername("🚀liftoffdani")).toBe(false);
  });

  it("rejects Post-for-Me placeholder ids", () => {
    expect(isHandleShapedUsername("spc_0tzxyeuexnlg")).toBe(false);
    expect(isHandleShapedUsername("sa_abc123")).toBe(false);
  });

  it("rejects empty/whitespace", () => {
    expect(isHandleShapedUsername("")).toBe(false);
    expect(isHandleShapedUsername("   ")).toBe(false);
  });
});

describe("creatorIdentityKey", () => {
  it("keys on platform + canonical username", () => {
    expect(creatorIdentityKey("TIKTOK", "Rence")).toBe("TIKTOK:rence");
    expect(creatorIdentityKey("TIKTOK", "rence")).toBe("TIKTOK:rence");
  });

  it("does not collide across platforms", () => {
    expect(creatorIdentityKey("TIKTOK", "rence")).not.toBe(
      creatorIdentityKey("YOUTUBE", "rence"),
    );
  });
});

describe("resolveCreatorIdentityFromConnectedAccount", () => {
  it("canonicalizes a real handle and records no display name when there is none", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "INSTAGRAM",
        username: "maria_lifts",
      }),
    ).toEqual({ username: "maria_lifts", displayName: null });
  });

  it("keeps the raw string as displayName when it differs only by case", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "HENRYSCreations",
      }),
    ).toEqual({ username: "henryscreations", displayName: "HENRYSCreations" });
  });

  it("prefers the provider's own displayName when present (TikTok via Post for Me)", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "ssina9",
        displayName: "Sina",
      }),
    ).toEqual({ username: "ssina9", displayName: "Sina" });
  });

  it("REFUSES a YouTube channel title — no fabricated handle", () => {
    // app/api/oauth/youtube/callback/route.ts stores snippet.title as the
    // account username. It is not a handle and must not become one.
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "YOUTUBE",
        username: "Ryan Vee Thomas",
      }),
    ).toBeNull();
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "YOUTUBE",
        username: "Loki | Fitness and Health",
      }),
    ).toBeNull();
  });

  it("REFUSES a Post-for-Me placeholder id", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "spc_zN5IuhJMvD6U",
      }),
    ).toBeNull();
  });

  it("REFUSES an empty or whitespace-only username", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "   ",
      }),
    ).toBeNull();
  });

  it("trims before deciding — an untrimmed handle is still a handle", () => {
    // Was asserted on YOUTUBE until 2026-07-27. Moved to TIKTOK because
    // YouTube now refuses categorically (see the block below); the TRIMMING
    // behaviour under test is platform-independent and still fully covered.
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "Lokiemployed ",
      }),
    ).toEqual({ username: "lokiemployed", displayName: "Lokiemployed" });
  });
});

describe("YouTube ConnectedAccount usernames are never handles", () => {
  it("isTitleOnlyAccountUsernamePlatform is true for YOUTUBE only", () => {
    expect(isTitleOnlyAccountUsernamePlatform("YOUTUBE")).toBe(true);
    expect(isTitleOnlyAccountUsernamePlatform("INSTAGRAM")).toBe(false);
    expect(isTitleOnlyAccountUsernamePlatform("TIKTOK")).toBe(false);
    expect(isTitleOnlyAccountUsernamePlatform("FACEBOOK")).toBe(false);
  });

  it.each([
    // The 7 production folds that PASS the shape guard and are nonetheless
    // worn by 2–5 DISTINCT real YouTube channels each (measured 2026-07-27):
    // maria x5, jake x4, alex x3, jordy/naomi/daniel/shehriyar/savanaah x2.
    "Maria",
    "Jake",
    "Alex",
    "Jordy",
    "Naomi",
    "Daniel",
    "Shehriyar",
    "savanaah",
    // The one-word case that shape alone can never separate from a handle.
    "Lokiemployed",
  ])(
    "REFUSES the shape-passing one-word channel title %p — a title is not an identity",
    (title) => {
      expect(
        resolveCreatorIdentityFromConnectedAccount({
          platform: "YOUTUBE",
          username: title,
        }),
      ).toBeNull();
    },
  );

  it("REFUSES even when the provider also gave us a displayName", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "YOUTUBE",
        username: "Nick Dominguez",
        displayName: "Nick Dominguez",
      }),
    ).toBeNull();
  });

  it("REFUSES the OAuth callback's own fallback string", () => {
    // app/api/oauth/youtube/callback/route.ts:
    //   const username = channel.snippet?.title ?? "YouTube Channel";
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "YOUTUBE",
        username: "YouTube Channel",
      }),
    ).toBeNull();
  });

  it("leaves INSTAGRAM and TIKTOK resolution untouched", () => {
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "INSTAGRAM",
        username: "Maria",
      }),
    ).toEqual({ username: "maria", displayName: "Maria" });
    expect(
      resolveCreatorIdentityFromConnectedAccount({
        platform: "TIKTOK",
        username: "jake",
      }),
    ).toEqual({ username: "jake", displayName: null });
  });
});

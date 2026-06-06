/**
 * deriveEmbed must produce a playable Instagram /embed/ iframe for every common
 * permalink shape — not just /reel|/p at the path root. Regression for the
 * user-reported "reference video won't play": a pasted /reels/<id>/ or
 * /<username>/reel/<id>/ link fell through to the dead-thumbnail branch.
 */
import { describe, it, expect } from "vitest";
import { deriveEmbed } from "@/lib/planner/reference-video";

const ig = (videoUrl: string) => deriveEmbed({ platform: "INSTAGRAM", videoUrl });

describe("deriveEmbed — Instagram permalink forms", () => {
  it("plays /reel/<id>/ (canonical)", () => {
    const e = ig("https://www.instagram.com/reel/ABC123/");
    expect(e.kind).toBe("instagram");
    expect((e as { embedUrl: string }).embedUrl).toBe("https://www.instagram.com/reel/ABC123/embed/");
  });

  it("plays /reels/<id>/ (plural — previously broke → thumbnail)", () => {
    const e = ig("https://www.instagram.com/reels/ABC123/");
    expect(e.kind).toBe("instagram");
    expect((e as { embedUrl: string }).embedUrl).toBe("https://www.instagram.com/reel/ABC123/embed/");
  });

  it("plays the profile-scoped /<username>/reel/<id>/ form (previously broke)", () => {
    const e = ig("https://www.instagram.com/writingwitheason/reel/ABC123/");
    expect(e.kind).toBe("instagram");
    expect((e as { embedUrl: string }).embedUrl).toBe("https://www.instagram.com/reel/ABC123/embed/");
  });

  it("plays /p/<id>/ and rebuilds a /p/ embed", () => {
    const e = ig("https://www.instagram.com/p/XYZ_9/?utm_source=ig_web");
    expect(e.kind).toBe("instagram");
    expect((e as { embedUrl: string }).embedUrl).toBe("https://www.instagram.com/p/XYZ_9/embed/");
  });

  it("still rejects a spoofed host (security preserved)", () => {
    // host is evil.example, not instagram.com → never an IG embed.
    expect(ig("https://evil.example/instagram.com/reel/abc").kind).toBe("thumbnail-fallback");
  });

  it("non-permalink IG URL (profile root) → thumbnail-fallback", () => {
    expect(ig("https://www.instagram.com/writingwitheason/").kind).toBe("thumbnail-fallback");
  });

  it("null / non-http input → thumbnail-fallback", () => {
    expect(ig("").kind).toBe("thumbnail-fallback");
    expect(deriveEmbed({ platform: "INSTAGRAM", videoUrl: null }).kind).toBe("thumbnail-fallback");
  });
});

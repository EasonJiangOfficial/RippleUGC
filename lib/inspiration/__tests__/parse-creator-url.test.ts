import { describe, it, expect } from "vitest";
import { parseCreatorInput } from "@/lib/inspiration/parse-creator-url";

describe("parseCreatorInput — Instagram URLs", () => {
  it("parses a plain profile URL", () => {
    expect(parseCreatorInput("https://www.instagram.com/babblershii/")).toEqual({
      platform: "INSTAGRAM",
      handle: "babblershii",
    });
  });

  it("parses a profile URL without trailing slash", () => {
    expect(parseCreatorInput("https://instagram.com/MKBHD")).toEqual({
      platform: "INSTAGRAM",
      handle: "mkbhd",
    });
  });

  it("parses a protocol-less profile URL", () => {
    expect(parseCreatorInput("instagram.com/babblershii")).toEqual({
      platform: "INSTAGRAM",
      handle: "babblershii",
    });
  });

  it("rejects a reel URL with no embedded handle in path[0]", () => {
    const result = parseCreatorInput("https://www.instagram.com/reel/Cabc/");
    expect("error" in result && result.error).toMatch(/post\/reel/);
  });

  it("rejects a /p/ post URL", () => {
    const result = parseCreatorInput("https://instagram.com/p/Cxyz/");
    expect("error" in result && result.error).toBeTruthy();
  });

  it("preserves dots and underscores in the handle", () => {
    expect(
      parseCreatorInput("https://www.instagram.com/some.user_name/"),
    ).toEqual({ platform: "INSTAGRAM", handle: "some.user_name" });
  });

  // codex-review-P1: reserved IG paths
  it("rejects /accounts/login URLs", () => {
    const result = parseCreatorInput(
      "https://www.instagram.com/accounts/login/",
    );
    expect("error" in result && result.error).toMatch(/reserved page/i);
  });

  it("rejects /explore URLs", () => {
    const result = parseCreatorInput("https://www.instagram.com/explore/");
    expect("error" in result && result.error).toMatch(/reserved/i);
  });

  it("rejects /about URLs", () => {
    const result = parseCreatorInput("https://www.instagram.com/about/");
    expect("error" in result && result.error).toMatch(/reserved/i);
  });

  it("rejects /developer URLs", () => {
    const result = parseCreatorInput(
      "https://www.instagram.com/developer/",
    );
    expect("error" in result && result.error).toMatch(/reserved/i);
  });
});

describe("parseCreatorInput — TikTok URLs", () => {
  it("parses a profile URL", () => {
    expect(parseCreatorInput("https://www.tiktok.com/@khaby.lame")).toEqual({
      platform: "TIKTOK",
      handle: "khaby.lame",
    });
  });

  it("parses a video URL with handle in path", () => {
    expect(
      parseCreatorInput("https://www.tiktok.com/@khaby.lame/video/123456"),
    ).toEqual({ platform: "TIKTOK", handle: "khaby.lame" });
  });

  it("rejects a /t/ shortlink that has no handle", () => {
    const result = parseCreatorInput("https://www.tiktok.com/t/ZTRabc/");
    expect("error" in result && result.error).toMatch(/@handle/);
  });

  it("rejects a /v/ video link with no handle", () => {
    const result = parseCreatorInput("https://www.tiktok.com/v/12345");
    expect("error" in result && result.error).toBeTruthy();
  });
});

describe("parseCreatorInput — YouTube URLs", () => {
  it("parses an @handle URL", () => {
    expect(parseCreatorInput("https://www.youtube.com/@mkbhd")).toEqual({
      platform: "YOUTUBE",
      handle: "mkbhd",
    });
  });

  it("parses an @handle/videos URL", () => {
    expect(
      parseCreatorInput("https://youtube.com/@MrBeast/videos"),
    ).toEqual({ platform: "YOUTUBE", handle: "mrbeast" });
  });

  it("parses a /c/<name> custom URL", () => {
    expect(parseCreatorInput("https://www.youtube.com/c/MKBHD")).toEqual({
      platform: "YOUTUBE",
      handle: "mkbhd",
    });
  });

  it("parses a /user/<name> legacy URL", () => {
    expect(
      parseCreatorInput("https://www.youtube.com/user/some-user"),
    ).toEqual({ platform: "YOUTUBE", handle: "some-user" });
  });

  it("rejects a /channel/UCxxx URL", () => {
    const result = parseCreatorInput(
      "https://www.youtube.com/channel/UC1234567890",
    );
    expect("error" in result && result.error).toMatch(/channel ID/i);
  });

  it("rejects a /watch?v=… URL", () => {
    const result = parseCreatorInput(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect("error" in result && result.error).toMatch(/channel handle/i);
  });

  it("rejects a /shorts/ URL", () => {
    const result = parseCreatorInput(
      "https://www.youtube.com/shorts/abc123",
    );
    expect("error" in result && result.error).toBeTruthy();
  });

  // codex-review-P1: youtu.be is a shortlink only — never has a channel handle
  it("rejects youtu.be shortlinks even when path looks like a handle", () => {
    const result = parseCreatorInput("https://youtu.be/@foo");
    expect("error" in result && result.error).toMatch(/shortlink|youtu\.be/i);
  });

  it("rejects youtu.be/<videoid>", () => {
    const result = parseCreatorInput("https://youtu.be/dQw4w9WgXcQ");
    expect("error" in result && result.error).toMatch(/shortlink|youtu\.be/i);
  });
});

describe("parseCreatorInput — bare handles", () => {
  it("parses @handle with platformHint", () => {
    expect(parseCreatorInput("@babblershii", "INSTAGRAM")).toEqual({
      platform: "INSTAGRAM",
      handle: "babblershii",
    });
  });

  it("parses a bare username with platformHint", () => {
    expect(parseCreatorInput("MKBHD", "TIKTOK")).toEqual({
      platform: "TIKTOK",
      handle: "mkbhd",
    });
  });

  it("requires platformHint for bare handle", () => {
    const result = parseCreatorInput("@somebody");
    expect("error" in result && result.error).toMatch(/platform/i);
  });

  it("rejects empty input", () => {
    const result = parseCreatorInput("   ");
    expect("error" in result && result.error).toMatch(/required/i);
  });

  it("rejects an input with illegal characters", () => {
    const result = parseCreatorInput("not a handle!", "INSTAGRAM");
    expect("error" in result && result.error).toBeTruthy();
  });
});

describe("parseCreatorInput — unsupported hosts", () => {
  it("returns an error for non-supported hosts", () => {
    const result = parseCreatorInput("https://twitter.com/jack");
    expect("error" in result && result.error).toMatch(/Unsupported host/i);
  });
});

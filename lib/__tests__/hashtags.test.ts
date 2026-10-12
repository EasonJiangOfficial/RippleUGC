import { describe, expect, it } from "vitest";

import {
  MAX_HASHTAGS,
  countHashtags,
  normalizeTags,
  tagTokens,
} from "@/lib/hashtags";

describe("countHashtags", () => {
  it("counts #tags and never @mentions", () => {
    expect(countHashtags("#a #b @nike #c @adidas")).toBe(3);
    expect(countHashtags("@nike @adidas @puma @a @b @c @d")).toBe(0);
  });

  it("ignores plain words and a lone #", () => {
    expect(countHashtags("brand # ugc")).toBe(0);
    expect(countHashtags("")).toBe(0);
  });

  it("lets five hashtags sit beside any number of mentions", () => {
    const value = "#1 #2 #3 #4 #5 @a @b @c";
    expect(countHashtags(value)).toBe(MAX_HASHTAGS);
  });
});

describe("tagTokens", () => {
  it("returns hashtags and mentions in typed order", () => {
    expect(tagTokens("#fyp @nike words #ugc @x")).toEqual([
      "#fyp",
      "@nike",
      "#ugc",
      "@x",
    ]);
  });

  it("is empty for null, blank or tag-free text", () => {
    expect(tagTokens(null)).toEqual([]);
    expect(tagTokens("   ")).toEqual([]);
    expect(tagTokens("no tags here")).toEqual([]);
  });
});

describe("normalizeTags", () => {
  it("keeps @mentions as typed and never prefixes them with #", () => {
    expect(normalizeTags("@nike #ugc")).toBe("@nike #ugc");
  });

  it("prefixes bare words with #", () => {
    expect(normalizeTags("brand ugc")).toBe("#brand #ugc");
  });

  it("caps hashtags at the max but keeps every @mention, in order", () => {
    expect(normalizeTags("#1 @a #2 #3 #4 #5 #6 @b #7")).toBe(
      "#1 @a #2 #3 #4 #5 @b",
    );
  });

  it("drops a lone # or @ and returns null when nothing is left", () => {
    expect(normalizeTags("# @")).toBeNull();
    expect(normalizeTags("   ")).toBeNull();
  });
});

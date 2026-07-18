import { describe, it, expect } from "vitest";
import {
  userAttributionKey,
  systemAttributionKey,
  isUserAttribution,
  isSystemAttribution,
  userIdFromAttribution,
} from "@/lib/usage/attribution";

describe("userAttributionKey", () => {
  it("builds a user:<id> key", () => {
    expect(userAttributionKey("abc123")).toBe("user:abc123");
  });

  it("throws on an empty userId (never a silently-invented empty attribution)", () => {
    expect(() => userAttributionKey("")).toThrow();
  });
});

describe("systemAttributionKey", () => {
  it("builds a system:<reason> key", () => {
    expect(systemAttributionKey("inspiration-embeddings")).toBe("system:inspiration-embeddings");
  });

  it("throws on an empty reason", () => {
    expect(() => systemAttributionKey("")).toThrow();
  });
});

describe("isUserAttribution / isSystemAttribution", () => {
  it("classifies a user:* key correctly", () => {
    expect(isUserAttribution("user:abc")).toBe(true);
    expect(isSystemAttribution("user:abc")).toBe(false);
  });

  it("classifies a system:* key correctly", () => {
    expect(isSystemAttribution("system:reason")).toBe(true);
    expect(isUserAttribution("system:reason")).toBe(false);
  });

  it("neither classifier matches a malformed key", () => {
    expect(isUserAttribution("garbage")).toBe(false);
    expect(isSystemAttribution("garbage")).toBe(false);
  });
});

describe("userIdFromAttribution", () => {
  it("extracts the userId from a user:<id> key", () => {
    expect(userIdFromAttribution("user:abc123")).toBe("abc123");
  });

  it("returns null for a system:* key — never guesses a user out of it", () => {
    expect(userIdFromAttribution("system:some-reason")).toBeNull();
  });

  it("returns null for a malformed/unprefixed key", () => {
    expect(userIdFromAttribution("abc123")).toBeNull();
  });

  it("returns null for a degenerate 'user:' key with an empty id", () => {
    expect(userIdFromAttribution("user:")).toBeNull();
  });
});

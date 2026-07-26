/**
 * Tests for resolvePfmInstagramConnectionType — the env-overridable pin for
 * PFM's `platform_data.instagram.connection_type` (see
 * lib/providers/pfm-instagram-connection.ts). Must default to "instagram"
 * for anything other than the two exact accepted values, and never throw.
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { resolvePfmInstagramConnectionType } from "@/lib/providers/pfm-instagram-connection";

const ORIGINAL_ENV = process.env;

describe("resolvePfmInstagramConnectionType", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("defaults to 'instagram' when unset", () => {
    delete process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE;
    expect(resolvePfmInstagramConnectionType()).toBe("instagram");
  });

  it("returns 'instagram' when explicitly set to 'instagram'", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "instagram";
    expect(resolvePfmInstagramConnectionType()).toBe("instagram");
  });

  it("returns 'facebook' when explicitly set to 'facebook'", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "facebook";
    expect(resolvePfmInstagramConnectionType()).toBe("facebook");
  });

  it("trims whitespace and lowercases before matching", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "FACEBOOK ";
    expect(resolvePfmInstagramConnectionType()).toBe("facebook");
  });

  it("falls back to 'instagram' for an empty string", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "";
    expect(resolvePfmInstagramConnectionType()).toBe("instagram");
  });

  it("falls back to 'instagram' for a garbage value (never throws)", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "nonsense";
    expect(() => resolvePfmInstagramConnectionType()).not.toThrow();
    expect(resolvePfmInstagramConnectionType()).toBe("instagram");
  });
});

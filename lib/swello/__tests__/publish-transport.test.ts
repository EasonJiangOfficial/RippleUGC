import { describe, expect, it } from "vitest";
import { assertLegacyPublishTransport, isLegacyPublishTransport } from "../publish-transport";

describe("persisted publish transport", () => {
  it("preserves null legacy records", () => {
    expect(isLegacyPublishTransport({ publishTransport: null })).toBe(true);
    expect(() => assertLegacyPublishTransport({ publishTransport: null })).not.toThrow();
  });
  it("refuses a dropped projection at runtime as well as at the typed boundary", () => {
    // @ts-expect-error Callers must select the persisted discriminator.
    expect(isLegacyPublishTransport({})).toBe(false);
  });
  it.each(["SWELLO", "UNKNOWN", ""])("refuses %s without consulting a mutable rollout flag", publishTransport => {
    expect(isLegacyPublishTransport({ publishTransport })).toBe(false);
    expect(() => assertLegacyPublishTransport({ publishTransport })).toThrow("non-legacy");
  });
});

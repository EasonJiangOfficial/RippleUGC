/**
 * Tests for lib/engagement/fingerprint.ts
 *
 * The fingerprint module must be:
 *   - Deterministic per seed (same seed → same fingerprint)
 *   - Distinct across seeds (two seeds should usually differ)
 *   - Distinct across platforms for the same seed (IG ≠ TikTok)
 *   - Produce valid init-script strings (no undefined, no exceptions when
 *     stringified)
 */
import { describe, it, expect } from "vitest";
import {
  seededRng,
  getFingerprint,
  buildFingerprintInitScript,
} from "../fingerprint";

describe("seededRng", () => {
  it("produces the same sequence for the same seed", () => {
    const a = seededRng("alpha");
    const b = seededRng("alpha");
    for (let i = 0; i < 10; i++) {
      expect(a()).toBe(b());
    }
  });

  it("produces different sequences for different seeds", () => {
    const a = seededRng("alpha");
    const b = seededRng("beta");
    // At least one of the first 10 values must differ (vanishingly unlikely
    // that both sequences match coincidentally).
    let anyDifferent = false;
    for (let i = 0; i < 10; i++) {
      if (a() !== b()) {
        anyDifferent = true;
        break;
      }
    }
    expect(anyDifferent).toBe(true);
  });

  it("returns values in [0, 1)", () => {
    const rng = seededRng("range-check");
    for (let i = 0; i < 100; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("handles empty-string seed without throwing", () => {
    expect(() => seededRng("")).not.toThrow();
    const rng = seededRng("");
    expect(typeof rng()).toBe("number");
  });
});

describe("getFingerprint", () => {
  it("is deterministic: same seed + platform → same fingerprint", () => {
    const a = getFingerprint("seed-1", "INSTAGRAM");
    const b = getFingerprint("seed-1", "INSTAGRAM");
    expect(a).toEqual(b);
  });

  it("differs across seeds often enough to avoid clustering", () => {
    const fingerprints = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const fp = getFingerprint(`account-${i}`, "INSTAGRAM");
      fingerprints.add(JSON.stringify(fp));
    }
    // Out of 20 accounts, we should see at least ~10 distinct fingerprints
    // given the pool sizes. Less than that = clustering risk.
    expect(fingerprints.size).toBeGreaterThan(10);
  });

  it("produces different fingerprints for IG vs TikTok for same seed", () => {
    const ig = getFingerprint("same-seed", "INSTAGRAM");
    const tt = getFingerprint("same-seed", "TIKTOK");
    // User-agent should differ (mobile Safari vs desktop Chrome)
    expect(ig.userAgent).not.toBe(tt.userAgent);
    expect(ig.userAgent.toLowerCase()).toContain("iphone");
    expect(tt.userAgent.toLowerCase()).toContain("mac");
  });

  it("Instagram fingerprint uses iPhone viewport + Apple GPU", () => {
    const fp = getFingerprint("ig-test", "INSTAGRAM");
    expect(fp.userAgent).toContain("iPhone");
    expect(fp.webglVendor).toBe("Apple Inc.");
    expect(fp.webglRenderer).toContain("Apple");
    // iPhone viewports are narrow and tall (portrait-mode phones)
    expect(fp.viewport.width).toBeLessThan(500);
    expect(fp.viewport.height).toBeGreaterThan(fp.viewport.width);
  });

  it("TikTok fingerprint uses desktop Chrome UA + desktop viewport", () => {
    const fp = getFingerprint("tt-test", "TIKTOK");
    expect(fp.userAgent).toContain("Chrome");
    expect(fp.userAgent).toContain("Macintosh");
    expect(fp.viewport.width).toBeGreaterThanOrEqual(900);
  });

  it("falls back to random fingerprint on null/empty seed", () => {
    const a = getFingerprint(null, "INSTAGRAM");
    const b = getFingerprint(null, "INSTAGRAM");
    // No seed → no guaranteed match (they'll almost always differ because
    // crypto.randomUUID() is called internally).
    expect(a).not.toEqual(b);
  });

  it("returns valid canvasNoise in [0, 1)", () => {
    for (let i = 0; i < 10; i++) {
      const fp = getFingerprint(`seed-${i}`, "INSTAGRAM");
      expect(fp.canvasNoise).toBeGreaterThanOrEqual(0);
      expect(fp.canvasNoise).toBeLessThan(1);
    }
  });

  it("includes valid timezone from a known pool", () => {
    const fp = getFingerprint("tz-test", "INSTAGRAM");
    // IANA timezone format: Region/City
    expect(fp.timezone).toMatch(/^[A-Z][a-z]+\/[A-Z]/);
  });

  it("includes English locale", () => {
    const fp = getFingerprint("locale-test", "INSTAGRAM");
    expect(fp.locale).toMatch(/^en-/);
  });
});

describe("buildFingerprintInitScript", () => {
  it("returns a non-empty string", () => {
    const fp = getFingerprint("script-test", "INSTAGRAM");
    const script = buildFingerprintInitScript(fp);
    expect(typeof script).toBe("string");
    expect(script.length).toBeGreaterThan(100);
  });

  it("embeds the fingerprint values in the script", () => {
    const fp = getFingerprint("embed-test", "TIKTOK");
    const script = buildFingerprintInitScript(fp);
    expect(script).toContain(String(fp.hardwareConcurrency));
    expect(script).toContain(String(fp.deviceMemory));
    expect(script).toContain(fp.webglVendor);
    expect(script).toContain(fp.webglRenderer);
  });

  it("patches navigator.hardwareConcurrency and deviceMemory", () => {
    const fp = getFingerprint("nav-test", "INSTAGRAM");
    const script = buildFingerprintInitScript(fp);
    expect(script).toContain("hardwareConcurrency");
    expect(script).toContain("deviceMemory");
    expect(script).toContain("Object.defineProperty");
  });

  it("patches WebGL getParameter for UNMASKED_VENDOR/RENDERER", () => {
    const fp = getFingerprint("webgl-test", "INSTAGRAM");
    const script = buildFingerprintInitScript(fp);
    expect(script).toContain("WebGLRenderingContext");
    expect(script).toContain("getParameter");
    expect(script).toContain("0x9245"); // UNMASKED_VENDOR_WEBGL
    expect(script).toContain("0x9246"); // UNMASKED_RENDERER_WEBGL
  });

  it("patches canvas toDataURL", () => {
    const fp = getFingerprint("canvas-test", "INSTAGRAM");
    const script = buildFingerprintInitScript(fp);
    expect(script).toContain("HTMLCanvasElement");
    expect(script).toContain("toDataURL");
  });

  it("is valid JavaScript (parseable)", () => {
    // Node's Function constructor parses strict-mode JS. If the script has
    // a syntax error, this will throw.
    const fp = getFingerprint("parse-test", "INSTAGRAM");
    const script = buildFingerprintInitScript(fp);
    expect(() => new Function(script)).not.toThrow();
  });
});

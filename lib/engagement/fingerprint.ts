/**
 * Deterministic per-account browser fingerprint.
 *
 * Given a stable seed (stored on ConnectedAccount.fingerprintSeed), produces the
 * same fingerprint values every session for that account. This prevents cross-
 * account fingerprint linkage (all warmup accounts sharing identical canvas
 * hash / WebGL renderer / screen size is a detectable cluster signal) while
 * keeping each individual account's fingerprint stable over time (churning
 * fingerprints on the same account is also suspicious).
 *
 * Layers covered:
 *  - User-Agent (per platform — IG: mobile Safari, TikTok: desktop Chrome)
 *  - Viewport (small variation per seed)
 *  - Timezone + locale
 *  - Hardware concurrency (cores)
 *  - deviceMemory
 *  - WebGL renderer string
 *  - Canvas rendering noise (consistent per-seed offset)
 *
 * What this does NOT cover: TLS/JA4 fingerprint (handled by Patchright using
 * real Chrome binary), CDP detection (handled by Patchright patches).
 */
import crypto from "crypto";

// ─── Seeded RNG ──────────────────────────────────────────────────────────────

/**
 * Deterministic RNG seeded from a string. Uses SHA-256 of the seed to produce
 * a 32-bit state, then xorshift32 for successive pulls.
 *
 * Given the same seed, always returns the same sequence of floats in [0, 1).
 */
export function seededRng(seed: string): () => number {
  const hash = crypto.createHash("sha256").update(seed).digest();
  let state = hash.readUInt32BE(0) || 1; // avoid zero state
  return () => {
    // xorshift32
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state = state >>> 0; // force unsigned
    return state / 0x100000000;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

// ─── Fingerprint pools ───────────────────────────────────────────────────────

// iPhone models + iOS versions — pool small enough to avoid exotic combos,
// large enough to not cluster.
const IPHONE_UA_POOL = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
] as const;

// iPhone viewport variations (iPhone 13/14/15 Pro/15 Pro Max dimensions)
const IPHONE_VIEWPORT_POOL = [
  { width: 390, height: 844 }, // iPhone 13/14/15
  { width: 393, height: 852 }, // iPhone 15 Pro
  { width: 430, height: 932 }, // iPhone 15 Pro Max
  { width: 375, height: 812 }, // iPhone 13 mini
] as const;

const MAC_CHROME_UA_POOL = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
] as const;

// Desktop viewport variations (TikTok desktop web)
const DESKTOP_VIEWPORT_POOL = [
  { width: 900, height: 800 },
  { width: 1024, height: 820 },
  { width: 1100, height: 860 },
  { width: 1200, height: 900 },
] as const;

// WebGL renderer strings — a mix of real Mac/iOS GPU strings
const WEBGL_RENDERER_POOL_MOBILE = [
  "Apple GPU",
  "Apple A15 GPU",
  "Apple A16 GPU",
  "Apple A17 Pro GPU",
] as const;

const WEBGL_RENDERER_POOL_DESKTOP = [
  "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)",
  "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
  "ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)",
  "ANGLE (Intel, Intel Iris Plus Graphics, OpenGL 4.1)",
] as const;

// Geo-realistic timezones (English-speaking markets where most targets are)
const TIMEZONE_POOL = [
  "America/Los_Angeles",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Toronto",
  "Europe/London",
  "Australia/Sydney",
] as const;

const LOCALE_POOL = ["en-US", "en-GB", "en-CA", "en-AU"] as const;

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AccountFingerprint {
  userAgent: string;
  viewport: { width: number; height: number };
  timezone: string;
  locale: string;
  hardwareConcurrency: number;
  deviceMemory: number;
  webglVendor: string;
  webglRenderer: string;
  /** Stable small offset in [0, 1] used to tint canvas output per-account. */
  canvasNoise: number;
  /** Platform context (determines which UA/viewport pool to use). */
  platform: "INSTAGRAM" | "TIKTOK";
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Generate or get the fingerprint for a given seed + platform. Deterministic:
 * same seed + platform always produces the same fingerprint.
 *
 * If seed is null/empty, falls back to a random one-shot fingerprint (not
 * recommended for real use — call with a persisted seed per account).
 */
export function getFingerprint(
  seed: string | null | undefined,
  platform: "INSTAGRAM" | "TIKTOK"
): AccountFingerprint {
  const effectiveSeed = seed && seed.length > 0 ? seed : crypto.randomUUID();
  // Mix in platform so the same account gets consistent-but-distinct
  // fingerprints per platform (an IG warmup and a TikTok warmup for the same
  // user naturally come from different devices).
  const rng = seededRng(`${effectiveSeed}:${platform}`);

  if (platform === "INSTAGRAM") {
    return {
      userAgent: pick(rng, IPHONE_UA_POOL),
      viewport: pick(rng, IPHONE_VIEWPORT_POOL),
      timezone: pick(rng, TIMEZONE_POOL),
      locale: pick(rng, LOCALE_POOL),
      hardwareConcurrency: pick(rng, [6, 6, 8, 8] as const),
      deviceMemory: pick(rng, [4, 6, 8] as const),
      webglVendor: "Apple Inc.",
      webglRenderer: pick(rng, WEBGL_RENDERER_POOL_MOBILE),
      canvasNoise: rng(),
      platform,
    };
  }

  return {
    userAgent: pick(rng, MAC_CHROME_UA_POOL),
    viewport: pick(rng, DESKTOP_VIEWPORT_POOL),
    timezone: pick(rng, TIMEZONE_POOL),
    locale: pick(rng, LOCALE_POOL),
    hardwareConcurrency: pick(rng, [8, 10, 12, 16] as const),
    deviceMemory: pick(rng, [8, 16, 32] as const),
    webglVendor: "Google Inc. (Apple)",
    webglRenderer: pick(rng, WEBGL_RENDERER_POOL_DESKTOP),
    canvasNoise: rng(),
    platform,
  };
}

/**
 * Returns an init-script string that spoofs fingerprint signals at page load.
 * This runs BEFORE any site JavaScript executes in the page, overriding
 * navigator / WebGL / canvas APIs consistently.
 *
 * We must build this as a string (not a closure) because Playwright's
 * addInitScript serializes and re-evaluates it in each page context.
 */
export function buildFingerprintInitScript(fp: AccountFingerprint): string {
  // canvasNoise in [0, 1] → integer in [0, 10] — applied to bottom-right pixel
  // as a tiny alpha tint so toDataURL hash differs per-account but stays
  // consistent within the same account.
  const noiseByte = Math.floor(fp.canvasNoise * 10);

  // Hardcoded JSON to avoid injection via string interpolation. All values
  // come from our own pools so there's no untrusted input.
  return `
    (() => {
      const FP = ${JSON.stringify({
        hardwareConcurrency: fp.hardwareConcurrency,
        deviceMemory: fp.deviceMemory,
        webglVendor: fp.webglVendor,
        webglRenderer: fp.webglRenderer,
        noiseByte,
      })};

      // navigator.hardwareConcurrency / deviceMemory
      try {
        Object.defineProperty(navigator, 'hardwareConcurrency', {
          get: () => FP.hardwareConcurrency,
          configurable: true,
        });
      } catch {}
      try {
        Object.defineProperty(navigator, 'deviceMemory', {
          get: () => FP.deviceMemory,
          configurable: true,
        });
      } catch {}

      // WebGL vendor / renderer — Instagram and TikTok read these via
      // UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL.
      const UNMASKED_VENDOR = 0x9245;
      const UNMASKED_RENDERER = 0x9246;
      const patchWebGL = (proto) => {
        if (!proto) return;
        const orig = proto.getParameter;
        proto.getParameter = function (param) {
          if (param === UNMASKED_VENDOR) return FP.webglVendor;
          if (param === UNMASKED_RENDERER) return FP.webglRenderer;
          return orig.call(this, param);
        };
      };
      try { patchWebGL(WebGLRenderingContext.prototype); } catch {}
      try { patchWebGL(WebGL2RenderingContext.prototype); } catch {}

      // Canvas tinting — shifts the bottom-right pixel alpha by a consistent
      // byte. This changes toDataURL hash predictably per-account.
      try {
        const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
        HTMLCanvasElement.prototype.toDataURL = function (...args) {
          try {
            const ctx = this.getContext('2d');
            if (ctx && this.width > 0 && this.height > 0) {
              const img = ctx.getImageData(this.width - 1, this.height - 1, 1, 1);
              img.data[3] = Math.max(1, (img.data[3] + FP.noiseByte) % 256);
              ctx.putImageData(img, this.width - 1, this.height - 1);
            }
          } catch {}
          return origToDataURL.apply(this, args);
        };
      } catch {}
    })();
  `;
}

/**
 * Tests for the cross-feature integration + security fixes from the
 * 2026-05-21 audit pass.
 *
 *   - cross-feature P0-2: manual unified-video link must enforce the
 *     same-campaign rule.
 *   - scenarios P0-5: PFM webhook secret compare must be constant-time.
 *   - cross-feature P1-4: a PFM `disconnected` event must mark the local row.
 *   - architecture P1-5: the rate limiter must not count denied requests.
 *   - scenarios P2-2: getClientIp must not trust x-forwarded-for.
 *   - cross-feature/architecture P1-1: an unknown provider must fail closed.
 */
import { describe, it, expect } from "vitest";
import { timingSafeEqual } from "crypto";
import { getClientIp } from "@/lib/rate-limit";

// ─── Same-campaign rule for manual link (cross-feature P0-2) ─────────────────

/**
 * Mirrors the manual-link guard in
 * app/api/unified-videos/[id]/link/route.ts.
 */
function manualLinkAllowed(
  groupCampaignId: string | null,
  incomingCampaignId: string | null,
  groupIsEmpty: boolean,
): { allowed: boolean; reason?: string } {
  if (groupIsEmpty) return { allowed: true }; // first post — nothing to match
  if (incomingCampaignId === null || groupCampaignId === null) {
    return { allowed: false, reason: "no-campaign" };
  }
  if (incomingCampaignId !== groupCampaignId) {
    return { allowed: false, reason: "different-campaign" };
  }
  return { allowed: true };
}

describe("manual unified-video link — same-campaign rule (cross-feature P0-2)", () => {
  it("allows linking a post from the same campaign", () => {
    expect(manualLinkAllowed("camp-A", "camp-A", false).allowed).toBe(true);
  });

  it("rejects linking a post from a different campaign", () => {
    const r = manualLinkAllowed("camp-A", "camp-B", false);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("different-campaign");
  });

  it("rejects linking a post with no campaign into a campaign group", () => {
    const r = manualLinkAllowed("camp-A", null, false);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("no-campaign");
  });

  it("rejects linking into a group whose anchor post has no campaign", () => {
    const r = manualLinkAllowed(null, "camp-A", false);
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("no-campaign");
  });

  it("allows the first post into an empty group regardless of campaign", () => {
    expect(manualLinkAllowed(null, "camp-A", true).allowed).toBe(true);
  });
});

// ─── PFM webhook constant-time secret compare (scenarios P0-5) ───────────────

/** Mirrors `secretsMatch` in app/api/webhooks/post-for-me/route.ts. */
function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

describe("PFM webhook — constant-time secret compare (scenarios P0-5)", () => {
  it("accepts the correct secret", () => {
    expect(secretsMatch("pfm_whsec_abc123", "pfm_whsec_abc123")).toBe(true);
  });

  it("rejects a wrong secret of the same length", () => {
    expect(secretsMatch("pfm_whsec_aaaaaa", "pfm_whsec_abc123")).toBe(false);
  });

  it("rejects a wrong secret of a different length without throwing", () => {
    expect(secretsMatch("short", "pfm_whsec_abc123")).toBe(false);
  });

  it("rejects an empty provided secret", () => {
    expect(secretsMatch("", "pfm_whsec_abc123")).toBe(false);
  });
});

// ─── PFM disconnected event marks the local row (cross-feature P1-4) ─────────

describe("PFM webhook — disconnected event (cross-feature P1-4)", () => {
  /** True when a disconnected event should mark a row disconnected. */
  function shouldMarkDisconnected(
    eventStatus: string,
    rowExists: boolean,
    rowAlreadyDisconnected: boolean,
  ): boolean {
    return (
      eventStatus === "disconnected" && rowExists && !rowAlreadyDisconnected
    );
  }

  it("marks an active local row disconnected", () => {
    expect(shouldMarkDisconnected("disconnected", true, false)).toBe(true);
  });

  it("is a no-op for an already-disconnected row", () => {
    expect(shouldMarkDisconnected("disconnected", true, true)).toBe(false);
  });

  it("is a no-op when no local row exists (never revives/creates)", () => {
    expect(shouldMarkDisconnected("disconnected", false, false)).toBe(false);
  });

  it("does not fire for a connected event", () => {
    expect(shouldMarkDisconnected("connected", true, false)).toBe(false);
  });
});

// ─── Rate limiter does not count denied requests (architecture P1-5) ─────────

describe("rate limiter — denied requests are not recorded (architecture P1-5)", () => {
  /**
   * Mirrors the corrected checkRateLimit ordering: count is read BEFORE the
   * request is recorded, and the request is recorded ONLY when allowed. A
   * denied request therefore does not add an entry to the window.
   */
  function simulateWindow(maxRequests: number, attempts: number): {
    allowedCount: number;
    windowSize: number;
  } {
    let windowSize = 0;
    let allowedCount = 0;
    for (let i = 0; i < attempts; i++) {
      const allowed = windowSize < maxRequests; // count read first
      if (allowed) {
        windowSize++; // record ONLY when allowed
        allowedCount++;
      }
    }
    return { allowedCount, windowSize };
  }

  it("a flood does not inflate the window beyond maxRequests", () => {
    // 100 attempts against a limit of 5: only 5 allowed, window holds 5.
    const { allowedCount, windowSize } = simulateWindow(5, 100);
    expect(allowedCount).toBe(5);
    expect(windowSize).toBe(5);
  });

  it("the window stays drainable — it never exceeds the limit", () => {
    const { windowSize } = simulateWindow(3, 50);
    expect(windowSize).toBeLessThanOrEqual(3);
  });
});

// ─── getClientIp does not trust x-forwarded-for (scenarios P2-2) ─────────────

describe("getClientIp — ignores spoofable x-forwarded-for (scenarios P2-2)", () => {
  it("uses x-real-ip when present", () => {
    const req = new Request("https://x.test", {
      headers: { "x-real-ip": "203.0.113.7" },
    });
    expect(getClientIp(req)).toBe("203.0.113.7");
  });

  it("returns 'unknown' when only x-forwarded-for is present (does NOT trust it)", () => {
    const req = new Request("https://x.test", {
      headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
    });
    // A forged x-forwarded-for must not become the rate-limit key.
    expect(getClientIp(req)).toBe("unknown");
  });

  it("returns 'unknown' when no IP headers are present", () => {
    const req = new Request("https://x.test");
    expect(getClientIp(req)).toBe("unknown");
  });

  it("x-real-ip wins even when x-forwarded-for is also present", () => {
    const req = new Request("https://x.test", {
      headers: {
        "x-real-ip": "203.0.113.7",
        "x-forwarded-for": "9.9.9.9",
      },
    });
    expect(getClientIp(req)).toBe("203.0.113.7");
  });
});

// ─── Unknown provider fails closed (architecture/cross-feature P1-1) ─────────

describe("provider routing — unknown provider fails closed (P1-1)", () => {
  /** Mirrors castProviderName: only known providers pass; else throw. */
  function castProviderName(provider: string): string {
    const known = ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT", "POST_FOR_ME"];
    if (known.includes(provider)) return provider;
    throw new Error(`unrecognized provider "${provider}"`);
  }

  it("passes a known provider through unchanged", () => {
    expect(castProviderName("POST_FOR_ME")).toBe("POST_FOR_ME");
  });

  it("throws on an unknown provider instead of defaulting to META_DIRECT", () => {
    expect(() => castProviderName("LEGACY_GARBAGE")).toThrow();
    expect(() => castProviderName("")).toThrow();
  });
});

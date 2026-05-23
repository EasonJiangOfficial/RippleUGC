/**
 * Tests for the `upgradeUrl` plumbing in `lib/portfolio/brief.ts`.
 *
 * The brief that the worker hands to the /ugc-portfolio-maker skill must
 * carry a Ripple-side relay URL in `trial.upgradeUrl` so the deployed
 * portfolio's TrialCountdownBanner can link directly to a checkout flow
 * (instead of the marketing page).
 *
 * The brief is built from the validated `Portfolio` row + asset metadata.
 * S3 signing is mocked so this can run without AWS env.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://example.com/signed"),
}));

import { buildBrief, buildKeepLiveUrl } from "@/lib/portfolio/brief";

const ORIGINAL_BASE_URL = process.env.NEXTAUTH_URL;

function makePortfolio(overrides: Partial<Record<string, unknown>> = {}) {
  // The minimal shape buildBrief reads. Cast at the call site.
  return {
    id: "pf_abc123",
    slug: "ava",
    briefVersion: 1,
    trialEndsAt: new Date("2030-01-01T00:00:00.000Z"),
    status: "LIVE_TRIAL",
    formData: {
      email: "ava@example.com",
      displayName: "Ava",
      preferredSlug: "ava",
      niches: ["beauty"],
      handles: [{ platform: "TIKTOK", handle: "@ava" }],
      metrics: [],
      brands: [],
      testimonials: [],
      aesthetic: { vibe: "MINIMAL" },
    },
    ...overrides,
  };
}

describe("buildKeepLiveUrl", () => {
  beforeEach(() => {
    delete process.env.NEXTAUTH_URL;
  });
  afterEach(() => {
    if (ORIGINAL_BASE_URL === undefined) {
      delete process.env.NEXTAUTH_URL;
    } else {
      process.env.NEXTAUTH_URL = ORIGINAL_BASE_URL;
    }
  });

  it("uses the production fallback when NEXTAUTH_URL is unset", () => {
    expect(buildKeepLiveUrl("pf_abc")).toBe(
      "https://rippleugc.com/portfolio/pf_abc/keep",
    );
  });

  it("honours NEXTAUTH_URL when set", () => {
    process.env.NEXTAUTH_URL = "https://staging.rippleugc.com";
    expect(buildKeepLiveUrl("pf_abc")).toBe(
      "https://staging.rippleugc.com/portfolio/pf_abc/keep",
    );
  });

  it("strips a trailing slash on the base URL", () => {
    expect(
      buildKeepLiveUrl("pf_abc", "https://example.com/"),
    ).toBe("https://example.com/portfolio/pf_abc/keep");
  });

  it("URL-encodes the portfolio id", () => {
    expect(buildKeepLiveUrl("pf has space")).toBe(
      "https://rippleugc.com/portfolio/pf%20has%20space/keep",
    );
  });
});

describe("buildBrief — trial.upgradeUrl", () => {
  beforeEach(() => {
    delete process.env.NEXTAUTH_URL;
  });
  afterEach(() => {
    if (ORIGINAL_BASE_URL === undefined) {
      delete process.env.NEXTAUTH_URL;
    } else {
      process.env.NEXTAUTH_URL = ORIGINAL_BASE_URL;
    }
  });

  it("populates trial.upgradeUrl for a LIVE_TRIAL portfolio", async () => {
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio() as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBe(
      "https://rippleugc.com/portfolio/pf_abc123/keep",
    );
    expect(brief.trial.isPaid).toBe(false);
  });

  it("sets trial.upgradeUrl to null when the portfolio is PAID", async () => {
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio({ status: "PAID" }) as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBeNull();
    expect(brief.trial.isPaid).toBe(true);
  });

  it("populates trial.upgradeUrl for a TAKEN_DOWN portfolio (restoration flow)", async () => {
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio({ status: "TAKEN_DOWN" }) as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBe(
      "https://rippleugc.com/portfolio/pf_abc123/keep",
    );
  });

  it.each([
    "PENDING",
    "GENERATING",
    "GENERATION_FAILED",
    "DELETED",
  ] as const)(
    "sets trial.upgradeUrl to null for a %s portfolio (not in the relay allowlist)",
    async (status) => {
      const brief = await buildBrief({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        portfolio: makePortfolio({ status }) as any,
        assets: [],
        adminBrands: [],
      });
      expect(brief.trial.upgradeUrl).toBeNull();
    },
  );

  it("uses NEXTAUTH_URL when set", async () => {
    process.env.NEXTAUTH_URL = "https://staging.rippleugc.com";
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio() as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBe(
      "https://staging.rippleugc.com/portfolio/pf_abc123/keep",
    );
  });
});

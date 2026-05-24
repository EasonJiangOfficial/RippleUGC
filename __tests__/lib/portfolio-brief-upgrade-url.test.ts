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

  // Regression guard for the "every regen produces a marketing-link banner"
  // bug. The brief is built while the worker is mid-generation, so the row
  // status is GENERATING (or PENDING / GENERATION_FAILED on retry races) at
  // the moment buildBrief runs. The previous LIVE_TRIAL/TAKEN_DOWN-only
  // allowlist produced `upgradeUrl: null` for every regen output, so the
  // deployed scaffold fell back to the marketing link and creators could
  // not pay from their own banner. The fix populates the URL whenever the
  // portfolio is not yet paid — covering every transient state.
  it.each(["LIVE_TRIAL", "TAKEN_DOWN", "PENDING", "GENERATING", "GENERATION_FAILED"] as const)(
    "populates trial.upgradeUrl for a non-paid %s portfolio (relay handles status defensively)",
    async (status) => {
      const brief = await buildBrief({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        portfolio: makePortfolio({ status }) as any,
        assets: [],
        adminBrands: [],
      });
      expect(brief.trial.upgradeUrl).toBe(
        "https://rippleugc.com/portfolio/pf_abc123/keep",
      );
      expect(brief.trial.isPaid).toBe(false);
    },
  );

  it("sets trial.upgradeUrl to null when the portfolio is DELETED-but-still-isPaid? No: DELETED maps to !isPaid so URL is emitted; the relay short-circuits with a 404 page", async () => {
    // Documenting intent: DELETED is filtered downstream by the relay page
    // (returns NotFoundShell) and API (returns generic 401, enumeration-safe).
    // We emit the URL because the brief contract is "is the creator paid?"
    // and downstream layers own status semantics. The relay never lets a
    // DELETED portfolio reach checkout.
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio({ status: "DELETED" }) as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBe(
      "https://rippleugc.com/portfolio/pf_abc123/keep",
    );
    expect(brief.trial.isPaid).toBe(false);
  });

  // Explicit regression test for the live-HTML bug observed at
  // easonjiang.rippleugc.com: a regenerated portfolio shipped with
  // `upgradeUrl: null`, so the scaffold rendered the marketing link instead
  // of the keep-live relay. Pin the contract for GENERATING explicitly so
  // any future refactor that re-narrows the gate fails loudly.
  it("populates trial.upgradeUrl during a regeneration run (status=GENERATING)", async () => {
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio({ status: "GENERATING" }) as any,
      assets: [],
      adminBrands: [],
      feedback: "Make the hero punchier",
    });
    expect(brief.trial.upgradeUrl).toBe(
      "https://rippleugc.com/portfolio/pf_abc123/keep",
    );
    expect(brief.trial.isPaid).toBe(false);
  });

  it("sets trial.upgradeUrl to null only when the portfolio is PAID", async () => {
    // The semantic contract: PAID is the ONLY status that nulls the URL.
    // Pinning this explicitly so a future allowlist regression is caught.
    const brief = await buildBrief({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      portfolio: makePortfolio({ status: "PAID" }) as any,
      assets: [],
      adminBrands: [],
    });
    expect(brief.trial.upgradeUrl).toBeNull();
    expect(brief.trial.isPaid).toBe(true);
  });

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

// @vitest-environment jsdom
/**
 * Regression coverage for `StepCampaign`'s raw-hex text contrast — the
 * "Join a campaign" tab renders each joinable campaign's monogram avatar
 * with `style={{ backgroundColor: j.color }}` and a hardcoded `text-white`
 * initial (same bug class InviteLandingCard had, fixed in PR #799/#802).
 * A light campaign color (e.g. cream/beige) made that glyph unreadable.
 *
 * The fix computes `readableForeground(j.color)` (lib/brand-theme.ts) and
 * applies it as an inline `color`, which — being an inline style — wins
 * over the hardcoded `text-white` Tailwind class.
 *
 * The "Create your own" tab's preset-color swatch Check icon
 * (`<Check className="text-white" />` over `CAMPAIGN_COLORS`) was audited
 * separately and intentionally left unchanged: every value in
 * `CAMPAIGN_COLORS` (wizard-core.ts) has WCAG luminance well under the 0.6
 * threshold (max ~0.48 for the amber preset), so hardcoded white is
 * readable on all of them today. If a light preset is ever added to that
 * palette, this file is the place to add the same readableForeground
 * treatment to the Check icon.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { StepCampaign } from "@/components/onboarding/StepCampaign";

function mockFetch(impl: (url: string) => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((u: string) => impl(u)) as unknown as typeof fetch);
}
const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
  ({ ok, status, json: async () => body }) as Response;

function joinableCampaign(color: string) {
  return {
    id: "c1",
    name: "Acme",
    description: null,
    color,
    logoUrl: null,
    brandLabel: "Acme Brand",
    niche: null,
    paymentPerVideo: 10,
    basePayMinViews: 0,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    viewBonuses: [],
  };
}

function monogram() {
  // The monogram avatar renders the campaign's first initial with no
  // accessible name/role of its own — find it by its rendered text, same
  // technique as InviteLandingCard.test.tsx.
  return screen.getByText("A");
}

describe("StepCampaign · raw-hex text contrast (joinable-campaign monogram)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("light campaign color: monogram avatar gets DARK ink, not the hardcoded white", async () => {
    mockFetch(async () => res(true, { campaigns: [joinableCampaign("#f5f0e6")] }));
    render(<StepCampaign onCreated={() => {}} />);

    await waitFor(() => expect(monogram()).toBeTruthy());
    expect(monogram()).toHaveStyle({
      backgroundColor: "#f5f0e6",
      color: "#1a1a1a",
    });
  });

  it("dark campaign color: monogram avatar gets WHITE text", async () => {
    mockFetch(async () => res(true, { campaigns: [joinableCampaign("#111111")] }));
    render(<StepCampaign onCreated={() => {}} />);

    await waitFor(() => expect(monogram()).toBeTruthy());
    expect(monogram()).toHaveStyle({
      backgroundColor: "#111111",
      color: "#ffffff",
    });
  });

  it("malformed campaign color: falls back to white text (readableForeground's invalid-hex default)", async () => {
    mockFetch(async () => res(true, { campaigns: [joinableCampaign("not-a-color")] }));
    render(<StepCampaign onCreated={() => {}} />);

    await waitFor(() => expect(monogram()).toBeTruthy());
    expect(monogram()).toHaveStyle({ color: "#ffffff" });
  });
});

describe("StepCampaign · required platforms (owner request 2026-07-22)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows a Requires badge row for each brand-required platform, Facebook labeled 'Facebook Reels'", async () => {
    mockFetch(async () =>
      res(true, {
        campaigns: [
          { ...joinableCampaign("#111111"), requiredPlatforms: ["INSTAGRAM", "FACEBOOK"] },
        ],
      }),
    );
    render(<StepCampaign onCreated={() => {}} />);

    const badges = await screen.findByTestId("joinable-required-platforms-c1");
    expect(badges).toHaveTextContent("Instagram");
    expect(badges).toHaveTextContent("Facebook Reels");
  });

  it("renders no Requires row when the campaign has no required platforms", async () => {
    mockFetch(async () => res(true, { campaigns: [joinableCampaign("#111111")] }));
    render(<StepCampaign onCreated={() => {}} />);

    await waitFor(() => expect(monogram()).toBeTruthy());
    expect(screen.queryByTestId("joinable-required-platforms-c1")).toBeNull();
  });
});

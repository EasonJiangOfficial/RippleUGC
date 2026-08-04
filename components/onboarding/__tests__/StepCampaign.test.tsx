// @vitest-environment jsdom
/**
 * Regression coverage for `StepCampaign`'s joinable-campaign monogram.
 *
 * HISTORY, and why this guard is now INVERTED rather than removed. The row
 * used to paint the monogram with `style={{ backgroundColor: j.color }}` and
 * a hardcoded `text-white` initial (same bug class InviteLandingCard had,
 * fixed in PR #799/#802): a light campaign color (cream/beige) made the glyph
 * unreadable. That was patched by computing `readableForeground(j.color)` and
 * applying it as an inline `color`, and these tests pinned that computation.
 *
 * The V2.1 restyle (plan unit 6.5) replaced the hand-rolled plate with the
 * shared `components/ui/Avatar` primitive, which paints the monogram on
 * design-system tokens and never lets a caller-supplied hex reach the DOM.
 * The unreadable-glyph bug is now structurally impossible instead of
 * arithmetically avoided — so the assertion flips from "the computed
 * foreground is correct" to "no raw campaign hex is painted at all". Deleting
 * the coverage would have left the regression unguarded; a light-color case is
 * still exercised below.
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
  // `ui/Avatar` renders the campaign's initials (two letters for a
  // single-word name: "Acme" → "AC") with no accessible name/role of its
  // own — find it by its rendered text, same technique as
  // InviteLandingCard.test.tsx.
  return screen.getByText("AC");
}

describe("StepCampaign · joinable-campaign monogram paints no raw campaign hex", () => {
  beforeEach(() => vi.restoreAllMocks());

  for (const [label, color] of [
    ["light campaign color", "#f5f0e6"],
    ["dark campaign color", "#111111"],
    ["malformed campaign color", "not-a-color"],
  ] as const) {
    it(`${label}: monogram carries no inline background or color`, async () => {
      mockFetch(async () => res(true, { campaigns: [joinableCampaign(color)] }));
      render(<StepCampaign onCreated={() => {}} />);

      await waitFor(() => expect(monogram()).toBeTruthy());
      // The whole bug class needs a caller-supplied hex on the element. The
      // Avatar primitive sets neither, so there is nothing to mis-contrast.
      expect(monogram().style.backgroundColor).toBe("");
      expect(monogram().style.color).toBe("");
      expect(monogram().outerHTML).not.toContain(color);
    });
  }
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

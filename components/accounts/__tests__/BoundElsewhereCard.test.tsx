// @vitest-environment jsdom
/**
 * Component tests for BoundElsewhereCard — the explanatory connect-card
 * state shared by components/onboarding/StepAccounts.tsx (wizard) and
 * app/campaigns/[id]/page.tsx (R1: the campaign-detail connect card, which
 * used to render NOTHING for this outcome — see the file's header comment).
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { BoundElsewhereCard } from "@/components/accounts/BoundElsewhereCard";

describe("BoundElsewhereCard", () => {
  it("renders the platform label and campaign name in the explanatory copy", () => {
    render(
      <BoundElsewhereCard platformLabel="Instagram" campaignName="Growth Push" />,
    );

    expect(
      screen.getByText(/This Instagram account is already connected to/i),
    ).toBeInTheDocument();
    // Curly-quoted campaign name — must appear verbatim, not "another campaign".
    expect(screen.getByText(/“Growth Push”/)).toBeInTheDocument();
    expect(
      screen.getByText(/Move it from the Accounts page, or connect a different Instagram account\./i),
    ).toBeInTheDocument();
  });

  it("renders a different platform's label correctly (no hardcoded platform name)", () => {
    render(
      <BoundElsewhereCard platformLabel="TikTok" campaignName="Q3 Launch" />,
    );

    expect(
      screen.getByText(/This TikTok account is already connected to/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/“Q3 Launch”/)).toBeInTheDocument();
    expect(screen.queryByText(/Instagram/i)).not.toBeInTheDocument();
  });

  it("exposes role=status so assistive tech announces the state change", () => {
    render(<BoundElsewhereCard platformLabel="Facebook" campaignName="Camp A" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("renders the caller's already-resolved fallback text verbatim (no null-name special-casing)", () => {
    // Callers pre-resolve `campaignName ?? "another campaign"` before
    // passing it down (see StepAccounts.tsx / campaigns/[id]/page.tsx) — the
    // component itself never sees null and must not double-apply a fallback.
    render(
      <BoundElsewhereCard platformLabel="YouTube" campaignName="another campaign" />,
    );
    expect(screen.getByText(/“another campaign”/)).toBeInTheDocument();
  });

  // C3 (round 2): the R3 slot_occupied outcome needs its OWN copy — the
  // account isn't actually connected to `campaignName` (that's the REQUESTED
  // campaign, not a campaign the account is bound to), so the
  // bound_elsewhere "already connected to X" copy would be misleading.
  describe("reason: slot_occupied", () => {
    it("renders distinct 'connected but not attached' copy, NOT the bound_elsewhere 'already connected to' copy", () => {
      render(
        <BoundElsewhereCard
          platformLabel="Instagram"
          campaignName="Growth Push"
          reason="slot_occupied"
        />,
      );
      expect(
        screen.getByText(/This Instagram account is connected but not attached to/i),
      ).toBeInTheDocument();
      expect(screen.getByText(/“Growth Push”/)).toBeInTheDocument();
      // The misleading bound_elsewhere phrasing must NOT appear.
      expect(
        screen.queryByText(/already connected to/i),
      ).not.toBeInTheDocument();
    });

    it("does not say 'move it' (the bound_elsewhere remedy) — slot_occupied's remedy is assign/move the OTHER account", () => {
      render(
        <BoundElsewhereCard
          platformLabel="TikTok"
          campaignName="Q3 Launch"
          reason="slot_occupied"
        />,
      );
      expect(
        screen.getByText(/This UGC deal already has a TikTok account/i),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/connect a different TikTok account/i),
      ).not.toBeInTheDocument();
    });

    it("still exposes role=status", () => {
      render(
        <BoundElsewhereCard
          platformLabel="Facebook"
          campaignName="Camp A"
          reason="slot_occupied"
        />,
      );
      expect(screen.getByRole("status")).toBeInTheDocument();
    });
  });

  it("defaults to bound_elsewhere copy when `reason` is omitted (backward compatible with pre-C3 callers)", () => {
    render(
      <BoundElsewhereCard platformLabel="Instagram" campaignName="Growth Push" />,
    );
    // Must be the ORIGINAL copy, not the new slot_occupied variant.
    expect(
      screen.getByText(/This Instagram account is already connected to/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/connected but not attached/i),
    ).not.toBeInTheDocument();
  });

  it("renders bound_elsewhere copy when `reason` is explicitly passed as 'bound_elsewhere'", () => {
    render(
      <BoundElsewhereCard
        platformLabel="Instagram"
        campaignName="Growth Push"
        reason="bound_elsewhere"
      />,
    );
    expect(
      screen.getByText(/This Instagram account is already connected to/i),
    ).toBeInTheDocument();
  });
});

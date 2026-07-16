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
});

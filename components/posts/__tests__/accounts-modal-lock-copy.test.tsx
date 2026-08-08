// @vitest-environment jsdom
/**
 * components/posts/__tests__/accounts-modal-lock-copy.test.tsx
 *
 * THE DEFECT THIS PINS: the accounts modal's locked panel used to hardcode
 * "Connect accounts after your campaign" / "Set up a campaign first". That was
 * true while the surface had exactly ONE prerequisite. On 2026-08-08 it grew a
 * second (the partner call, for the plans where a human publishes), and the
 * hardcoded copy became a flat lie for anyone held by the new rule — it would
 * tell a creator who ALREADY had a campaign to go and set one up, with a CTA
 * pointing at /campaigns where there is nothing left to do.
 *
 * The panel now derives its heading, body and CTA from `navLockStep`, which is
 * the same function that decides whether the lock applies at all. That makes
 * "the lock" and "the reason shown for the lock" the same fact rather than two
 * facts that can disagree.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { AccountsModal } from "@/components/posts/AccountsModal";
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

// The UNLOCKED branch renders the real accounts list, which needs a
// ToastProvider and fires network calls. This suite is about the LOCKED
// panel's copy, so the unlocked half is stubbed exactly as the sibling
// accounts-modal suite does — "no lock rendered" is still fully observable.
vi.mock("@/components/accounts/AccountsContent", () => ({
  AccountsContent: () => <div data-testid="accounts-content">accounts</div>,
}));
vi.mock("@/components/posts/DriveAutoPostSettings", () => ({
  DriveAutoPostSettings: () => <div data-testid="drive-settings">drive form</div>,
}));

afterEach(cleanup);

const base = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  requiresDrive: false,
};

function open(steps: ReturnType<typeof buildCreatorOnboardingRoadmap>["steps"]) {
  return render(
    <AccountsModal open onClose={() => {}} roadmapSteps={steps} />,
  );
}

describe("the locked panel names the step that is ACTUALLY blocking", () => {
  it("no campaign → campaign copy and the campaign CTA (unchanged behaviour)", () => {
    const steps = buildCreatorOnboardingRoadmap(base).steps;
    open(steps);
    const panel = screen.getByTestId("accounts-modal-locked");
    expect(panel).toBeInTheDocument();
    expect(screen.getByText("Set up your campaign first")).toBeInTheDocument();
    expect(
      panel.querySelector("[data-blocked-by='campaign']"),
    ).not.toBeNull();
    expect(screen.getByRole("link", { name: /Set up your campaign/ })).toHaveAttribute(
      "href",
      "/campaigns",
    );
  });

  it("campaign done but the partner call outstanding → PARTNER CALL copy, not campaign copy", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      partnerCallRequired: true,
      partnerCallSatisfied: false,
    }).steps;
    open(steps);
    expect(screen.getByText("Book your partner call first")).toBeInTheDocument();
    expect(
      screen.getByTestId("accounts-modal-locked").querySelector(
        "[data-blocked-by='partner-call']",
      ),
    ).not.toBeNull();
    // The exact lie this test exists to prevent.
    expect(screen.queryByText(/Set up a campaign first/i)).toBeNull();
    expect(screen.getByRole("link", { name: /Book your partner call/ })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("both prerequisites met → the panel is gone and the accounts content renders", () => {
    const steps = buildCreatorOnboardingRoadmap({
      ...base,
      campaignCount: 1,
      partnerCallRequired: true,
      partnerCallSatisfied: true,
    }).steps;
    open(steps);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });

  it("a plan with no partner call is unaffected once the campaign exists", () => {
    const steps = buildCreatorOnboardingRoadmap({ ...base, campaignCount: 1 }).steps;
    open(steps);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });

  it("STILL fails open on an empty roadmap (a lock must never flash while loading)", () => {
    open([]);
    expect(screen.queryByTestId("accounts-modal-locked")).toBeNull();
  });
});

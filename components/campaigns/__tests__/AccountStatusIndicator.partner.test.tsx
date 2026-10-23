// @vitest-environment jsdom
/**
 * AccountStatusIndicator — PARTNER handles (the retired boosted rail) are
 * read-only. Spec change 2026-10-21: boosted posting ended, so they no longer
 * wear the boosted mark. Never expired, never reconnect, never "coming soon".
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";

describe("AccountStatusIndicator — partner-managed handle", () => {
  it("shows no boosted mark for provider PARTNER any more", () => {
    const { container } = render(
      <AccountStatusIndicator
        expired={false}
        provider="PARTNER"
        usernameLabel="@ripple_ig"
      />,
    );
    expect(screen.getByText("@ripple_ig")).toBeTruthy();
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
    expect(container.textContent).not.toMatch(/boosted/i);
  });

  it("shows no boosted mark on a normal account row", () => {
    render(
      <AccountStatusIndicator
        expired={false}
        provider="POST_FOR_ME"
        usernameLabel="@self_ig"
      />,
    );
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
  });

  it("never shows a reconnect/expired label on a PARTNER row, even if expired is true", () => {
    render(
      <AccountStatusIndicator
        expired={true}
        provider="PARTNER"
        usernameLabel="@ripple_tt"
      />,
    );
    expect(screen.queryByText("Needs Reconnect")).toBeNull();
    expect(screen.queryByText("Token Expired")).toBeNull();
  });

  it("does not say coming soon", () => {
    const { container } = render(
      <AccountStatusIndicator
        expired={false}
        provider="PARTNER"
        usernameLabel="@ripple_ig"
      />,
    );
    expect(container.textContent).not.toMatch(/coming\s*soon/i);
  });
});

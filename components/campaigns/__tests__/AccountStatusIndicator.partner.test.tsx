// @vitest-environment jsdom
/**
 * AccountStatusIndicator — PARTNER handles are read-only. The chip is
 * "Managed by the Ripple team". Never expired, never reconnect, never
 * "coming soon".
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";

describe("AccountStatusIndicator — partner-managed handle", () => {
  it("shows the managed-by-Ripple chip for provider PARTNER", () => {
    render(
      <AccountStatusIndicator
        expired={false}
        provider="PARTNER"
        usernameLabel="@ripple_ig"
      />,
    );
    expect(screen.getByText("@ripple_ig")).toBeTruthy();
    expect(screen.getByText("Managed by the Ripple team")).toBeTruthy();
  });

  it("never shows a reconnect/expired label on a PARTNER row, even if expired is true", () => {
    render(
      <AccountStatusIndicator
        expired={true}
        provider="PARTNER"
        usernameLabel="@ripple_tt"
      />,
    );
    expect(screen.getByText("Managed by the Ripple team")).toBeTruthy();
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

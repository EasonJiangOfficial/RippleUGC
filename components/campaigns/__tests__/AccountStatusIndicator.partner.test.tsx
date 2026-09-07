// @vitest-environment jsdom
/**
 * AccountStatusIndicator — PARTNER handles are read-only. The chip is the
 * SHARED BoostedMark (components/posts/BoostedMark.tsx), the same graphic the
 * Your Accounts card uses, with the managed-by-Ripple copy on hover. Never
 * expired, never reconnect, never "coming soon".
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { BOOSTED_MANAGED_BY_RIPPLE } from "@/lib/plan/boosted-campaigns";

describe("AccountStatusIndicator — partner-managed handle", () => {
  it("shows the shared boosted mark for provider PARTNER, with the managed-by copy on hover", () => {
    const { container } = render(
      <AccountStatusIndicator
        expired={false}
        provider="PARTNER"
        usernameLabel="@ripple_ig"
      />,
    );
    expect(screen.getByText("@ripple_ig")).toBeTruthy();
    const mark = screen.getByTestId("boosted-mark");
    expect(mark.getAttribute("title")).toBe(BOOSTED_MANAGED_BY_RIPPLE);
    expect(container.textContent).not.toMatch(/Managed by the Ripple team/);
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
    expect(screen.getByTestId("boosted-mark")).toBeTruthy();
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

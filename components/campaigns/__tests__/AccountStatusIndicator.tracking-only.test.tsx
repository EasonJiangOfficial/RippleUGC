// @vitest-environment jsdom
/**
 * AccountStatusIndicator — a tracking-only account (added by username,
 * provider PUBLIC_HANDLE) wears the "Tracking only" chip and is NEVER shown
 * as expired or needing a reconnect: it never held a credential.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";

describe("AccountStatusIndicator — tracking-only handle", () => {
  it("shows the Tracking only chip beside the handle", () => {
    render(
      <AccountStatusIndicator expired={false} provider="PUBLIC_HANDLE" usernameLabel="@maya" />,
    );
    expect(screen.getByText("@maya")).toBeTruthy();
    expect(screen.getByTestId("tracking-only-badge").textContent).toBe("Tracking only");
  });

  it("never shows an expired or reconnect state, even if expired is true", () => {
    const { container } = render(
      <AccountStatusIndicator expired provider="PUBLIC_HANDLE" usernameLabel="@maya" />,
    );
    expect(container.textContent).not.toMatch(/expired|reconnect/i);
    expect(container.querySelector(".bg-\\[var\\(--color-danger\\)\\]")).toBeNull();
  });

  it("a login account shows no chip", () => {
    render(
      <AccountStatusIndicator expired={false} provider="POST_FOR_ME" usernameLabel="@maya" />,
    );
    expect(screen.queryByTestId("tracking-only-badge")).toBeNull();
  });
});

// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountReconnectBanner } from "../AccountReconnectBanner";

describe("AccountReconnectBanner", () => {
  it("renders null when no token error", () => {
    const { container } = render(
      <AccountReconnectBanner logs={[{ level: "INFO", message: "Published" }]} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows reconnect CTA for instagram token failure", () => {
    render(
      <AccountReconnectBanner
        logs={[
          {
            level: "ERROR",
            message:
              "Recovered stuck INSTAGRAM @daniel — PFM reports failure: Error validating access token: session has been invalidated",
          },
        ]}
      />,
    );
    expect(screen.getByText(/Reconnect Instagram/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Accounts/i })).toHaveAttribute("href", "/tools?tab=accounts");
  });
});

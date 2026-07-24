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
    expect(screen.getByRole("link", { name: /Go to Accounts/i })).toHaveAttribute("href", "/accounts");
    expect(
      screen.getByText(/login session expired or was invalidated by Meta/i),
    ).toBeInTheDocument();
  });

  it("shows the missing-Page-permissions copy for the never-granted-permission shape, not the session-expired copy", () => {
    render(
      <AccountReconnectBanner
        logs={[
          {
            level: "ERROR",
            message:
              "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
          },
        ]}
      />,
    );
    expect(
      screen.getByText(
        /Facebook needs Page permissions that weren.t granted\. Reconnect the account and approve ALL requested permissions — make sure your Facebook Page is selected\./i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/login session expired or was invalidated by Meta/i),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Accounts/i })).toHaveAttribute("href", "/accounts");
  });

  it("keeps the generic session-expired copy for a permission-revoked message (a different Meta shape)", () => {
    render(
      <AccountReconnectBanner
        logs={[
          {
            level: "ERROR",
            message: "(#200) Permission was revoked for this page",
          },
        ]}
      />,
    );
    expect(
      screen.getByText(/login session expired or was invalidated by Meta/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Facebook needs Page permissions that weren.t granted/i),
    ).not.toBeInTheDocument();
  });
});

// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountReconnectBanner } from "../AccountReconnectBanner";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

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
    expect(screen.getByRole("link", { name: /Go to Accounts/i })).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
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
        /Facebook had trouble confirming Page permissions for this post — this is usually temporary and often clears on its own\. Try Retry first; if it keeps failing, reconnect the account and approve ALL requested permissions — make sure your Facebook Page is selected\./i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/login session expired or was invalidated by Meta/i),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Accounts/i })).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
  });

  describe("Meta identity checkpoint (terminal owner action, NOT a reconnect)", () => {
    const VERBATIM_IDENTITY_ERROR =
      "Failed to post to Facebook Confirm your identity before you can publish as this Page";

    it("names the identity confirmation and never tells the creator to reconnect", () => {
      render(
        <AccountReconnectBanner
          logs={[{ level: "ERROR", message: VERBATIM_IDENTITY_ERROR }]}
        />,
      );
      expect(
        screen.getByText(/Confirm your identity with Meta to publish/i),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/reconnecting the account will NOT clear this/i),
      ).toBeInTheDocument();
      // The corrective action is Meta's, not ours.
      expect(
        screen.getByRole("link", { name: /Open Meta Account Quality/i }),
      ).toHaveAttribute("href", "https://business.facebook.com/accountquality");
      expect(screen.queryByRole("link", { name: /Go to Accounts/i })).toBeNull();
      expect(screen.queryByText(/Reconnect your social to publish/i)).toBeNull();
      expect(
        screen.queryByText(/login session expired or was invalidated by Meta/i),
      ).toBeNull();
    });

    it("still shows a reconnect notice alongside it when the post ALSO has a real credential failure", () => {
      render(
        <AccountReconnectBanner
          logs={[
            { level: "ERROR", message: VERBATIM_IDENTITY_ERROR },
            {
              level: "ERROR",
              message:
                "Recovered stuck INSTAGRAM @daniel — PFM reports failure: Error validating access token: session has been invalidated",
            },
          ]}
        />,
      );
      expect(
        screen.getByText(/Confirm your identity with Meta to publish/i),
      ).toBeInTheDocument();
      expect(screen.getByText(/Reconnect Instagram/i)).toBeInTheDocument();
    });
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
      screen.queryByText(/had trouble confirming Page permissions/i),
    ).not.toBeInTheDocument();
  });
});

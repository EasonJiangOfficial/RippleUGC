// @vitest-environment jsdom
/**
 * Dismissing a shell banner is PERMANENT.
 *
 * Owner, twice: "if I exit from an announcment it should not come back", and
 * "even the reconnect banner if I hit x it shouldnt show up for me again".
 *
 * Both dismissible shell banners held `dismissed` in component state, so the X
 * hid the row only until the next remount — which is every reload, every route
 * change that remounts the shell, and every new tab. This asserts the fix at
 * the seam that broke: unmount and mount again, and the banner stays gone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { PostingPausedBanner } from "@/components/PostingPausedBanner";
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { id: "a1", platform: "INSTAGRAM", tokenExpired: true },
      ],
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("PostingPausedBanner dismissal survives a remount", () => {
  it("stays gone after the X, across a full unmount/mount", async () => {
    const first = render(<PostingPausedBanner paused />);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss maintenance notice" }),
    );
    expect(screen.queryByTestId("posting-paused-banner")).toBeNull();
    first.unmount();

    // A reload / route change / new tab, same browser.
    render(<PostingPausedBanner paused />);
    await waitFor(() =>
      expect(screen.queryByTestId("posting-paused-banner")).toBeNull(),
    );
  });
});

describe("ReconnectAccountsBanner dismissal survives a remount", () => {
  it("stays gone after the X even though the accounts are still dead", async () => {
    const first = render(<ReconnectAccountsBanner />);
    await screen.findByTestId("reconnect-accounts-banner");
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss reconnect notice" }),
    );
    expect(screen.queryByTestId("reconnect-accounts-banner")).toBeNull();
    first.unmount();

    render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId("reconnect-accounts-banner")).toBeNull(),
    );
  });
});

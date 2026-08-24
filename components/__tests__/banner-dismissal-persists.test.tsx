// @vitest-environment jsdom
/**
 * Dismissing a shell banner is PERMANENT, and permanent means PER USER.
 *
 * Owner, twice: "if I exit from an announcment it should not come back", and
 * "even the reconnect banner if I hit x it shouldnt show up for me again".
 *
 * Two seams are covered here:
 *  1. REMOUNT, same browser — the original bug: `dismissed` lived in component
 *     state, so the X hid the row only until the next reload / route change /
 *     new tab.
 *  2. FRESH BROWSER, same user — localStorage is per browser, so a dismissal
 *     on a laptop used to come straight back on a phone. The source of truth
 *     is now `User.postingPausedBannerDismissed` /
 *     `User.reconnectBannerDismissed` via GET/PATCH /api/user/profile, with
 *     localStorage kept only as a same-device echo.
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

/** Stands in for the user's row: what a PATCH writes, a later GET reads back. */
let userRow: Record<string, boolean>;

const STALE_ACCOUNTS = [{ id: "a1", platform: "INSTAGRAM", tokenExpired: true }];

/** Number of times the accounts endpoint was hit — the banner's own data load. */
function accountsCalls(): number {
  return (
    global.fetch as unknown as { mock: { calls: unknown[][] } }
  ).mock.calls.filter((c) => String(c[0]) === "/api/accounts").length;
}

beforeEach(() => {
  window.localStorage.clear();
  userRow = {};
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: { method?: string; body?: string }) => {
      if (String(url).startsWith("/api/user/profile")) {
        if (init?.method === "PATCH") {
          Object.assign(userRow, JSON.parse(String(init.body)));
        }
        return Promise.resolve({ ok: true, json: async () => ({ ...userRow }) });
      }
      return Promise.resolve({ ok: true, json: async () => STALE_ACCOUNTS });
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
    await waitFor(() => expect(accountsCalls()).toBe(2));
    await waitFor(() =>
      expect(screen.queryByTestId("reconnect-accounts-banner")).toBeNull(),
    );
  });
});

describe("dismissal is per USER, not per browser", () => {
  it("PostingPausedBanner stays gone in a browser that never saw the X", async () => {
    const first = render(<PostingPausedBanner paused />);
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss maintenance notice" }),
    );
    first.unmount();
    await waitFor(() => expect(userRow.postingPausedBannerDismissed).toBe(true));

    // A DIFFERENT browser: same signed-in user, empty localStorage.
    window.localStorage.clear();
    render(<PostingPausedBanner paused />);
    await waitFor(() =>
      expect(screen.queryByTestId("posting-paused-banner")).toBeNull(),
    );
  });

  it("ReconnectAccountsBanner stays gone in a browser that never saw the X", async () => {
    const first = render(<ReconnectAccountsBanner />);
    await screen.findByTestId("reconnect-accounts-banner");
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss reconnect notice" }),
    );
    first.unmount();
    await waitFor(() => expect(userRow.reconnectBannerDismissed).toBe(true));

    window.localStorage.clear();
    render(<ReconnectAccountsBanner />);
    await waitFor(() => expect(accountsCalls()).toBe(2));
    await waitFor(() =>
      expect(screen.queryByTestId("reconnect-accounts-banner")).toBeNull(),
    );
  });

  it("a banner nobody dismissed still shows in a fresh browser", async () => {
    render(<ReconnectAccountsBanner />);
    expect(await screen.findByTestId("reconnect-accounts-banner")).toBeTruthy();
  });
});

// @vitest-environment jsdom
/**
 * YouTubeDirectReconnectBanner — the visibility rules.
 *
 *   1. Rollout off (`enabled={false}`): renders nothing and FETCHES nothing.
 *   2. Shown only when the server flagged an account (`needsYouTubeDirectReconnect`);
 *      gone once the account is YOUTUBE_DIRECT (the server stops flagging it),
 *      including after a popup reconnect, without a reload.
 *   3. The exact copy, plus a Reconnect control that starts the YouTube connect.
 *   4. Dismissal is the house rule (lib/hooks/useBannerDismissal.ts): PERMANENT
 *      and PER USER, its own column. Owner, 2026-08-23: "even the reconnect
 *      banner if I hit x it shouldnt show up for me again". No TTL, and no
 *      return when another channel is flagged later.
 *   5. Never names the vendor or a "Google project".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { YouTubeDirectReconnectBanner } from "@/components/YouTubeDirectReconnectBanner";

const TESTID = "youtube-direct-reconnect-banner";
const COPY =
  "YouTube posts were delayed by a shared daily limit. Reconnect YouTube once to post on Ripple's own limit.";

const flagged = { id: "ca_shared", platform: "YOUTUBE", provider: "POST_FOR_ME", needsYouTubeDirectReconnect: true };
const converted = { id: "ca_direct", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", needsYouTubeDirectReconnect: false };

/** Stands in for the user's row: what a PATCH writes, a later GET reads back. */
let userRow: Record<string, boolean>;
/** What /api/accounts answers, call by call (the last one repeats). */
let accountResponses: unknown[][];

function calls(path: string, method = "GET"): number {
  return (global.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
    (c) =>
      String(c[0]).startsWith(path) &&
      ((c[1] as { method?: string } | undefined)?.method ?? "GET") === method,
  ).length;
}

beforeEach(() => {
  window.localStorage.clear();
  userRow = {};
  accountResponses = [[flagged]];
  let accountCall = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: { method?: string; body?: string }) => {
      if (String(url).startsWith("/api/user/profile")) {
        if (init?.method === "PATCH") Object.assign(userRow, JSON.parse(String(init.body)));
        return Promise.resolve({ ok: true, json: async () => ({ ...userRow }) });
      }
      const body = accountResponses[Math.min(accountCall++, accountResponses.length - 1)];
      return Promise.resolve({ ok: true, json: async () => body });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("YouTubeDirectReconnectBanner — who sees it", () => {
  it("rollout off: renders nothing and never calls the server", async () => {
    const { container } = render(<YouTubeDirectReconnectBanner enabled={false} />);
    await act(async () => {});
    expect(container.firstChild).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("shows the exact copy and a YouTube Reconnect control for a flagged account", async () => {
    accountResponses = [[flagged, converted]];
    render(<YouTubeDirectReconnectBanner enabled />);
    const banner = await screen.findByTestId(TESTID);
    expect(screen.getByTestId(`${TESTID}-message`).textContent?.replace(/\s+/g, " ").trim()).toContain(COPY);
    const buttons = screen.getAllByTestId("inline-reconnect-button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.getAttribute("data-reconnect-href")).toBe("/api/oauth/youtube");
    expect(banner.textContent).not.toMatch(/post for me|google project/i);
    expect(banner.textContent).not.toContain("—");
  });

  it("shows nothing, and asks nothing about dismissal, when every channel is already direct", async () => {
    accountResponses = [[converted]];
    const { container } = render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(calls("/api/accounts")).toBe(1));
    await act(async () => {});
    expect(container.firstChild).toBeNull();
    expect(calls("/api/user/profile")).toBe(0);
  });

  it("disappears after a popup reconnect converts the account, without a reload", async () => {
    accountResponses = [[flagged], [{ ...flagged, provider: "YOUTUBE_DIRECT", needsYouTubeDirectReconnect: false }]];
    render(<YouTubeDirectReconnectBanner enabled />);
    await screen.findByTestId(TESTID);
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { origin: window.location.origin, data: { type: "oauth_complete" } }),
      );
    });
    await waitFor(() => expect(screen.queryByTestId(TESTID)).toBeNull());
  });
});

describe("YouTubeDirectReconnectBanner — dismissal is permanent and per user", () => {
  async function dismissOnce() {
    const first = render(<YouTubeDirectReconnectBanner enabled />);
    await screen.findByTestId(TESTID);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss YouTube reconnect notice" }));
    expect(screen.queryByTestId(TESTID)).toBeNull();
    await waitFor(() => expect(userRow.youtubeDirectBannerDismissed).toBe(true));
    first.unmount();
  }

  it("the X writes its OWN profile column", async () => {
    await dismissOnce();
    expect(userRow).toEqual({ youtubeDirectBannerDismissed: true });
    expect(calls("/api/user/profile", "PATCH")).toBe(1);
  });

  it("stays gone on remount in the same browser", async () => {
    await dismissOnce();
    render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(calls("/api/accounts")).toBe(2));
    await act(async () => {});
    expect(screen.queryByTestId(TESTID)).toBeNull();
  });

  it("stays gone in a fresh browser, because the profile says dismissed", async () => {
    await dismissOnce();
    window.localStorage.clear();
    render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(calls("/api/accounts")).toBe(2));
    // The profile read starts only after the flagged banner commits, so one
    // act() flush raced it under load (red in a 47k-test gate run at load 47).
    // Wait for that read, then for the dismissed profile to hide the banner.
    await waitFor(() => expect(calls("/api/user/profile")).toBe(2));
    await waitFor(() => expect(screen.queryByTestId(TESTID)).toBeNull());
  });

  it("never comes back: not after time passes, not when another channel is flagged later", async () => {
    await dismissOnce();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
    accountResponses = [[flagged, { ...flagged, id: "ca_new_channel" }]];
    render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(calls("/api/accounts")).toBe(2));
    await act(async () => {});
    expect(screen.queryByTestId(TESTID)).toBeNull();
  });

  it("another banner's dismissal does not hide this one", async () => {
    userRow = { reconnectBannerDismissed: true, tiktokBusinessBannerDismissed: true };
    render(<YouTubeDirectReconnectBanner enabled />);
    expect(await screen.findByTestId(TESTID)).toBeTruthy();
  });
});

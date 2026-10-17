// @vitest-environment jsdom
/**
 * YouTubeDirectReconnectBanner — the visibility rules.
 *
 *   1. Rollout off (`enabled={false}`): renders nothing and FETCHES nothing.
 *   2. Shown only for an account the server flagged (`needsYouTubeDirectReconnect`);
 *      gone once the account is YOUTUBE_DIRECT (the server stops flagging it),
 *      including after a popup reconnect, without a reload.
 *   3. The exact copy, plus a Reconnect control that starts the YouTube connect.
 *   4. Dismiss snoozes THAT account for 7 days, on this device; a different
 *      flagged account still shows; after 7 days it comes back.
 *   5. Never names the vendor or a "Google project".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  YouTubeDirectReconnectBanner,
  YOUTUBE_DIRECT_PROMPT_SNOOZE_MS,
} from "@/components/YouTubeDirectReconnectBanner";

const TESTID = "youtube-direct-reconnect-banner";
const COPY =
  "YouTube posts were delayed by a shared daily limit. Reconnect YouTube once to post on Ripple's own limit.";

const flagged = { id: "ca_shared", platform: "YOUTUBE", provider: "POST_FOR_ME", needsYouTubeDirectReconnect: true };
const converted = { id: "ca_direct", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", needsYouTubeDirectReconnect: false };

function serve(...responses: unknown[][]) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce({ ok: true, json: async () => r });
  fetchMock.mockResolvedValue({ ok: true, json: async () => responses[responses.length - 1] ?? [] });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("YouTubeDirectReconnectBanner", () => {
  it("rollout off: renders nothing and never calls /api/accounts", async () => {
    const fetchMock = serve([flagged]);
    const { container } = render(<YouTubeDirectReconnectBanner enabled={false} />);
    await act(async () => {});
    expect(container.firstChild).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the exact copy and a YouTube Reconnect control for a flagged account", async () => {
    serve([flagged, converted]);
    render(<YouTubeDirectReconnectBanner enabled />);
    const banner = await screen.findByTestId(TESTID);
    expect(screen.getByTestId(`${TESTID}-message`).textContent?.replace(/\s+/g, " ").trim()).toContain(COPY);
    const buttons = screen.getAllByTestId("inline-reconnect-button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.getAttribute("data-reconnect-href")).toBe("/api/oauth/youtube");
    expect(banner.textContent).not.toMatch(/post for me|google project/i);
    expect(banner.textContent).not.toContain("—");
  });

  it("shows nothing when every YouTube account is already YOUTUBE_DIRECT", async () => {
    const fetchMock = serve([converted]);
    const { container } = render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("disappears after a popup reconnect converts the account, without a reload", async () => {
    serve([flagged], [{ ...flagged, provider: "YOUTUBE_DIRECT", needsYouTubeDirectReconnect: false }]);
    render(<YouTubeDirectReconnectBanner enabled />);
    await screen.findByTestId(TESTID);
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { origin: window.location.origin, data: { type: "oauth_complete" } }),
      );
    });
    await waitFor(() => expect(screen.queryByTestId(TESTID)).toBeNull());
  });

  it("dismiss snoozes that account for 7 days, then it returns", async () => {
    serve([flagged]);
    const first = render(<YouTubeDirectReconnectBanner enabled />);
    await screen.findByTestId(TESTID);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss YouTube reconnect notice" }));
    expect(screen.queryByTestId(TESTID)).toBeNull();
    expect(window.localStorage.getItem("ripple:youtubeDirectPromptSnoozed:ca_shared")).toMatch(/^\d+$/);
    first.unmount();

    // Next page load, inside the window: still snoozed.
    serve([flagged]);
    const second = render(<YouTubeDirectReconnectBanner enabled />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId(TESTID)).toBeNull();
    second.unmount();

    // 7 days later: back.
    const at = Number(window.localStorage.getItem("ripple:youtubeDirectPromptSnoozed:ca_shared"));
    window.localStorage.setItem(
      "ripple:youtubeDirectPromptSnoozed:ca_shared",
      String(at - YOUTUBE_DIRECT_PROMPT_SNOOZE_MS - 1),
    );
    serve([flagged]);
    render(<YouTubeDirectReconnectBanner enabled />);
    expect(await screen.findByTestId(TESTID)).toBeTruthy();
  });

  it("the snooze is per account: a second flagged channel still shows", async () => {
    window.localStorage.setItem("ripple:youtubeDirectPromptSnoozed:ca_shared", String(Date.now()));
    serve([flagged, { ...flagged, id: "ca_other" }]);
    render(<YouTubeDirectReconnectBanner enabled />);
    expect(await screen.findByTestId(TESTID)).toBeTruthy();
  });
});

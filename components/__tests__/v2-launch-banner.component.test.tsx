// @vitest-environment jsdom
/**
 * The "Ripple V2 is now live" announcement row.
 *
 * Two things can go wrong here and both are expensive:
 *
 *   1. TELLING A CREATOR TO USE A ROOM THEY DO NOT HAVE. Most creators have no
 *      provisioned private channel (`discordSupportChannelUrl: null` is the
 *      COMMON case), so "message us in your private Discord channel" is a lie
 *      for the majority unless the copy adapts. It must never render a Discord
 *      deep link it was not handed one for.
 *   2. THE ANNOUNCEMENT COMING BACK AFTER IT WAS DISMISSED. Dismissal is
 *      permanent and CROSS-DEVICE by owner ruling, so hiding it must reach the
 *      `v2LaunchBannerDismissed` column and must be honoured on a fresh mount
 *      whose localStorage is empty. A localStorage-only dismissal is exactly
 *      the defect this pins.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { V2LaunchBanner } from "@/components/V2LaunchBanner";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const ROW = "v2-launch-banner";
const STORAGE_KEY = "ripple:bannerDismissed:v2Launch";
const CHANNEL_URL =
  "https://discord.com/channels/1521288715736055808/1538082222425251910";

/** Every call this component makes goes to GET/PATCH /api/user/profile. */
function stubProfile(payload: Record<string, unknown>) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true,
      json: async () => payload,
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("the announcement itself", () => {
  it("announces that V2 is live", async () => {
    stubProfile({ discordSupportChannelUrl: null });
    render(<V2LaunchBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).toContain("Ripple V2 is now live.");
  });

  it("reads as an announcement, not a fault: no warning tone, no error words", async () => {
    stubProfile({ discordSupportChannelUrl: null });
    render(<V2LaunchBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).not.toMatch(/error|failed|problem|outage/i);
  });

  it("carries no em dash: the copy guard's rule, pinned at the source", async () => {
    stubProfile({ discordSupportChannelUrl: CHANNEL_URL });
    render(<V2LaunchBanner />);

    const row = await screen.findByTestId(ROW);
    expect(row.textContent ?? "").not.toContain("—");
  });

  it("uses none of the retired vocabulary", async () => {
    stubProfile({ discordSupportChannelUrl: CHANNEL_URL });
    render(<V2LaunchBanner />);

    const row = await screen.findByTestId(ROW);
    expect(row.textContent ?? "").not.toMatch(/premium/i);
  });
});

describe("who is told to use a private Discord channel", () => {
  it("a creator WITH a provisioned room gets a deep link into it", async () => {
    stubProfile({ discordSupportChannelUrl: CHANNEL_URL });
    render(<V2LaunchBanner />);

    const link = await screen.findByRole("link", {
      name: "Message us in your private Discord channel.",
    });
    expect(link.getAttribute("href")).toBe(CHANNEL_URL);
    // Discord is not our app: it opens in its own tab, safely.
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");

    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).toContain("your private Discord channel");
  });

  it("never clamps the message, so the action survives a 390px screen", async () => {
    // The clamp is what put the Discord link behind a More toggle. `line-clamp`
    // is applied by BannerRow ONLY when `collapsible` is set, and the toggle is
    // rendered in the same breath, so the absent toggle is the contract.
    stubProfile({ discordSupportChannelUrl: CHANNEL_URL });
    render(<V2LaunchBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.className).not.toContain("line-clamp");
    expect(screen.queryByRole("button", { name: /^More$/ })).toBeNull();
  });

  it("a creator with NO room is never told to use one, and is routed to /support", async () => {
    stubProfile({ discordSupportChannelUrl: null });
    render(<V2LaunchBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    // THE DEFECT THIS PINS: the promise must not survive the missing room.
    expect(message.textContent).not.toContain("your private Discord channel");
    expect(message.textContent).toMatch(/connect discord/i);

    const link = screen.getByRole("link", { name: "Connect Discord" });
    expect(link.getAttribute("href")).toBe("/support");
    // /support owns the three not-yet-provisioned states; the banner never
    // composes a Discord URL of its own.
    expect(
      screen.queryByRole("link", { name: /private Discord channel/ }),
    ).toBeNull();
    for (const anchor of Array.from(document.querySelectorAll("a"))) {
      expect(anchor.getAttribute("href")).not.toContain("discord.com");
    }
  });

  it("a failed profile read falls back to the no-room copy, never to a dead link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    render(<V2LaunchBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(message.textContent).not.toContain("your private Discord channel");
    expect(
      screen.getByRole("link", { name: "Connect Discord" }).getAttribute("href"),
    ).toBe("/support");
  });
});

describe("dismissal is permanent and follows the creator to another device", () => {
  it("the X writes the COLUMN, not just localStorage", async () => {
    const fetchMock = stubProfile({ discordSupportChannelUrl: null });
    render(<V2LaunchBanner />);
    await screen.findByTestId(ROW);

    await userEvent.click(
      screen.getByLabelText("Dismiss the Ripple V2 announcement"),
    );

    expect(screen.queryByTestId(ROW)).toBeNull();
    const patch = fetchMock.mock.calls.find(
      (call) => (call[1] as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patch, "dismissing must PATCH /api/user/profile").toBeTruthy();
    expect(patch![0]).toBe("/api/user/profile");
    expect(
      JSON.parse((patch![1] as RequestInit).body as string),
    ).toEqual({ v2LaunchBannerDismissed: true });
    // The same-device echo, so the next mount needs no round trip.
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1");
  });

  it("STAYS DISMISSED ACROSS A RELOAD on this device", async () => {
    stubProfile({ discordSupportChannelUrl: null });
    const first = render(<V2LaunchBanner />);
    await screen.findByTestId(ROW);
    await userEvent.click(
      screen.getByLabelText("Dismiss the Ripple V2 announcement"),
    );
    first.unmount();

    // A reload: fresh mount, same browser, localStorage intact.
    render(<V2LaunchBanner />);
    await waitFor(() => expect(screen.queryByTestId(ROW)).toBeNull());
  });

  it("STAYS DISMISSED ON A SECOND DEVICE, where localStorage knows nothing", async () => {
    // The new browser: empty localStorage, but the column says dismissed.
    const fetchMock = stubProfile({
      v2LaunchBannerDismissed: true,
      discordSupportChannelUrl: CHANNEL_URL,
    });
    render(<V2LaunchBanner />);

    await waitFor(() => expect(screen.queryByTestId(ROW)).toBeNull());
    expect(fetchMock).toHaveBeenCalled();
    // And this device caches the answer for next time.
    await waitFor(() =>
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1"),
    );
  });

  it("a creator who has NOT dismissed it still sees it on a new device", async () => {
    stubProfile({
      v2LaunchBannerDismissed: false,
      discordSupportChannelUrl: CHANNEL_URL,
    });
    render(<V2LaunchBanner />);

    expect(await screen.findByTestId(ROW)).toBeTruthy();
  });

  it("costs no request at all once dismissed on this device", async () => {
    window.localStorage.setItem(STORAGE_KEY, "1");
    const fetchMock = stubProfile({ discordSupportChannelUrl: CHANNEL_URL });
    render(<V2LaunchBanner />);

    await waitFor(() => expect(screen.queryByTestId(ROW)).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

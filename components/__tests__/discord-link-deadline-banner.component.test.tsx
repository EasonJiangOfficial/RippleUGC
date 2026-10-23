// @vitest-environment jsdom
/**
 * The "connect Discord by October 15th" row. It threatens removal, so the two
 * defects that matter are showing it to someone it is not addressed to, and
 * bringing it back after it was dismissed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DiscordLinkDeadlineBanner } from "@/components/DiscordLinkDeadlineBanner";

const ROW = "discord-link-deadline-banner";
const STORAGE_KEY = "ripple:bannerDismissed:discordLinkDeadline";
const UNLINKED = { discordLinked: false, adminRole: "USER", role: "CREATOR" };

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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("who sees it", () => {
  it("an unlinked creator sees the deadline and a Connect Discord button into the link route", async () => {
    stubProfile(UNLINKED);
    render(<DiscordLinkDeadlineBanner />);

    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).toContain("October 15th");
    expect(message.textContent).toMatch(/removed from the Ripple Discord/);
    expect(message.textContent).not.toContain("—");

    const button = screen.getByRole("link", { name: "Connect Discord" });
    expect(button.getAttribute("href")).toBe(
      "/api/oauth/discord/link?returnTo=%2Fsettings",
    );
    expect(message.className).not.toContain("line-clamp");
  });

  it.each([
    ["a linked creator", { ...UNLINKED, discordLinked: true }],
    ["an admin", { ...UNLINKED, adminRole: "ADMIN" }],
    ["a brand seat", { ...UNLINKED, role: "BRAND" }],
    ["editor staff", { ...UNLINKED, isEditorStaff: true }],
    ["a coaching-only account", { ...UNLINKED, isCoachingAccount: true }],
    [
      "a creator who already dismissed it elsewhere",
      { ...UNLINKED, discordLinkDeadlineBannerDismissed: true },
    ],
  ])("%s sees nothing", async (_who, payload) => {
    const fetchMock = stubProfile(payload);
    render(<DiscordLinkDeadlineBanner />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("nobody sees it once the deadline has passed", async () => {
    vi.setSystemTime(new Date("2026-10-16T04:00:00Z"));
    const fetchMock = stubProfile(UNLINKED);
    render(<DiscordLinkDeadlineBanner />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("a failed profile read shows nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    render(<DiscordLinkDeadlineBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByTestId(ROW)).toBeNull();
  });
});

describe("dismissal is permanent and follows the creator", () => {
  it("the X writes its own column, not another banner's", async () => {
    const fetchMock = stubProfile(UNLINKED);
    render(<DiscordLinkDeadlineBanner />);
    await screen.findByTestId(ROW);

    await userEvent.click(
      screen.getByLabelText("Dismiss the Discord connection reminder"),
    );

    expect(screen.queryByTestId(ROW)).toBeNull();
    const patch = fetchMock.mock.calls.find(
      (call) => (call[1] as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(patch![0]).toBe("/api/user/profile");
    expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
      discordLinkDeadlineBannerDismissed: true,
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1");
  });

  it("stays dismissed on a second device where localStorage is empty", async () => {
    stubProfile({ ...UNLINKED, discordLinkDeadlineBannerDismissed: true });
    render(<DiscordLinkDeadlineBanner />);
    await waitFor(() =>
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1"),
    );
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("costs no request once dismissed on this device", async () => {
    window.localStorage.setItem(STORAGE_KEY, "1");
    const fetchMock = stubProfile(UNLINKED);
    render(<DiscordLinkDeadlineBanner />);
    await waitFor(() => expect(screen.queryByTestId(ROW)).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

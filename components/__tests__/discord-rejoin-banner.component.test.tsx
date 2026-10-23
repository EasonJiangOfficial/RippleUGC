// @vitest-environment jsdom
/**
 * The "rejoin the Ripple Discord" row: right words and button per variant,
 * nothing for anyone it is not addressed to, and permanent dismissal.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DiscordRejoinBanner } from "@/components/DiscordRejoinBanner";

const ROW = "discord-rejoin-banner";
const STORAGE_KEY = "ripple:bannerDismissed:discordRejoin";
const CREATOR = { adminRole: "USER", role: "CREATOR" };
const NOT_IN_GUILD = { configured: true, linked: true, membershipReason: "not_in_guild", entitled: true };
const NOT_LINKED = { configured: true, linked: false, membershipReason: "not_linked", entitled: true };

function stub(profile: Record<string, unknown>, status: Record<string, unknown> | "fail" = NOT_IN_GUILD) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/discord/link")) {
      return status === "fail"
        ? { ok: false, json: async () => ({}) }
        : { ok: true, json: async () => status };
    }
    return { ok: true, json: async () => profile };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function settle(fetchMock: ReturnType<typeof stub>) {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-16T12:00:00Z"));
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("variants", () => {
  it("A: a linked creator outside the server gets Reconnect Discord into the link route", async () => {
    stub({ ...CREATOR, discordLinked: true });
    render(<DiscordRejoinBanner />);
    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).toContain("You're not in the Ripple Discord.");
    expect(message.textContent).toContain("Reconnect your Discord to be added back.");
    expect(message.textContent).not.toContain("—");
    expect(screen.getByRole("link", { name: "Reconnect Discord" }).getAttribute("href")).toBe(
      "/api/oauth/discord/link?returnTo=%2Fsettings",
    );
  });

  it("B: an unlinked creator after the deadline gets Connect Discord", async () => {
    stub({ ...CREATOR, discordLinked: false }, NOT_LINKED);
    render(<DiscordRejoinBanner />);
    await screen.findByTestId(ROW);
    expect(screen.getByRole("link", { name: "Connect Discord" }).getAttribute("href")).toContain(
      "/api/oauth/discord/link",
    );
  });

  it.each([
    ["C", true, { ...NOT_IN_GUILD, entitled: false }, "then reconnect"],
    ["D", false, { ...NOT_LINKED, entitled: false }, "then connect"],
  ])("%s: free tier is sent to /pricing", async (_v, linked, status, phrase) => {
    stub({ ...CREATOR, discordLinked: linked }, status);
    render(<DiscordRejoinBanner />);
    const message = await screen.findByTestId(`${ROW}-message`);
    expect(message.textContent).toContain(phrase);
    // Honest about who the Discord is for: a trial counts.
    expect(message.textContent).toContain("paid plan or an active trial");
    expect(screen.getByRole("link", { name: "See plans" }).getAttribute("href")).toBe("/pricing");
    // A free account that linked was never let in, so never "you were removed".
    expect(message.textContent).not.toContain("You were removed");
  });
});

describe("who sees nothing", () => {
  it("a member in the server, and it remembers that for the tab", async () => {
    const fetchMock = stub({ ...CREATOR, discordLinked: true }, { ...NOT_IN_GUILD, membershipReason: "member" });
    render(<DiscordRejoinBanner />);
    await settle(fetchMock);
    expect(screen.queryByTestId(ROW)).toBeNull();
    expect(window.sessionStorage.getItem("ripple:discordRejoin:none")).toBe("1");
  });

  it("a creator the deadline row still addresses (before the deadline)", async () => {
    vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    const fetchMock = stub({ ...CREATOR, discordLinked: false }, NOT_LINKED);
    render(<DiscordRejoinBanner />);
    await settle(fetchMock);
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("an admin skips the Discord status read entirely", async () => {
    const fetchMock = stub({ ...CREATOR, adminRole: "ADMIN", discordLinked: true });
    render(<DiscordRejoinBanner />);
    await settle(fetchMock);
    expect(screen.queryByTestId(ROW)).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/discord/link"))).toBe(false);
  });

  it("a failed status read", async () => {
    const fetchMock = stub({ ...CREATOR, discordLinked: true }, "fail");
    render(<DiscordRejoinBanner />);
    await settle(fetchMock);
    expect(screen.queryByTestId(ROW)).toBeNull();
  });
});

describe("dismissal is permanent and follows the creator", () => {
  it("the X writes its own column, not another banner's", async () => {
    const fetchMock = stub({ ...CREATOR, discordLinked: true });
    render(<DiscordRejoinBanner />);
    await screen.findByTestId(ROW);
    await userEvent.click(screen.getByLabelText("Dismiss the Discord rejoin notice"));
    expect(screen.queryByTestId(ROW)).toBeNull();
    const patch = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "PATCH");
    expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({ discordRejoinBannerDismissed: true });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1");
  });

  it("stays dismissed on a second device where localStorage is empty", async () => {
    stub({ ...CREATOR, discordLinked: true, discordRejoinBannerDismissed: true });
    render(<DiscordRejoinBanner />);
    await waitFor(() => expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1"));
    expect(screen.queryByTestId(ROW)).toBeNull();
  });

  it("costs no request once dismissed on this device", async () => {
    window.localStorage.setItem(STORAGE_KEY, "1");
    const fetchMock = stub({ ...CREATOR, discordLinked: true });
    render(<DiscordRejoinBanner />);
    await waitFor(() => expect(screen.queryByTestId(ROW)).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

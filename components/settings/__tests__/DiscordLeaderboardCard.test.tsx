// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { DiscordLeaderboardCard } from "@/components/settings/DiscordLeaderboardCard";

let readOnly = false;
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly }),
}));

const base = {
  connected: true,
  guildName: "Coaching",
  channels: [{ id: "20001", name: "rankings", canPost: true }],
  channelId: null,
  channelName: null,
  paused: false,
  needsReconnect: false,
  deliveryStatus: null,
  lastSentAt: null,
  revision: "original",
};
const scheduled = { ...base, channelId: "20001", channelName: "rankings" };
const fetchMock = vi.fn();

function reply(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  readOnly = false;
});

describe("Discord leaderboard card", () => {
  it("keeps selection as a draft until Save and uses the saved revision", async () => {
    reply(base);
    render(<DiscordLeaderboardCard />);
    expect(await screen.findByText("Daily at 16:00 UTC")).toBeVisible();
    const channel = screen.getByRole("combobox", { name: "Channel" });
    const save = screen.getByRole("button", { name: "Save leaderboard" });
    expect(save).toBeDisabled();

    await pickOption(channel, "#rankings");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(save).toBeEnabled();

    reply({ channelId: "20001", channelName: "rankings", revision: "saved", deliveryStatus: null, lastSentAt: null });
    fireEvent.click(save);
    expect(await screen.findByText("Leaderboard saved.")).toBeVisible();
    const [url, request] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/community/discord-leaderboard");
    expect(request.method).toBe("PUT");
    expect(JSON.parse(request.body)).toEqual({ channelId: "20001", revision: "original" });
    expect(selectedText(channel)).toBe("#rankings");
    expect(save).toBeDisabled();
  });

  it("allows explicit turn-off when Discord channel loading failed", async () => {
    reply({ ...scheduled, channels: null });
    render(<DiscordLeaderboardCard />);
    const channel = await screen.findByRole("combobox", { name: "Channel" });
    expect(selectedText(channel)).toBe("#rankings");
    expect(screen.getByText("Discord channels couldn’t load.")).toBeVisible();
    await pickOption(channel, "Off");

    reply({ channelId: null, channelName: null, revision: "off", deliveryStatus: null, lastSentAt: null });
    fireEvent.click(screen.getByRole("button", { name: "Save leaderboard" }));
    expect(await screen.findByText("Leaderboard turned off.")).toBeVisible();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ channelId: null, revision: "original" });
  });

  it("labels ineligible channels and offers the existing Discord reconnect flow", async () => {
    reply({
      ...base,
      needsReconnect: true,
      channels: [
        { id: "20001", name: "rankings", canPost: false },
        { id: "20002", name: "general", canPost: null },
      ],
    });
    render(<DiscordLeaderboardCard />);
    expect(await screen.findByRole("button", { name: "Reconnect Discord" })).toBeEnabled();
    const options = openOptions(screen.getByRole("combobox", { name: "Channel" }));
    expect(options.map((option) => option.textContent)).toEqual(["Off", "#rankings (missing permissions)", "#general (unverified)"]);
    expect(screen.getByRole("option", { name: "#rankings (missing permissions)" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: "#general (unverified)" })).toHaveAttribute("aria-disabled", "true");
    closeOptions();
    expect(screen.getByRole("button", { name: "Save leaderboard" })).toBeDisabled();
  });

  it("keeps reconnect disabled during read-only sessions", async () => {
    readOnly = true;
    reply({ ...scheduled, channels: null, needsReconnect: true });
    render(<DiscordLeaderboardCard />);
    expect(await screen.findByRole("button", { name: "Reconnect Discord" })).toBeDisabled();
  });

  it("asks for a fresh load after a conflict", async () => {
    reply(base);
    render(<DiscordLeaderboardCard />);
    await pickOption(await screen.findByRole("combobox", { name: "Channel" }), "#rankings");

    reply({ error: "Leaderboard settings changed. Reload them before saving." }, 409);
    fireEvent.click(screen.getByRole("button", { name: "Save leaderboard" }));
    const reload = await screen.findByRole("button", { name: "Reload settings" });
    expect(screen.getByRole("button", { name: "Save leaderboard" })).toBeDisabled();

    reply(scheduled);
    fireEvent.click(reload);
    expect(selectedText(await screen.findByRole("combobox", { name: "Channel" }))).toBe("#rankings");
  });

  it("lets a read-only session see the saved configuration with no edit controls", async () => {
    readOnly = true;
    reply(scheduled);
    render(<DiscordLeaderboardCard />);
    expect(await screen.findByText("Read-only session")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Channel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save leaderboard" })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

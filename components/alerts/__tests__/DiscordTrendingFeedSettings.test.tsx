// @vitest-environment jsdom
/**
 * DiscordTrendingFeedSettings — a failed channel listing is said, never an
 * empty picker (owner, 2026-10-22: "It doesn't show the channel").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { DiscordTrendingFeedSettings } from "@/components/alerts/DiscordTrendingFeedSettings";

function reply(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
}

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DiscordTrendingFeedSettings", () => {
  it("shows the channels when the listing works", async () => {
    fetchMock.mockImplementation(() =>
      reply({ connected: true, channels: [{ id: "c1", name: "general" }], config: null }),
    );
    render(<DiscordTrendingFeedSettings />);
    expect(await screen.findByRole("option", { name: "#general" })).toBeTruthy();
    expect(screen.queryByText("Couldn't load channels")).toBeNull();
  });

  it("shows Couldn't load channels + Retry in place of the picker on listError, and Retry reloads", async () => {
    fetchMock
      .mockImplementationOnce(() => reply({ connected: true, channels: [], listError: "unauthorized", config: null }))
      .mockImplementationOnce(() =>
        reply({ connected: true, channels: [{ id: "c1", name: "general" }], config: null }),
      );
    render(<DiscordTrendingFeedSettings />);
    expect(await screen.findByText("Couldn't load channels")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Channel" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("option", { name: "#general" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Couldn't load channels")).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

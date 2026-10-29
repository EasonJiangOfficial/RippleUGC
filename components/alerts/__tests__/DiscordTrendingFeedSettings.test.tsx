// @vitest-environment jsdom
/**
 * DiscordTrendingFeedSettings — a failed channel listing is said, never an
 * empty picker (owner, 2026-10-22: "It doesn't show the channel").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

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
    const channel = await screen.findByRole("combobox", { name: "Channel" });
    expect(selectedText(channel)).toBe("Select a channel…");
    expect(openOptions(channel).map((o) => o.textContent)).toEqual(["#general"]);
    expect(screen.queryByText("Couldn't load channels")).toBeNull();
  });

  it("a picked channel and cadence reach the PUT", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? reply({ config: null })
        : reply({ connected: true, channels: [{ id: "c1", name: "general" }], config: null }),
    );
    render(<DiscordTrendingFeedSettings />);
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await pickOption(screen.getByRole("combobox", { name: "Channel" }), "#general");
    const cadence = screen.getByRole("combobox", { name: "Cadence" });
    expect(selectedText(cadence)).toBe("Daily");
    expect(openOptions(cadence).map((o) => o.textContent)).toEqual(["Daily", "Weekdays", "Weekly"]);
    fireEvent.click(screen.getByRole("option", { name: "Weekly" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
    );
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(put?.[1]?.body as string)).toMatchObject({
      channelId: "c1",
      channelName: "general",
      cadence: "WEEKLY",
    });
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
    openOptions(await screen.findByRole("combobox", { name: "Channel" }));
    expect(await screen.findByRole("option", { name: "#general" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Couldn't load channels")).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved channel visible on listError, and Save + Enabled cannot fire a doomed PUT", async () => {
    fetchMock.mockImplementation(() =>
      reply({
        connected: true,
        channels: [],
        listError: "unauthorized",
        config: {
          id: "cfg1",
          channelId: "c9",
          channelName: "trending-drops",
          enabled: false,
          cadence: "WEEKDAYS",
          maxPerDrop: 3,
          recencyDays: 14,
          blockedAt: null,
          blockedReason: null,
          blockedDeliveryCount: 0,
        },
      }),
    );
    const { container } = render(<DiscordTrendingFeedSettings />);
    expect(await screen.findByText("#trending-drops")).toBeTruthy();
    expect(screen.getByText("Couldn't load channels")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("switch", { name: "Enable trending video drops" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // No label pointing at a select that is not rendered.
    expect(container.querySelector('label[for="trending-feed-channel"]')).toBeNull();
  });
});

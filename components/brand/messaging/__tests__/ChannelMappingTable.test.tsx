// @vitest-environment jsdom
/**
 * Component tests for the per-creator channel mapping table (Auto Feedback UI).
 *
 * Covers:
 *   - renders a row per creator with a channel dropdown (the app's standard
 *     SelectField) populated from the available-channels list
 *   - selecting a channel PUTs { creatorUserId, channelId, channelName } to the
 *     platform's channels route (the RIGHT creator + channel)
 *   - selecting "— No channel —" DELETEs the mapping for that creator
 *   - dark-mode-correct: the standard dropdown's themed input tokens
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { ChannelMappingTable } from "@/components/brand/messaging/ChannelMappingTable";
import { ToastProvider } from "@/lib/toast-context";
import type {
  AvailableChannel,
  ChannelMapping,
  MessagingCreator,
} from "@/lib/approval/messaging-types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) =>
      React.createElement(tag, props),
    );
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const creators: MessagingCreator[] = [
  { id: "creator-1", name: "Alice", email: "alice@example.com" },
  { id: "creator-2", name: "Bob", email: "bob@example.com" },
];
const channels: AvailableChannel[] = [
  { id: "chan-a", name: "alice-reviews" },
  { id: "chan-b", name: "bob-reviews" },
];

const fetchMock = vi.fn();
const onChanged = vi.fn();

function setup(mappings: ChannelMapping[] = [], pending = false) {
  return render(
    <ToastProvider>
      <ChannelMappingTable
        platform="DISCORD"
        creators={creators}
        channels={channels}
        mappings={mappings}
        pending={pending}
        onChanged={onChanged}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  onChanged.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
});
afterEach(() => vi.unstubAllGlobals());

describe("ChannelMappingTable", () => {
  it("renders one row per creator with a channel select", () => {
    setup();
    expect(screen.getAllByTestId("channel-mapping-row")).toHaveLength(2);
    expect(screen.getByTestId("channel-select-creator-1")).toBeInTheDocument();
    expect(screen.getByTestId("channel-select-creator-2")).toBeInTheDocument();
  });

  it("lists No channel plus every available channel", () => {
    setup();
    expect(
      openOptions(screen.getByTestId("channel-select-creator-1")).map((o) => o.textContent),
    ).toEqual(["No channel", "#alice-reviews", "#bob-reviews"]);
  });

  it("PUTs the right (creator, channel) when a channel is selected", async () => {
    setup();
    await pickOption(screen.getByTestId("channel-select-creator-1"), "#alice-reviews");

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/messaging/discord/channels" &&
          init?.method === "PUT",
      );
      expect(put).toBeTruthy();
      expect(JSON.parse(put?.[1]?.body as string)).toEqual({
        creatorUserId: "creator-1",
        channelId: "chan-a",
        channelName: "alice-reviews",
      });
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it("DELETEs the mapping when '— No channel —' is selected", async () => {
    setup([{ creatorUserId: "creator-1", channelId: "chan-a", channelName: "alice-reviews" }]);

    expect(selectedText(screen.getByTestId("channel-select-creator-1"))).toBe("#alice-reviews");
    await pickOption(screen.getByTestId("channel-select-creator-1"), "No channel");

    await waitFor(() => {
      const del = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/messaging/discord/channels" &&
          init?.method === "DELETE",
      );
      expect(del).toBeTruthy();
      expect(JSON.parse(del?.[1]?.body as string)).toEqual({
        creatorUserId: "creator-1",
      });
    });
    // The "" sentinel never reaches the wire.
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("__select_empty__");
  });

  // Owner 2026-10-29: "the ui need to match". The native glass-input <select>
  // became the app's standard dropdown, so dark-mode correctness now means the
  // trigger is a combobox painted with the themed input tokens.
  it("uses the standard themed dropdown (dark-mode-correct)", () => {
    setup();
    const trigger = screen.getByTestId("channel-select-creator-1");
    expect(trigger).toHaveAttribute("role", "combobox");
    expect(trigger.className).toContain("bg-[var(--input-bg)]");
  });
});

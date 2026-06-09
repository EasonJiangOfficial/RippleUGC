// @vitest-environment jsdom
/**
 * Component tests for the per-creator channel mapping table (Auto Feedback UI).
 *
 * Covers:
 *   - renders a row per creator with a channel <select> populated from the
 *     available-channels list
 *   - selecting a channel PUTs { creatorUserId, channelId, channelName } to the
 *     platform's channels route (the RIGHT creator + channel)
 *   - selecting "— No channel —" DELETEs the mapping for that creator
 *   - dark-mode-correct: glass-input select, themed table border
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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

  it("PUTs the right (creator, channel) when a channel is selected", async () => {
    setup();
    fireEvent.change(screen.getByTestId("channel-select-creator-1"), {
      target: { value: "chan-a" },
    });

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

    fireEvent.change(screen.getByTestId("channel-select-creator-1"), {
      target: { value: "" },
    });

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
  });

  it("uses a themed glass-input select (dark-mode-correct)", () => {
    setup();
    const select = screen.getByTestId("channel-select-creator-1");
    expect(select.className).toContain("glass-input");
  });
});

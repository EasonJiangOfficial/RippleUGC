// @vitest-environment jsdom
/**
 * SharedFeedbackChannelPicker component tests.
 *
 * Covers:
 *  - picking a channel PUTs { channelId, channelName } to the
 *    feedback-channel route and refetches the parent (onChanged)
 *  - picking "Off" PUTs { channelId: null } (turns community posting off)
 *  - the saved channel stays selectable while the live list is pending
 *  - a failed save surfaces an error and does NOT call onChanged
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SharedFeedbackChannelPicker } from "@/components/brand/messaging/SharedFeedbackChannelPicker";
import { ToastProvider } from "@/lib/toast-context";

const fetchMock = vi.fn();

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

const CHANNELS = [
  { id: "chan-1", name: "general" },
  { id: "chan-2", name: "creator-feedback" },
];

function setup(
  overrides: Partial<{
    feedbackChannelId: string | null;
    feedbackChannelName: string | null;
    channels: typeof CHANNELS;
    pending: boolean;
    onChanged: () => void;
  }> = {},
) {
  const onChanged = overrides.onChanged ?? vi.fn();
  render(
    <ToastProvider>
      <SharedFeedbackChannelPicker
        platform="DISCORD"
        channels={overrides.channels ?? CHANNELS}
        pending={overrides.pending ?? false}
        feedbackChannelId={overrides.feedbackChannelId ?? null}
        feedbackChannelName={overrides.feedbackChannelName ?? null}
        onChanged={onChanged}
      />
    </ToastProvider>,
  );
  return { onChanged };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(jsonRes({ ok: true }));
});
afterEach(() => vi.unstubAllGlobals());

describe("SharedFeedbackChannelPicker", () => {
  it("picking a channel PUTs { channelId, channelName } and refetches", async () => {
    const { onChanged } = setup();
    const select = screen.getByTestId("feedback-channel-select-discord");

    fireEvent.change(select, { target: { value: "chan-2" } });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/brand/messaging/discord/feedback-channel",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toEqual({ channelId: "chan-2", channelName: "creator-feedback" });
  });

  it("picking Off PUTs { channelId: null }", async () => {
    const { onChanged } = setup({
      feedbackChannelId: "chan-2",
      feedbackChannelName: "creator-feedback",
    });
    const select = screen.getByTestId("feedback-channel-select-discord");
    expect((select as HTMLSelectElement).value).toBe("chan-2");

    fireEvent.change(select, { target: { value: "" } });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toEqual({ channelId: null, channelName: null });
  });

  it("keeps the saved channel selectable while the live list is pending", () => {
    setup({
      channels: [],
      pending: true,
      feedbackChannelId: "chan-9",
      feedbackChannelName: "old-channel",
    });
    const select = screen.getByTestId(
      "feedback-channel-select-discord",
    ) as HTMLSelectElement;
    expect(select.value).toBe("chan-9");
    expect(screen.getByText("old-channel")).toBeInTheDocument();
    expect(select.disabled).toBe(false);
  });

  it("a failed save does NOT call onChanged", async () => {
    fetchMock.mockResolvedValue(jsonRes({ error: "No DISCORD workspace connected" }, false, 404));
    const { onChanged } = setup();
    fireEvent.change(screen.getByTestId("feedback-channel-select-discord"), {
      target: { value: "chan-1" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (screen.getByTestId("feedback-channel-select-discord") as HTMLSelectElement)
          .disabled,
      ).toBe(false),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });
});

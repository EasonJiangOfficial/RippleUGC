// @vitest-environment jsdom
/**
 * The community "Inspo channel" card (D1 of
 * handoffs/2026-10-22-community-discord-inspo-channel.md): chip per status,
 * immediate saves, Retry re-saves the same channel, Disconnect needs a
 * confirm, the ?inspo= outcome is announced once and stripped, and a
 * read-only "View as" session can change nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

let readOnly = false;
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly }),
}));

import { InspoChannelCard, INSPO_CONNECT_PATH } from "@/components/settings/InspoChannelCard";

const CHANNELS = [
  { id: "111111", name: "inspo", canPost: true },
  { id: "222222", name: "general", canPost: false },
];

function view(over: Record<string, unknown> = {}) {
  return {
    connected: true,
    guildName: "Acme Creators",
    channels: CHANNELS,
    channelId: "111111",
    enabled: true,
    status: "posting",
    ...over,
  };
}

const fetchMock = vi.fn();
function reply(body: unknown, ok = true) {
  return Promise.resolve({ ok, text: () => Promise.resolve(JSON.stringify(body)) });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  readOnly = false;
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", "/settings");
});

async function mount(first: unknown) {
  fetchMock.mockImplementationOnce(() => reply(first));
  render(<InspoChannelCard />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/community/inspo-channel", { cache: "no-store" }));
}

function putBody(): unknown {
  const call = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
  return call ? JSON.parse(call[1].body as string) : undefined;
}

describe("InspoChannelCard", () => {
  it("not connected: one Connect Discord button, no chip; clicking it shows connecting", async () => {
    await mount(view({ connected: false, guildName: null, channels: [], channelId: null, enabled: false, status: "disconnected" }));
    const connect = await screen.findByTestId("inspo-channel-connect");
    expect(screen.queryByTestId("inspo-channel-status")).toBeNull();
    expect(screen.queryByTestId("inspo-channel-select")).toBeNull();
    expect(connect).not.toBeDisabled();
    // The hop itself is window.location.assign(INSPO_CONNECT_PATH); jsdom
    // cannot navigate, so this pins the connecting state it leaves behind.
    fireEvent.click(connect);
    expect(screen.getByTestId("inspo-channel-connect")).toBeDisabled();
    expect(INSPO_CONNECT_PATH).toBe("/api/community/inspo-channel/connect");
  });

  it("posting: Posting chip; switching off PUTs the same channel with enabled=false", async () => {
    await mount(view());
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Posting");
    expect(screen.getByTestId("inspo-channel-guild").textContent).toBe("Acme Creators");
    fetchMock.mockImplementationOnce(() => reply(view({ enabled: false, status: "off" })));
    fireEvent.click(screen.getByTestId("inspo-channel-toggle"));
    await waitFor(() => expect(putBody()).toEqual({ channelId: "111111", enabled: false }));
    await waitFor(() => expect(screen.queryByTestId("inspo-channel-status")).toBeNull());
  });

  it("connected, no channel: no chip, switch locked until a channel is picked; picking one saves it", async () => {
    await mount(view({ channelId: null, enabled: false, status: "off" }));
    await screen.findByTestId("inspo-channel-select");
    expect(screen.queryByTestId("inspo-channel-status")).toBeNull();
    expect(screen.getByTestId("inspo-channel-toggle")).toBeDisabled();
    fetchMock.mockImplementationOnce(() => reply(view()));
    fireEvent.change(screen.getByTestId("inspo-channel-select"), { target: { value: "111111" } });
    await waitFor(() => expect(putBody()).toEqual({ channelId: "111111" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Posting");
  });

  it("missing permission: chip, and Retry re-saves the SAME channel (the stop is cleared by a re-save)", async () => {
    await mount(view({ channelId: "222222", status: "missing_permission" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Missing permission");
    expect(screen.getByTestId("inspo-channel-reconnect")).toBeTruthy();
    fetchMock.mockImplementationOnce(() => reply(view({ channelId: "222222" })));
    fireEvent.click(screen.getByTestId("inspo-channel-retry"));
    await waitFor(() => expect(putBody()).toEqual({ channelId: "222222" }));
  });

  it("a refused save shows the server's message and keeps the old state", async () => {
    await mount(view());
    await screen.findByTestId("inspo-channel-status");
    fetchMock.mockImplementationOnce(() => reply({ error: "That channel is already linked to another feed" }, false));
    fireEvent.change(screen.getByTestId("inspo-channel-select"), { target: { value: "222222" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That channel is already linked to another feed"));
    expect(screen.getByTestId("inspo-channel-status").textContent).toBe("Posting");
  });

  it("Disconnect asks first, then DELETEs and reloads", async () => {
    await mount(view());
    fireEvent.click(await screen.findByTestId("inspo-channel-disconnect"));
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(false);
    fetchMock
      .mockImplementationOnce(() => reply({ ok: true, removed: true }))
      .mockImplementationOnce(() => reply(view({ connected: false, channels: [], channelId: null, enabled: false, status: "disconnected" })));
    fireEvent.click(screen.getByTestId("inspo-channel-disconnect-confirm"));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(true));
    expect(await screen.findByTestId("inspo-channel-connect")).toBeTruthy();
  });

  it("?inspo=<status> is announced once and stripped from the URL", async () => {
    window.history.replaceState(null, "", "/settings?inspo=connected&x=1#top");
    await mount(view());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Discord connected"));
    expect(window.location.search).toBe("?x=1");
    expect(window.location.hash).toBe("#top");
  });

  it("read-only View as: every control is disabled", async () => {
    readOnly = true;
    await mount(view({ status: "missing_permission" }));
    await screen.findByTestId("inspo-channel-status");
    expect(screen.getByTestId("inspo-channel-select")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-toggle")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-retry")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-reconnect")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-disconnect")).toBeDisabled();
  });
});

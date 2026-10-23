// @vitest-environment jsdom
/**
 * The community "Inspo channel" card (D1 of
 * handoffs/2026-10-22-community-discord-inspo-channel.md): chip per status,
 * immediate saves, ONE fix per bad status (Retry re-saves the same channel,
 * Reconnect installs again), Disconnect needs a confirm, the ?inspo= outcome
 * is announced once and stripped, a read-only "View as" session can change
 * nothing, a failed load never looks like "not connected", and keyboard steps
 * through the channel select save once.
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
    recovery: null,
    ...over,
  };
}

const fetchMock = vi.fn();
function reply(body: unknown, ok = true, status = ok ? 200 : 500) {
  return Promise.resolve({ ok, status, text: () => Promise.resolve(JSON.stringify(body)) });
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

  it("missing permission, stopped: chip, and the ONE fix is Retry, which re-saves the SAME channel", async () => {
    await mount(view({ status: "missing_permission", recovery: "retry" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Missing permission");
    expect(screen.queryByTestId("inspo-channel-reconnect")).toBeNull();
    fetchMock.mockImplementationOnce(() => reply(view()));
    fireEvent.click(screen.getByTestId("inspo-channel-retry"));
    await waitFor(() => expect(putBody()).toEqual({ channelId: "111111" }));
  });

  it("missing permission, the install lacks it: the ONE fix is Reconnect", async () => {
    await mount(view({ channelId: "222222", status: "missing_permission", recovery: "reconnect" }));
    await screen.findByTestId("inspo-channel-reconnect");
    expect(screen.queryByTestId("inspo-channel-retry")).toBeNull();
  });

  it("missing permission from a channel overwrite: no Retry, no Reconnect (it is fixed in Discord)", async () => {
    await mount(view({ channelId: "222222", status: "missing_permission", recovery: null }));
    await screen.findByTestId("inspo-channel-status");
    expect(screen.queryByTestId("inspo-channel-retry")).toBeNull();
    expect(screen.queryByTestId("inspo-channel-reconnect")).toBeNull();
    expect(screen.getByTestId("inspo-channel-disconnect")).toBeTruthy();
  });

  it("the chip alone says the SELECTED channel can't post; other refusing channels keep their tag", async () => {
    await mount(view({ channelId: "222222", status: "missing_permission" }));
    await screen.findByTestId("inspo-channel-status");
    const options = [...(screen.getByTestId("inspo-channel-select") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(options).toEqual(["#inspo", "#general"]);

    cleanup();
    await mount(view({ channels: [...CHANNELS, { id: "333333", name: "news", canPost: false }] }));
    await screen.findByTestId("inspo-channel-status");
    const tagged = [...(screen.getByTestId("inspo-channel-select") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(tagged).toEqual(["#inspo", "#general (can't post)", "#news (can't post)"]);
  });

  it("disconnected: the switch reads off, and the ONE fix is Reconnect", async () => {
    await mount(view({ channels: [], status: "disconnected", recovery: "reconnect" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Disconnected");
    expect(screen.getByTestId("inspo-channel-toggle").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("inspo-channel-reconnect")).toBeTruthy();
  });

  it("paused (Ripple's own drops are off): no chip — not one of the owner's three, and not the leader's to change", async () => {
    await mount(view({ status: "paused" }));
    await screen.findByTestId("inspo-channel-select");
    expect(screen.queryByTestId("inspo-channel-status")).toBeNull();
  });

  it("Discord unreachable: Couldn't load, never Posting", async () => {
    await mount(view({ channels: [], status: "unknown" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Couldn't load");
  });

  it("a refused save shows the server's message and keeps the old state", async () => {
    await mount(view());
    await screen.findByTestId("inspo-channel-status");
    fetchMock.mockImplementationOnce(() => reply({ error: "That channel is already linked to another feed" }, false));
    fireEvent.change(screen.getByTestId("inspo-channel-select"), { target: { value: "222222" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That channel is already linked to another feed"));
    expect(screen.getByTestId("inspo-channel-status").textContent).toBe("Posting");
  });

  it("Disconnect asks first (no helper sentence), then DELETEs and reloads", async () => {
    await mount(view());
    fireEvent.click(await screen.findByTestId("inspo-channel-disconnect"));
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(false);
    expect(screen.queryByText(/stop too/i)).toBeNull();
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
    await mount(view({ status: "missing_permission", recovery: "retry" }));
    await screen.findByTestId("inspo-channel-status");
    expect(screen.getByTestId("inspo-channel-select")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-toggle")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-retry")).toBeDisabled();
    expect(screen.getByTestId("inspo-channel-disconnect")).toBeDisabled();

    cleanup();
    await mount(view({ status: "disconnected", recovery: "reconnect" }));
    expect(await screen.findByTestId("inspo-channel-reconnect")).toBeDisabled();
  });

  it("a failed load (5xx or network) is Couldn't load + Retry, never a Connect button", async () => {
    fetchMock.mockImplementationOnce(() => reply({ error: "boom" }, false, 500));
    render(<InspoChannelCard />);
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Couldn't load");
    expect(screen.queryByTestId("inspo-channel-connect")).toBeNull();

    fetchMock.mockImplementationOnce(() => reply(view()));
    fireEvent.click(screen.getByTestId("inspo-channel-reload"));
    await waitFor(() => expect(screen.getByTestId("inspo-channel-status").textContent).toBe("Posting"));

    cleanup();
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    render(<InspoChannelCard />);
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Couldn't load");
    expect(screen.queryByTestId("inspo-channel-connect")).toBeNull();
  });

  it.each([401, 403])("a %s load (not this community's leader) renders no card at all", async (status) => {
    fetchMock.mockImplementationOnce(() => reply({ error: "Forbidden" }, false, status));
    render(<InspoChannelCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("inspo-channel-card")).toBeNull());
  });

  it("status and loading are announced: the chip sits in a role=status region, the spinner has a name", async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)));
    render(<InspoChannelCard />);
    expect(screen.getByText("Loading").closest("[role=status]")).not.toBeNull();
    resolveFirst(await reply(view()));
    const chip = await screen.findByTestId("inspo-channel-status");
    expect(chip.closest("[role=status]")).not.toBeNull();
  });

  it("keyboard steps through the closed select save ONCE, on Enter or blur; the select keeps focus while saving", async () => {
    await mount(view({ channels: [...CHANNELS, { id: "333333", name: "news", canPost: true }] }));
    const select = (await screen.findByTestId("inspo-channel-select")) as HTMLSelectElement;
    fetchMock.mockImplementation(() => new Promise(() => {})); // the save never answers

    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "222222" } });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "333333" } });
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === "PUT")).toBe(false);
    expect(select.value).toBe("333333");

    fireEvent.keyDown(select, { key: "Enter" });
    await waitFor(() => expect(putBody()).toEqual({ channelId: "333333" }));
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "PUT")).toHaveLength(1);
    expect(select).not.toBeDisabled();

    fetchMock.mockReset();
  });

  it("a pointer pick saves at once; keyboard steps then Tab save on blur", async () => {
    await mount(view());
    const select = (await screen.findByTestId("inspo-channel-select")) as HTMLSelectElement;
    fetchMock.mockImplementationOnce(() => reply(view({ channelId: "222222" })));
    fireEvent.pointerDown(select);
    fireEvent.change(select, { target: { value: "222222" } });
    await waitFor(() => expect(putBody()).toEqual({ channelId: "222222" }));

    cleanup();
    fetchMock.mockClear();
    await mount(view());
    const again = (await screen.findByTestId("inspo-channel-select")) as HTMLSelectElement;
    fetchMock.mockImplementationOnce(() => reply(view({ channelId: "222222" })));
    fireEvent.keyDown(again, { key: "ArrowDown" });
    fireEvent.change(again, { target: { value: "222222" } });
    expect(putBody()).toBeUndefined();
    fireEvent.blur(again);
    await waitFor(() => expect(putBody()).toEqual({ channelId: "222222" }));
  });

  it("the select wears the app focus ring, and the switch has a 44px hit area", async () => {
    await mount(view());
    expect((await screen.findByTestId("inspo-channel-select")).className).toContain("focus-visible:ring-2");
    expect(screen.getByTestId("inspo-channel-toggle").className).toContain("before:-inset-y-2.5");
  });
});

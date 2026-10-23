// @vitest-environment jsdom
/**
 * The community "Inspo channel" card (D1 of
 * handoffs/2026-10-22-community-discord-inspo-channel.md): chip per status,
 * immediate saves, ONE fix per bad status (Retry re-saves the same channel,
 * Reconnect installs again), Disconnect needs a confirm, the ?inspo= outcome
 * is announced once and stripped, a read-only "View as" session can change
 * nothing, a failed load never looks like "not connected", keyboard steps
 * through the channel select save once (Escape backs out), and a save never
 * drops keyboard focus to <body>.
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
    channelName: "inspo",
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
    // cannot navigate, so this pins the connecting state it leaves behind:
    // busy, and still focusable (never native-disabled mid-action).
    fireEvent.click(connect);
    const connecting = screen.getByTestId("inspo-channel-connect");
    expect(connecting.getAttribute("aria-disabled")).toBe("true");
    expect(connecting.getAttribute("aria-busy")).toBe("true");
    expect(connecting).not.toBeDisabled();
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

  it("missing permission from a channel overwrite: fixed in Discord, then Retry re-checks it (same channel)", async () => {
    await mount(view({ channelId: "222222", channelName: "general", status: "missing_permission", recovery: "retry" }));
    await screen.findByTestId("inspo-channel-status");
    expect(screen.queryByTestId("inspo-channel-reconnect")).toBeNull();
    fetchMock.mockImplementationOnce(() => reply(view({ channelId: "222222", channelName: "general" })));
    fireEvent.click(screen.getByTestId("inspo-channel-retry"));
    await waitFor(() => expect(putBody()).toEqual({ channelId: "222222" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Posting");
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

  const selectOptions = () =>
    [...(screen.getByTestId("inspo-channel-select") as HTMLSelectElement).options].map((o) => o.textContent);

  it("disconnected: the switch reads off, the ONE fix is Reconnect, and the linked channel keeps its name", async () => {
    await mount(view({ channels: [], status: "disconnected", recovery: "reconnect" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Disconnected");
    expect(screen.getByTestId("inspo-channel-toggle").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("inspo-channel-reconnect")).toBeTruthy();
    expect(selectOptions()).toEqual(["#inspo"]);
  });

  it("paused (switch on, Ripple's own drops off): a neutral Paused chip, so it never looks like Posting", async () => {
    await mount(view({ status: "paused" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Paused");
    expect(screen.queryByTestId("inspo-channel-retry")).toBeNull();
  });

  it("Discord unreachable: Couldn't load + Retry (load again), never Posting; the saved channel keeps its name", async () => {
    await mount(view({ channels: [], status: "unknown" }));
    expect((await screen.findByTestId("inspo-channel-status")).textContent).toBe("Couldn't load");
    expect(selectOptions()).toEqual(["#inspo"]);
    fetchMock.mockImplementationOnce(() => reply(view()));
    fireEvent.click(screen.getByTestId("inspo-channel-reload"));
    await waitFor(() => expect(screen.getByTestId("inspo-channel-status").textContent).toBe("Posting"));
    expect(fetchMock.mock.calls.filter((c) => c[0] === "/api/community/inspo-channel" && !c[1]?.method)).toHaveLength(2);
  });

  it("a saved channel with no stored name, missing from the listing, still reads Unknown channel", async () => {
    await mount(view({ channels: [], channelName: null, status: "unknown" }));
    await screen.findByTestId("inspo-channel-status");
    expect(selectOptions()).toEqual(["Unknown channel"]);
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

  it("status and loading are announced through ONE role=status region", async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)));
    render(<InspoChannelCard />);
    const card = screen.getByTestId("inspo-channel-card");
    expect(card.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(screen.getByText("Loading").closest("[role=status]")).not.toBeNull();
    resolveFirst(await reply(view()));
    const chip = await screen.findByTestId("inspo-channel-status");
    expect(chip.closest("[role=status]")).not.toBeNull();
    expect(card.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(screen.queryByText("Loading")).toBeNull();
  });

  it("the switch keeps keyboard focus while its save runs, and a second press is ignored", async () => {
    await mount(view());
    const toggle = await screen.findByTestId("inspo-channel-toggle");
    let finish: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    toggle.focus();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-busy")).toBe("true"));
    expect(toggle).not.toBeDisabled();
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "PUT")).toHaveLength(1);
    finish(await reply(view({ enabled: false, status: "off" })));
    await waitFor(() => expect(toggle.getAttribute("aria-busy")).toBeNull());
    expect(document.activeElement).toBe(toggle);
  });

  it("Retry keeps focus while it runs; when the fixed view drops it, focus moves to the card's first control", async () => {
    await mount(view({ status: "missing_permission", recovery: "retry" }));
    const retry = await screen.findByTestId("inspo-channel-retry");
    let finish: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry.getAttribute("aria-busy")).toBe("true"));
    expect(retry).not.toBeDisabled();
    expect(document.activeElement).toBe(retry);
    finish(await reply(view()));
    await waitFor(() => expect(screen.queryByTestId("inspo-channel-retry")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("inspo-channel-select")));
  });

  it("Disconnect's confirm puts focus on Cancel, not on <body>", async () => {
    await mount(view());
    fireEvent.click(await screen.findByTestId("inspo-channel-disconnect"));
    expect(document.activeElement?.textContent).toBe("Cancel");
  });

  it("Escape backs out of a keyboard step: nothing is saved, the saved channel shows again", async () => {
    await mount(view());
    const select = (await screen.findByTestId("inspo-channel-select")) as HTMLSelectElement;
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "222222" } });
    expect(select.value).toBe("222222");
    fireEvent.keyDown(select, { key: "Escape" });
    await waitFor(() => expect(select.value).toBe("111111"));
    fireEvent.blur(select);
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === "PUT")).toBe(false);
  });

  it("an Enter whose keydown a native popup swallowed still commits the pick on keyup", async () => {
    await mount(view());
    const select = (await screen.findByTestId("inspo-channel-select")) as HTMLSelectElement;
    fetchMock.mockImplementationOnce(() => reply(view({ channelId: "222222" })));
    fireEvent.keyDown(select, { key: "ArrowDown" }); // macOS: opens the popup
    fireEvent.change(select, { target: { value: "222222" } }); // the popup's pick
    fireEvent.keyUp(select, { key: "Enter" });
    await waitFor(() => expect(putBody()).toEqual({ channelId: "222222" }));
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

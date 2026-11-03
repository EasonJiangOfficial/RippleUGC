// @vitest-environment jsdom
/**
 * AlertRoutingMatrix — a failed Discord channel listing is said, never a
 * silent empty picker (owner, 2026-10-22: "It doesn't show the channel").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { buildRoutingMatrix } from "@/lib/alerts/alert-routing";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { AlertRoutingMatrix } from "@/components/alerts/AlertRoutingMatrix";

const reply = (body: unknown) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);

const fetchMock = vi.fn();
let listOk = false;

beforeEach(() => {
  listOk = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => {
    const channels = listOk ? [{ id: "c1", name: "general" }] : [];
    const listError = listOk ? undefined : "unauthorized";
    return reply({
      connected: true,
      channels,
      listError,
      winsChannelId: "w1",
      winsChannelName: "wins",
      // One creator row with auto-ping on, so its target picker is enabled
      // and can be opened (a disabled Radix trigger never opens).
      routing: {
        ...buildRoutingMatrix(null),
        "roadmap-due": { autoPing: true, target: "creators" },
      },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AlertRoutingMatrix", () => {
  it("shows Couldn't load channels + Retry on listError, keeps the saved Wins channel, and Retry reloads", async () => {
    render(<AlertRoutingMatrix />);
    expect(await screen.findByText("Couldn't load channels")).toBeTruthy();
    expect(selectedText(screen.getByTestId("wins-channel-select"))).toBe("#wins");
    openOptions(screen.getByTestId("wins-channel-select"));
    expect(screen.getByRole("option", { name: "#wins" })).toBeTruthy();
    closeOptions();

    listOk = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load channels")).toBeNull());
    openOptions(screen.getByTestId("routing-target-roadmap-due"));
    expect(screen.getAllByRole("option", { name: "#general" }).length).toBeGreaterThan(0);
    closeOptions();
    // The card stayed mounted through the reload (no unmount flash).
    expect(screen.getByText("Auto-ping routing")).toBeTruthy();
  });

  it("a row saved to a channel missing from the listing names it, not a blank trigger", async () => {
    fetchMock.mockImplementation(() =>
      reply({
        connected: true,
        channels: [],
        listError: "unauthorized",
        winsChannelId: null,
        routing: {
          ...buildRoutingMatrix(null),
          "roadmap-due": { autoPing: true, target: "gone-123" },
        },
      }),
    );
    render(<AlertRoutingMatrix />);
    await screen.findByText("Couldn't load channels");
    expect(selectedText(screen.getByTestId("routing-target-roadmap-due"))).toBe(
      "Saved channel (unavailable)",
    );
  });

  it("no error line when the listing works", async () => {
    listOk = true;
    render(<AlertRoutingMatrix />);
    expect(await screen.findByText("Auto-ping routing")).toBeTruthy();
    expect(screen.queryByText("Couldn't load channels")).toBeNull();
  });

  it("picking Off for the Wins channel PUTs channelId null (the \"\" sentinel never leaks)", async () => {
    listOk = true;
    render(<AlertRoutingMatrix />);
    await screen.findByText("Auto-ping routing");
    await pickOption(screen.getByTestId("wins-channel-select"), "Off (no Wins channel)");
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
    );
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put?.[0]).toBe("/api/brand/messaging/discord/wins-channel");
    expect(JSON.parse(put?.[1]?.body as string)).toEqual({ channelId: null, channelName: null });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("__select_empty__");
  });

  it("a routing target picker is disabled while its auto-ping is off", async () => {
    listOk = true;
    render(<AlertRoutingMatrix />);
    await screen.findByText("Auto-ping routing");
    expect(screen.getByTestId("routing-target-todo-due")).toBeDisabled();
    expect(screen.getByTestId("routing-target-roadmap-due")).not.toBeDisabled();
  });
});

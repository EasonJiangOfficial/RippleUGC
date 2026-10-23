// @vitest-environment jsdom
/**
 * AlertRoutingMatrix — a failed Discord channel listing is said, never a
 * silent empty picker (owner, 2026-10-22: "It doesn't show the channel").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { buildRoutingMatrix } from "@/lib/alerts/alert-routing";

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
      routing: buildRoutingMatrix(null),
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
    expect(screen.getByRole("option", { name: "wins" })).toBeTruthy();

    listOk = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load channels")).toBeNull());
    expect(screen.getAllByRole("option", { name: "#general" }).length).toBeGreaterThan(0);
    // The card stayed mounted through the reload (no unmount flash).
    expect(screen.getByText("Auto-ping routing")).toBeTruthy();
  });

  it("no error line when the listing works", async () => {
    listOk = true;
    render(<AlertRoutingMatrix />);
    expect(await screen.findByText("Auto-ping routing")).toBeTruthy();
    expect(screen.queryByText("Couldn't load channels")).toBeNull();
  });
});

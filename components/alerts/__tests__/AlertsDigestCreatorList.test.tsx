// @vitest-environment jsdom
/**
 * Component tests for AlertsDigestCreatorList — the "Manage per creator"
 * expandable list inside AlertsDigestToggle's card.
 *
 * Covers: collapsed-by-default (no fetch until expanded), mixed-org initial
 * render, per-row PATCH scoping + optimistic-revert-on-failure, the
 * unmapped-channel disabled/muted state, and the local (non-network) sync
 * with the sibling bulk toggle via the `bulkChange` prop / `onCreatorChanged`
 * callback.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

import { AlertsDigestCreatorList } from "@/components/alerts/AlertsDigestCreatorList";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

interface Row {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  discordDigestEnabled: boolean;
  discord: { connected: boolean; channelMapped: boolean };
}

function row(over: Partial<Row> & { id: string }): Row {
  return {
    name: `Creator ${over.id}`,
    email: `${over.id}@example.com`,
    image: null,
    discordDigestEnabled: false,
    discord: { connected: true, channelMapped: true },
    ...over,
  };
}

function mockList(creators: Row[]) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () => Promise.resolve({ creators }),
  });
}

async function expandList() {
  render(
    <AlertsDigestCreatorList bulkChange={null} onCreatorChanged={vi.fn()} />,
  );
  const expandButton = screen.getByTestId("alerts-digest-manage-toggle");
  fireEvent.click(expandButton);
  return screen.findByTestId("alerts-digest-creator-list");
}

describe("AlertsDigestCreatorList · collapsed by default", () => {
  it("does not fetch anything until expanded", () => {
    render(
      <AlertsDigestCreatorList bulkChange={null} onCreatorChanged={vi.fn()} />,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("alerts-digest-creator-list")).toBeNull();
  });

  it("fetches the per-creator list on expand", async () => {
    mockList([row({ id: "c1" })]);
    await expandList();
    expect(fetchMock).toHaveBeenCalledWith("/api/brand/alerts/digest/creators");
  });
});

describe("AlertsDigestCreatorList · mixed-org initial states", () => {
  it("renders each row's ON/OFF state independently from the GET payload", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true }),
      row({ id: "c2", discordDigestEnabled: false }),
      row({ id: "c3", discordDigestEnabled: true }),
    ]);
    await expandList();

    expect(
      await screen.findByTestId("alerts-digest-creator-toggle-c1"),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c3"),
    ).toHaveAttribute("aria-checked", "true");
  });
});

describe("AlertsDigestCreatorList · per-row toggling", () => {
  it("PATCHes only the toggled creator's endpoint and flips ONLY that row", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: false }),
      row({ id: "c2", discordDigestEnabled: false }),
    ]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });
    await expandList();

    const sw1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(sw1);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/creators/c1/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    await waitFor(() => expect(sw1).toHaveAttribute("aria-checked", "true"));
    // The OTHER row is untouched.
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("rolls back the optimistic flip and toasts an error when the PATCH fails", async () => {
    mockList([row({ id: "c1", discordDigestEnabled: true })]);
    fetchMock.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    await expandList();

    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).toHaveAttribute("aria-checked", "true");
    fireEvent.click(sw);

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Could not update the digest setting",
      ),
    );
    // Reverted to the pre-click (ON) state — never lies.
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("notifies the parent with the wasEnabled/isEnabled transition on success", async () => {
    const onCreatorChanged = vi.fn();
    mockList([row({ id: "c1", discordDigestEnabled: false })]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });
    render(
      <AlertsDigestCreatorList bulkChange={null} onCreatorChanged={onCreatorChanged} />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(sw);

    await waitFor(() =>
      expect(onCreatorChanged).toHaveBeenCalledWith(false, true),
    );
  });

  it("does NOT call onCreatorChanged when the PATCH fails", async () => {
    const onCreatorChanged = vi.fn();
    mockList([row({ id: "c1", discordDigestEnabled: false })]);
    fetchMock.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    render(
      <AlertsDigestCreatorList bulkChange={null} onCreatorChanged={onCreatorChanged} />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(sw);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(onCreatorChanged).not.toHaveBeenCalled();
  });
});

describe("AlertsDigestCreatorList · unmapped-channel readiness", () => {
  it("renders a disabled, muted toggle with 'no channel mapped' when Discord is connected but unmapped", async () => {
    mockList([
      row({
        id: "c1",
        discordDigestEnabled: false,
        discord: { connected: true, channelMapped: false },
      }),
    ]);
    await expandList();

    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).toBeDisabled();
    expect(screen.getByTestId("alerts-digest-no-channel-c1")).toHaveTextContent(
      "No Discord channel mapped",
    );
  });

  it("renders 'Discord not connected' and a disabled toggle when the org has no Discord integration", async () => {
    mockList([
      row({
        id: "c1",
        discordDigestEnabled: false,
        discord: { connected: false, channelMapped: false },
      }),
    ]);
    await expandList();

    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).toBeDisabled();
    expect(screen.getByTestId("alerts-digest-no-channel-c1")).toHaveTextContent(
      "Discord not connected",
    );
  });

  it("clicking a disabled (unmapped) row never PATCHes", async () => {
    mockList([
      row({
        id: "c1",
        discordDigestEnabled: false,
        discord: { connected: true, channelMapped: false },
      }),
    ]);
    await expandList();
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(sw);
    // Only the initial GET happened — no PATCH was ever issued.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("AlertsDigestCreatorList · bulk-toggle sync (local, no extra fetch)", () => {
  it("mirrors a bulkChange onto every already-loaded row without an extra GET", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: false }),
      row({ id: "c2", discordDigestEnabled: true }),
    ]);
    const { rerender } = render(
      <AlertsDigestCreatorList bulkChange={null} onCreatorChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the list GET so far

    rerender(
      <AlertsDigestCreatorList
        bulkChange={{ value: true, version: 1 }}
        onCreatorChanged={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "true");
    // No PATCH or extra GET was issued to mirror the bulk change.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

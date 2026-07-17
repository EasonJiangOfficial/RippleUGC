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
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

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
    <AlertsDigestCreatorList variant="brand" bulkChange={null} onCreatorChanged={vi.fn()} />,
  );
  const expandButton = screen.getByTestId("alerts-digest-manage-toggle");
  fireEvent.click(expandButton);
  return screen.findByTestId("alerts-digest-creator-list");
}

describe("AlertsDigestCreatorList · collapsed by default", () => {
  it("does not fetch anything until expanded", () => {
    render(
      <AlertsDigestCreatorList variant="brand" bulkChange={null} onCreatorChanged={vi.fn()} />,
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
      <AlertsDigestCreatorList variant="brand" bulkChange={null} onCreatorChanged={onCreatorChanged} />,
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
      <AlertsDigestCreatorList variant="brand" bulkChange={null} onCreatorChanged={onCreatorChanged} />,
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

describe("AlertsDigestCreatorList · per-row 'Send test' action", () => {
  it("shows 'Send test' only when the row is enabled AND Discord-ready", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }), // ready + enabled
      row({ id: "c2", discordDigestEnabled: false, discord: { connected: true, channelMapped: true } }), // ready but OFF
      row({ id: "c3", discordDigestEnabled: true, discord: { connected: true, channelMapped: false } }), // enabled but no channel
      row({ id: "c4", discordDigestEnabled: true, discord: { connected: false, channelMapped: false } }), // enabled but not connected
    ]);
    await expandList();
    await screen.findByTestId("alerts-digest-creator-toggle-c1");

    expect(screen.getByTestId("alerts-digest-test-c1")).toBeInTheDocument();
    expect(screen.queryByTestId("alerts-digest-test-c2")).toBeNull();
    expect(screen.queryByTestId("alerts-digest-test-c3")).toBeNull();
    expect(screen.queryByTestId("alerts-digest-test-c4")).toBeNull();
  });

  it("POSTs the exact per-creator test endpoint (never the bulk digest route)", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
    ]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });
    await expandList();

    const btn = await screen.findByTestId("alerts-digest-test-c1");
    fireEvent.click(btn);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/creators/c1/digest/test",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Test digest sent");
    // Never the bulk route, never the per-creator PATCH route.
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).not.toBe("/api/brand/alerts/digest");
    }
  });

  it("surfaces error feedback and does NOT flip the toggle state", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
    ]);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: () => Promise.resolve({ reason: "send_failed" }),
    });
    await expandList();

    const btn = await screen.findByTestId("alerts-digest-test-c1");
    const toggle = screen.getByTestId("alerts-digest-creator-toggle-c1");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(btn);

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Discord didn't accept the message — check the connection.",
      ),
    );
    // The toggle never lies — a failed *test* send must not touch it.
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("shows a pending state while the test send is in flight, scoped to that row", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
    ]);
    let resolveFetch: (v: unknown) => void = () => {};
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    await expandList();

    const btn = await screen.findByTestId("alerts-digest-test-c1");
    fireEvent.click(btn);

    await waitFor(() => expect(btn).toBeDisabled());
    expect(btn).toHaveTextContent("Sending…");

    resolveFetch({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(btn).not.toBeDisabled());
  });
});

describe("AlertsDigestCreatorList · bulk-toggle sync (local, no extra fetch)", () => {
  it("mirrors a bulkChange onto every already-loaded row without an extra GET", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: false }),
      row({ id: "c2", discordDigestEnabled: true }),
    ]);
    const { rerender } = render(
      <AlertsDigestCreatorList variant="brand" bulkChange={null} onCreatorChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the list GET so far

    rerender(
      <AlertsDigestCreatorList
        variant="brand"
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

describe("AlertsDigestCreatorList · community variant endpoints", () => {
  it("fetches the COMMUNITY list endpoint (never the brand one) when variant='community'", async () => {
    mockList([row({ id: "c1" })]);
    render(
      <AlertsDigestCreatorList
        variant="community"
        bulkChange={null}
        onCreatorChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    await screen.findByTestId("alerts-digest-creator-list");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/community/alerts/digest/creators",
    );
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).not.toBe("/api/brand/alerts/digest/creators");
    }
  });

  it("PATCHes the COMMUNITY per-creator endpoint on toggle", async () => {
    mockList([row({ id: "c1", discordDigestEnabled: false })]);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(
      <AlertsDigestCreatorList
        variant="community"
        bulkChange={null}
        onCreatorChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/creators/c1/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
  });

  it("POSTs the COMMUNITY test-send endpoint", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
    ]);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(
      <AlertsDigestCreatorList
        variant="community"
        bulkChange={null}
        onCreatorChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const btn = await screen.findByTestId("alerts-digest-test-c1");
    fireEvent.click(btn);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/creators/c1/digest/test",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });
});

describe("AlertsDigestCreatorList · F2 enabled-but-unready row", () => {
  it("lets an ENABLED but Discord-unready row be turned OFF (never locked on)", async () => {
    // Enabled, but no channel mapped → the OLD `disabled = !canSend` locked
    // this row permanently ON. It must be turn-off-able.
    mockList([
      row({
        id: "c1",
        discordDigestEnabled: true,
        discord: { connected: true, channelMapped: false },
      }),
    ]);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await expandList();

    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).not.toBeDisabled();
    // No "Send test" for an unready row.
    expect(screen.queryByTestId("alerts-digest-test-c1")).toBeNull();

    fireEvent.click(sw); // turn OFF
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/creators/c1/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: false }),
        }),
      ),
    );
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
  });

  it("still BLOCKS enabling an OFF unready row (no PATCH)", async () => {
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
    fireEvent.click(sw);
    // Only the list GET happened — enabling an unready row never PATCHes.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("AlertsDigestCreatorList · F3 concurrent test-sends (deferred)", () => {
  it("sends exactly one POST per creator with independent pending state (A → B → A)", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
      row({ id: "c2", discordDigestEnabled: true, discord: { connected: true, channelMapped: true } }),
    ]);
    const resolvers: Record<string, (v: unknown) => void> = {};
    const testPost = (id: string) =>
      new Promise((resolve) => {
        resolvers[id] = resolve;
      });
    // After the list GET, route test-send POSTs by URL to a deferred promise.
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url === "/api/brand/creators/c1/digest/test") return testPost("c1");
      if (init?.method === "POST" && url === "/api/brand/creators/c2/digest/test") return testPost("c2");
      throw new Error(`unexpected fetch ${url}`);
    });

    await expandList();
    const a = await screen.findByTestId("alerts-digest-test-c1");
    const b = await screen.findByTestId("alerts-digest-test-c2");

    fireEvent.click(a); // A pending
    await waitFor(() => expect(a).toBeDisabled());
    fireEvent.click(b); // B pending, independent of A
    await waitFor(() => expect(b).toBeDisabled());
    fireEvent.click(a); // A already pending → must NOT fire a second POST

    const c1Posts = fetchMock.mock.calls.filter(
      ([u, i]) => String(u) === "/api/brand/creators/c1/digest/test" && (i as RequestInit)?.method === "POST",
    ).length;
    expect(c1Posts).toBe(1);

    // Resolving A clears ONLY A — B stays pending (a scalar testingId would
    // have cleared both).
    resolvers.c1({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(a).not.toBeDisabled());
    expect(b).toBeDisabled();

    resolvers.c2({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(b).not.toBeDisabled());
  });
});

describe("AlertsDigestCreatorList · F4 concurrent row PATCH isolation (deferred)", () => {
  it("rolls back ONLY the failed row — a concurrent sibling's success survives", async () => {
    mockList([
      row({ id: "c1", discordDigestEnabled: false }),
      row({ id: "c2", discordDigestEnabled: false }),
    ]);
    const resolvers: Record<string, (v: unknown) => void> = {};
    const patch = (id: string) =>
      new Promise((resolve) => {
        resolvers[id] = resolve;
      });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH" && url === "/api/brand/creators/c1/digest") return patch("c1");
      if (init?.method === "PATCH" && url === "/api/brand/creators/c2/digest") return patch("c2");
      throw new Error(`unexpected fetch ${url}`);
    });

    await expandList();
    const sw1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const sw2 = await screen.findByTestId("alerts-digest-creator-toggle-c2");

    fireEvent.click(sw1); // c1 optimistic ON, pending
    fireEvent.click(sw2); // c2 optimistic ON, pending
    await waitFor(() => expect(sw1).toHaveAttribute("aria-checked", "true"));
    expect(sw2).toHaveAttribute("aria-checked", "true");

    // c2 succeeds first, then c1 FAILS. A whole-array rollback (the old bug)
    // would restore c2 back to OFF; the per-row rollback must leave c2 ON.
    resolvers.c2({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(sw2).not.toBeDisabled());
    resolvers.c1({ ok: false, json: () => Promise.resolve({}) });

    await waitFor(() => expect(sw1).toHaveAttribute("aria-checked", "false"));
    expect(sw2).toHaveAttribute("aria-checked", "true");
  });
});

/**
 * F5 (round 5, finding 1) — the row lock is ID-AWARE. Two clicks on the SAME
 * row dispatched in ONE React batch (both closures see the stale, empty
 * `savingIds`) must resolve to exactly ONE PATCH: the second acquire of an
 * already-active row id is rejected. Two DIFFERENT rows in one batch still
 * dispatch concurrently — the per-row isolation is preserved.
 */
describe("AlertsDigestCreatorList · F5 same-row reentrancy (round 5)", () => {
  // Native dispatch so BOTH clicks land in one synchronous batch, with no
  // re-render (and no `disabled` flip) between them — only the synchronous
  // ID-aware lock can prevent the second mutation.
  const click = (el: Element) =>
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

  it("two same-row clicks in one batch fire exactly ONE PATCH and adjust the aggregate exactly once", async () => {
    const onCreatorChanged = vi.fn();
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators")
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                creators: [row({ id: "c1", discordDigestEnabled: false })],
              }),
          });
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ ok: true }),
          });
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(
      <AlertsDigestCreatorList
        variant="brand"
        bulkChange={null}
        onCreatorChanged={onCreatorChanged}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");

    await act(async () => {
      click(sw);
      click(sw); // duplicate — the ID-aware lock must reject this one
    });

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    // exactly one aggregate adjustment (a doubled PATCH would double-count).
    expect(onCreatorChanged).toHaveBeenCalledTimes(1);
    expect(onCreatorChanged).toHaveBeenCalledWith(false, true);
  });

  it("two DIFFERENT rows clicked in one batch both dispatch (per-row concurrency preserved)", async () => {
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators")
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                creators: [
                  row({ id: "c1", discordDigestEnabled: false }),
                  row({ id: "c2", discordDigestEnabled: false }),
                ],
              }),
          });
        if (method === "PATCH") {
          patchCalls.push(url);
          // Never resolve — we assert only that both mutations STARTED.
          return new Promise(() => {});
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(
      <AlertsDigestCreatorList
        variant="brand"
        bulkChange={null}
        onCreatorChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const sw2 = screen.getByTestId("alerts-digest-creator-toggle-c2");

    act(() => {
      click(sw1);
      click(sw2);
    });

    expect(patchCalls).toHaveLength(2);
    expect(patchCalls).toContain("/api/brand/creators/c1/digest");
    expect(patchCalls).toContain("/api/brand/creators/c2/digest");
  });

  it("a same-row click repeated AFTER the first PATCH settles dispatches again (lock released, not stuck)", async () => {
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators")
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                creators: [row({ id: "c1", discordDigestEnabled: false })],
              }),
          });
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ ok: true }),
          });
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(
      <AlertsDigestCreatorList
        variant="brand"
        bulkChange={null}
        onCreatorChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");

    fireEvent.click(sw); // OFF -> ON
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    expect(patchCalls).toHaveLength(1);

    fireEvent.click(screen.getByTestId("alerts-digest-creator-toggle-c1")); // ON -> OFF
    await waitFor(() => expect(patchCalls).toHaveLength(2));
  });
});

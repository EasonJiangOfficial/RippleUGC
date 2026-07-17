// @vitest-environment jsdom
/**
 * Component tests for AlertsDigestToggle — the brand/community-WIDE bulk
 * "Daily Discord digest" control on the Alerts page's Discord section.
 *
 * Covers: loading -> ON/OFF/mixed rendering from GET counts, the PATCH
 * payload sent on toggle (org-kind-agnostic — same endpoint regardless of
 * variant, since the component itself takes no variant prop), and the
 * optimistic-revert-on-failure contract (mirrors CreatorDigestToggleCard's
 * pattern).
 *
 * framer-motion is mocked with a CACHED per-tag proxy (GlassCard uses
 * motion.div) — an uncached proxy remounts the subtree every render, a
 * known flake source in this suite (see AlertsPageClient.test.tsx).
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

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { AlertsDigestToggle } from "@/components/alerts/AlertsDigestToggle";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function mockGet(enabledCount: number, totalCount: number) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () => Promise.resolve({ enabledCount, totalCount }),
  });
}

// A manually-resolvable promise — used to hold a fetch "in flight" across a
// deliberate interleaving (a slow list GET vs a bulk/row PATCH landing first).
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type CreatorRow = {
  id: string;
  name: string;
  email: string;
  image: null;
  discordDigestEnabled: boolean;
  discord: { connected: boolean; channelMapped: boolean };
};
const creatorRow = (id: string, enabled: boolean): CreatorRow => ({
  id,
  name: `Creator ${id}`,
  email: `${id}@example.com`,
  image: null,
  discordDigestEnabled: enabled,
  discord: { connected: true, channelMapped: true },
});
const rowOff = (id: string) => creatorRow(id, false);
const rowOn = (id: string) => creatorRow(id, true);

// A resolved fetch Response stub with a JSON body.
const jsonRes = (body: unknown, ok = true) =>
  Promise.resolve({ ok, json: () => Promise.resolve(body) });

describe("AlertsDigestToggle · state rendering", () => {
  it("renders ON when every creator has the digest enabled", async () => {
    mockGet(10, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF when no creator has the digest enabled", async () => {
    mockGet(0, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF (never lying as fully-on) plus an 'X of Y' caption when mixed", async () => {
    mockGet(4, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(await screen.findByTestId("alerts-digest-mixed")).toHaveTextContent(
      "On for 4 of 10 creators",
    );
  });

  it("renders OFF with no mixed caption when the org has zero creators", async () => {
    mockGet(0, 0);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });
});

describe("AlertsDigestToggle · toggling", () => {
  it("clicking while mixed bulk-sets ALL to true (moves toward fully-on first) and PATCHes the right payload", async () => {
    mockGet(4, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(toastMock.success).toHaveBeenCalledWith(
      "Daily digest on for all creators",
    );
  });

  it("clicking while fully-on bulk-sets ALL to false", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: false }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
  });

  it("reverts optimistic state and toasts an error when the PATCH fails", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "Could not update the digest setting",
    ));
    // Reverted back to ON — the switch never lies about state.
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});

describe("AlertsDigestToggle · per-creator list integration", () => {
  /**
   * URL-routed fetch mock covering the bulk counts endpoint, the per-creator
   * list endpoint (AlertsDigestCreatorList's GET, fetched only once expanded)
   * and the per-creator PATCH — all live under the same AlertsDigestToggle
   * mount here, exactly like the real Alerts page composes them.
   */
  function installFetch(initial: { enabledCount: number; totalCount: number }) {
    let counts = { ...initial };
    const creators = [
      { id: "c1", name: "Casey", email: "casey@example.com", image: null, discordDigestEnabled: false, discord: { connected: true, channelMapped: true } },
      { id: "c2", name: "Robin", email: "robin@example.com", image: null, discordDigestEnabled: true, discord: { connected: true, channelMapped: true } },
      { id: "c3", name: "Jamie", email: "jamie@example.com", image: null, discordDigestEnabled: false, discord: { connected: true, channelMapped: true } },
    ];
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest") {
        return { ok: true, json: () => Promise.resolve(counts) };
      }
      if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
        return { ok: true, json: () => Promise.resolve({ creators }) };
      }
      if (method === "PATCH" && url === "/api/brand/alerts/digest") {
        const body = JSON.parse(String(init?.body)) as { discordDigestEnabled: boolean };
        counts = {
          enabledCount: body.discordDigestEnabled ? counts.totalCount : 0,
          totalCount: counts.totalCount,
        };
        return { ok: true, json: () => Promise.resolve({ ok: true, updatedCount: counts.totalCount }) };
      }
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
        const body = JSON.parse(String(init?.body)) as { discordDigestEnabled: boolean };
        creators[0] = { ...creators[0], discordDigestEnabled: body.discordDigestEnabled };
        counts = {
          ...counts,
          enabledCount: counts.enabledCount + (body.discordDigestEnabled ? 1 : -1),
        };
        return { ok: true, json: () => Promise.resolve({ ok: true }) };
      }
      return { ok: false, json: () => Promise.resolve({ error: "unexpected" }) };
    });
    fetchMock.mockImplementation(mock as unknown as typeof fetch);
    return mock;
  }

  it("updates the mixed caption after toggling a single creator in the expanded list", async () => {
    // c1 off, c2 on, c3 off — still mixed after flipping c1, so the caption
    // (rather than disappearing into fully-on) is the thing under test.
    installFetch({ enabledCount: 1, totalCount: 3 });
    render(<AlertsDigestToggle variant="brand" />);

    expect(
      await screen.findByTestId("alerts-digest-mixed"),
    ).toHaveTextContent("On for 1 of 3 creators");

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const c1Toggle = await screen.findByTestId(
      "alerts-digest-creator-toggle-c1",
    );
    fireEvent.click(c1Toggle); // c1: off -> on

    await waitFor(() =>
      expect(screen.getByTestId("alerts-digest-mixed")).toHaveTextContent(
        "On for 2 of 3 creators",
      ),
    );
  });

  it("mirrors a bulk change onto the expanded per-creator list without a second GET to the list endpoint", async () => {
    const mock = installFetch({ enabledCount: 1, totalCount: 2 });
    render(<AlertsDigestToggle variant="brand" />);
    await screen.findByTestId("alerts-digest-toggle");

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const listGetCallsBefore = mock.mock.calls.filter(
      ([input]) => String(input) === "/api/brand/alerts/digest/creators",
    ).length;
    expect(listGetCallsBefore).toBe(1);

    // Bulk-set everyone ON.
    fireEvent.click(screen.getByTestId("alerts-digest-toggle"));

    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    const listGetCallsAfter = mock.mock.calls.filter(
      ([input]) => String(input) === "/api/brand/alerts/digest/creators",
    ).length;
    // The per-creator row updated WITHOUT the list re-fetching from the
    // network — purely local sync via the bulkChange prop.
    expect(listGetCallsAfter).toBe(1);
  });
});

describe("AlertsDigestToggle · community variant", () => {
  it("GETs + PATCHes the COMMUNITY bulk endpoint when variant='community'", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ enabledCount: 0, totalCount: 4 }),
    });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="community" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    // The mount GET hit the community endpoint.
    expect(fetchMock).toHaveBeenCalledWith("/api/community/alerts/digest");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    // Never the brand endpoint.
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).not.toBe("/api/brand/alerts/digest");
    }
  });
});

describe("AlertsDigestToggle · bulk/row serialization (F4)", () => {
  const readyRow = (id: string, enabled: boolean) => ({
    id,
    name: `Creator ${id}`,
    email: `${id}@example.com`,
    image: null,
    discordDigestEnabled: enabled,
    discord: { connected: true, channelMapped: true },
  });

  it("disables the bulk switch while a per-creator row PATCH is in flight", async () => {
    let resolveRow: (v: unknown) => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ enabledCount: 1, totalCount: 2 }) });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ creators: [readyRow("c1", false), readyRow("c2", true)] }) });
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest")
        return new Promise((r) => { resolveRow = r; });
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    expect(bulk).not.toBeDisabled();

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const rowToggle = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(rowToggle); // c1 off -> on, PATCH pending

    await waitFor(() => expect(bulk).toBeDisabled());

    resolveRow({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(bulk).not.toBeDisabled());
  });

  it("disables per-creator row toggles while a bulk set is in flight", async () => {
    let resolveBulk: (v: unknown) => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ enabledCount: 1, totalCount: 2 }) });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ creators: [readyRow("c1", false), readyRow("c2", true)] }) });
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return new Promise((r) => { resolveBulk = r; });
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const rowToggle = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(rowToggle).not.toBeDisabled();

    fireEvent.click(bulk); // bulk PATCH pending

    await waitFor(() => expect(rowToggle).toBeDisabled());

    resolveBulk({ ok: true, json: () => Promise.resolve({ ok: true, updatedCount: 2 }) });
    await waitFor(() => expect(rowToggle).not.toBeDisabled());
  });
});

/**
 * G1 (round 4) — a slow creator-list GET must never overwrite freshly-mutated
 * rows. The list server reads the digest flags EARLY (before slow Discord /
 * image resolution), so a GET in flight when a bulk/row mutation lands carries
 * PRE-mutation flags; the mutation-epoch guard must discard (or re-derive) it.
 */
describe("AlertsDigestToggle · G1 stale list GET vs mutation (round 4)", () => {
  it("a slow FIRST list GET with pre-bulk flags does NOT undo a bulk set that completed first", async () => {
    // The list GET is deferred so the bulk PATCH completes while it is still in
    // flight — the exact ordering that used to restore the old all-off flags.
    // On resolve the stale first-load payload is DISCARDED (not synthesized from
    // bulkChange, round 5 finding 2) and the component RE-fetches authoritative
    // list state; the retry returns the committed all-ON rows.
    const listGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    let listGetCount = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 0, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
        listGetCount += 1;
        // First GET: the slow one, still in flight when the bulk PATCH lands;
        // it will resolve carrying PRE-bulk (all-off) flags. The authoritative
        // RE-fetch (after the stale payload is discarded) returns committed ON.
        return listGetCount === 1
          ? listGate.promise
          : jsonRes({ creators: [rowOn("c1"), rowOn("c2")] });
      }
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return jsonRes({ ok: true, updatedCount: 2 });
      return jsonRes({}, false);
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    // Expand → the (deferred) first list GET starts; rows are NOT loaded yet.
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    // Bulk ON completes before that GET resolves.
    fireEvent.click(bulk);
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));

    // Flush pending effects so the bulk MIRROR effect fires on the (still-empty)
    // list NOW — reproducing production timing, where the mirror runs long
    // before a genuinely slow network GET returns. After this, the mirror will
    // NOT re-run, so only the resolve-time epoch guard can stop the stale flags.
    await act(async () => {
      await Promise.resolve();
    });

    // Now the stale GET resolves carrying the PRE-bulk (all-off) flags.
    await act(async () => {
      listGate.resolve({
        ok: true,
        json: () => Promise.resolve({ creators: [rowOff("c1"), rowOff("c2")] }),
      });
    });

    const c1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    // Rows reflect the authoritative re-fetch (ON) — the stale pre-bulk payload
    // was discarded and re-fetched, never installed or synthesized.
    expect(c1).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "true");
    // A second (authoritative) list GET was actually issued.
    expect(listGetCount).toBe(2);
    // Counts stayed within [0, totalCount]: fully-on → no mixed caption.
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("a collapse/re-expand mid row-PATCH does not let a stale list GET undo the committed row", async () => {
    const rowGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const secondListGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    let listGetCount = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 1, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
        listGetCount += 1;
        // First GET loads rows; the second (after re-expand) is deferred and
        // will carry the STALE pre-toggle c1=off flag.
        if (listGetCount === 1)
          return jsonRes({ creators: [rowOff("c1"), rowOn("c2")] });
        return secondListGate.promise;
      }
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest")
        return rowGate.promise;
      return jsonRes({}, false);
    });

    render(<AlertsDigestToggle variant="brand" />);
    await screen.findByTestId("alerts-digest-toggle");
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle")); // expand
    const c1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");

    fireEvent.click(c1); // c1 off -> on, row PATCH deferred (in flight)
    await waitFor(() => expect(c1).toHaveAttribute("aria-checked", "true"));

    // Collapse then re-expand → a SECOND list GET starts while the PATCH runs.
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle")); // collapse
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle")); // re-expand

    // Row PATCH commits, THEN the stale second GET resolves with c1=off.
    await act(async () => {
      rowGate.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    });
    await act(async () => {
      secondListGate.resolve({
        ok: true,
        json: () => Promise.resolve({ creators: [rowOff("c1"), rowOn("c2")] }),
      });
    });

    const c1b = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(c1b).toHaveAttribute("aria-checked", "true"); // committed row survives
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "true");
  });
});

/**
 * G2 (round 4) — the bulk/row mutual exclusion is a synchronously-acquired,
 * shared, ref-backed lock. Two interactions dispatched in the SAME batch (before
 * React flushes the effect-driven `disabled`/`rowBusy` props) must resolve to
 * exactly ONE mutation: the second to run loses the lock and no-ops.
 */
describe("AlertsDigestToggle · G2 synchronous bulk/row lock (round 4)", () => {
  function installPending(): { url: string }[] {
    const patchCalls: { url: string }[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 1, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return jsonRes({ creators: [rowOff("c1"), rowOn("c2")] });
      if (method === "PATCH") {
        patchCalls.push({ url });
        // Never resolves — we only assert the mutation STARTED (fetch fired).
        return new Promise(() => {});
      }
      return jsonRes({}, false);
    });
    return patchCalls;
  }

  async function mountExpanded() {
    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const row = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    return { bulk, row };
  }

  const click = (el: Element) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  it("row→bulk dispatched in one batch starts exactly ONE mutation (the row's)", async () => {
    const patchCalls = installPending();
    const { bulk, row } = await mountExpanded();

    // Both clicks in a SINGLE act so no re-render (and no disabled flip) occurs
    // between them — only the synchronous lock can prevent the second mutation.
    act(() => {
      click(row);
      click(bulk);
    });

    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].url).toBe("/api/brand/creators/c1/digest");
  });

  it("bulk→row dispatched in one batch starts exactly ONE mutation (the bulk's)", async () => {
    const patchCalls = installPending();
    const { bulk, row } = await mountExpanded();

    act(() => {
      click(bulk);
      click(row);
    });

    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].url).toBe("/api/brand/alerts/digest");
  });
});

/**
 * The per-creator "Send test" action is INTENTIONALLY exempt from the bulk/row
 * lock — it never mutates `discordDigestEnabled`, so it must fire even while a
 * bulk save holds the lock.
 */
describe("AlertsDigestToggle · test-send exempt from the lock (round 4)", () => {
  it("fires a per-creator test send even while a bulk save is in flight", async () => {
    const bulkGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    let testPosted = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 2, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return jsonRes({ creators: [rowOn("c1"), rowOn("c2")] });
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return bulkGate.promise; // bulk save stays in flight → holds the lock
      if (method === "POST" && url === "/api/brand/creators/c1/digest/test") {
        testPosted = true;
        return jsonRes({ ok: true });
      }
      return jsonRes({}, false);
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const testBtn = await screen.findByTestId("alerts-digest-test-c1");

    // Start a bulk save (all-on → off); its PATCH stays pending, lock held.
    fireEvent.click(bulk);
    await waitFor(() => expect(bulk).toBeDisabled());

    // The test send must still fire despite the held bulk lock.
    fireEvent.click(testBtn);
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Test digest sent"),
    );
    expect(testPosted).toBe(true);
  });
});

/**
 * G3 (round 5, finding 2) — when a bulk set races a slow FIRST-load list GET,
 * the stale pre-bulk payload is NOT authoritatively reconcilable (some returned
 * rows may never have been touched by the bulk: a creator added after it, or a
 * row another admin turned OFF). The component must DISCARD it and re-fetch
 * authoritative list state, never synthesize every flag from `bulkChange`.
 */
describe("AlertsDigestToggle · G3 stale first-load payload re-fetched, not synthesized (round 5)", () => {
  it("a row that was never part of the bulk survives OFF via the authoritative retry", async () => {
    const listGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    let listGetCount = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 0, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
        listGetCount += 1;
        // First GET: slow, pre-bulk flags (both OFF). Authoritative re-fetch:
        // c1 ON (the bulk set it) but c2 OFF — c2 was added / toggled-off AFTER
        // the bulk and was NEVER part of it. Synthesizing every returned flag
        // from bulkChange would force c2 ON while the DB holds OFF (the bug).
        return listGetCount === 1
          ? listGate.promise
          : jsonRes({ creators: [rowOn("c1"), rowOff("c2")] });
      }
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return jsonRes({ ok: true, updatedCount: 2 });
      return jsonRes({}, false);
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle")); // expand → first GET
    fireEvent.click(bulk); // bulk ON completes before the first GET resolves
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
    await act(async () => {
      await Promise.resolve();
    });

    // Stale first GET resolves with pre-bulk (all-off) flags → discarded.
    await act(async () => {
      listGate.resolve({
        ok: true,
        json: () => Promise.resolve({ creators: [rowOff("c1"), rowOff("c2")] }),
      });
    });

    // Authoritative retry: real per-row state — c1 ON, c2 OFF (never forced ON).
    const c1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(c1).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "false");
    expect(listGetCount).toBe(2);
  });
});

/**
 * G4 (round 5, finding 1) — a rejected same-row duplicate must not leave a
 * phantom row lock. The OLD row holder was un-tracked: two same-batch clicks on
 * one row both acquired it (ref-count 2); if only one settled, the lock stayed
 * in "row" mode and every later bulk click silently no-op'd. The ID-aware lock
 * fires exactly one PATCH and releases cleanly.
 */
describe("AlertsDigestToggle · G4 same-row duplicate leaves the shared lock clean (round 5)", () => {
  const click = (el: Element) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  it("fires one PATCH for a same-row double click and keeps the bulk usable once it settles", async () => {
    let resolveRow: (v: unknown) => void = () => {};
    const patchCalls: string[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return jsonRes({ enabledCount: 1, totalCount: 2 });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return jsonRes({ creators: [rowOff("c1"), rowOn("c2")] });
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
        patchCalls.push(url);
        return new Promise((r) => {
          resolveRow = r;
        });
      }
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return jsonRes({ ok: true, updatedCount: 2 });
      return jsonRes({}, false);
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const rowToggle = await screen.findByTestId("alerts-digest-creator-toggle-c1");

    // Two clicks on c1 in one batch → exactly one PATCH (duplicate rejected by
    // the ID-aware lock, NOT by acquiring a second never-released row lock).
    act(() => {
      click(rowToggle);
      click(rowToggle);
    });
    expect(patchCalls).toHaveLength(1);

    // Bulk frozen while the row PATCH is in flight.
    await waitFor(() => expect(bulk).toBeDisabled());

    // Resolve the single row PATCH → the shared lock returns to idle.
    resolveRow({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(bulk).not.toBeDisabled());

    // Prove the lock is truly idle: a bulk set now actually dispatches (a
    // phantom row lock would make this click silently no-op).
    fireEvent.click(bulk);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
  });
});

// @vitest-environment jsdom
/**
 * Round 5, finding 3 — a mutation PATCH that never settles must not hold the
 * lock (and the saving/row-busy freeze) forever. Both the bulk PATCH
 * (AlertsDigestToggle) and the per-creator row PATCH (AlertsDigestCreatorList)
 * are bounded by an AbortController timeout. A timeout is an AMBIGUOUS write:
 * the request is aborted, the lock is released, and the component re-fetches
 * AUTHORITATIVE state (counts for the bulk switch, the list for a row) rather
 * than blind-reverting the optimistic value (which would lie if the write DID
 * commit).
 *
 * This file mocks DIGEST_PATCH_TIMEOUT_MS down to a few ms so the REAL timers
 * fire deterministically — keeping it isolated from the deferred-promise tests
 * in the sibling files, whose in-flight PATCHes would otherwise be aborted by a
 * short global timeout.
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

// Shorten the PATCH timeout AND the reconciliation backoff so the REAL timers
// fire within the test; keep the real guard hook + `reconcileWithBackoff`
// (spread from `actual`) intact. The backoff is [0, 5, 15]ms → 3 spaced reads
// so a "late commit lands between read 1 and read 2" scenario is deterministic.
vi.mock("@/components/alerts/useDigestMutationGuard", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/components/alerts/useDigestMutationGuard")
    >();
  return {
    ...actual,
    DIGEST_PATCH_TIMEOUT_MS: 25,
    DIGEST_RECONCILE_BACKOFF_MS: [0, 5, 15],
  };
});

// GlassCard (used by AlertsDigestToggle) renders motion.div — cache the proxy
// per tag so the subtree isn't remounted every render.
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
import { AlertsDigestCreatorList } from "@/components/alerts/AlertsDigestCreatorList";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

type Row = {
  id: string;
  name: string;
  email: string;
  image: null;
  discordDigestEnabled: boolean;
  discord: { connected: boolean; channelMapped: boolean };
};
const row = (id: string, enabled: boolean): Row => ({
  id,
  name: `Creator ${id}`,
  email: `${id}@example.com`,
  image: null,
  discordDigestEnabled: enabled,
  discord: { connected: true, channelMapped: true },
});

// A PATCH that never settles on its own — it rejects with an AbortError ONLY
// when the component's timeout aborts its signal, exactly like a real stalled
// connection killed by the AbortController.
function stallUntilAbort(init?: RequestInit): Promise<never> {
  return new Promise((_, reject) => {
    const signal = init?.signal as AbortSignal | undefined;
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });
}

describe("AlertsDigestCreatorList · row PATCH timeout (finding 3)", () => {
  it("aborts a stalled row PATCH, re-fetches the authoritative list (no blind rollback), and frees the row lock", async () => {
    let listGetCount = 0;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGetCount += 1;
          // First load: c1 OFF. The authoritative RE-fetch (after the timeout)
          // returns c1 ON — the server DID commit, so a blind rollback to OFF
          // would have lied. This distinguishes "re-fetch" from "blind revert".
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({ creators: [row("c1", listGetCount >= 2)] }),
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init);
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
    expect(sw).toHaveAttribute("aria-checked", "false");

    fireEvent.click(sw); // OFF -> ON optimistic; PATCH stalls
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // The timeout aborts the PATCH → authoritative re-fetch runs. Round 6 made
    // this a BOUNDED-BACKOFF re-read (multiple spaced GETs, last read wins), so
    // at least the mount GET + one reconcile read have fired.
    await waitFor(() => expect(listGetCount).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Row shows the authoritative (committed) ON — NOT blind-rolled-back to OFF.
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );

    // The row lock was released: a subsequent toggle dispatches a fresh PATCH
    // (a stuck lock would silently no-op it).
    fireEvent.click(screen.getByTestId("alerts-digest-creator-toggle-c1"));
    await waitFor(() => expect(patchCalls).toHaveLength(2));
  });
});

describe("AlertsDigestToggle · bulk PATCH timeout (finding 3)", () => {
  it("aborts a stalled bulk PATCH, re-fetches authoritative counts (no blind revert), and frees the bulk lock", async () => {
    let countsGetCount = 0;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGetCount += 1;
          // Mount: none enabled. Authoritative re-fetch (after timeout): all
          // enabled — the bulk DID commit, so a blind revert to {0,10} lies.
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve(
                countsGetCount >= 2
                  ? { enabledCount: 10, totalCount: 10 }
                  : { enabledCount: 0, totalCount: 10 },
              ),
          });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw); // OFF -> ON optimistic; bulk PATCH stalls
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Timeout → authoritative counts re-fetch. Round 6 made this a
    // BOUNDED-BACKOFF re-read (multiple spaced GETs), so at least the mount GET
    // + one reconcile read have fired.
    await waitFor(() => expect(countsGetCount).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Switch reflects the authoritative (committed) ON — never blind-reverted
    // to the pre-click OFF.
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(sw).not.toBeDisabled();

    // Bulk lock freed: a subsequent toggle dispatches a fresh PATCH.
    fireEvent.click(sw);
    await waitFor(() => expect(patchCalls).toHaveLength(2));
  });
});

/**
 * Round 6, finding 1 — a per-creator ROW timeout must reconcile BOTH slices:
 * the row's own value AND the aggregate bulk switch/count. The old code reloaded
 * only the row list, leaving the bulk switch stale (row ON while the switch
 * stayed OFF). Mounting the full AlertsDigestToggle proves both converge.
 */
describe("AlertsDigestToggle · row timeout reconciles BOTH slices (round 6, finding 1)", () => {
  it("a committed-but-stalled row PATCH converges the row AND the aggregate switch (no stale bulk switch)", async () => {
    let committed = false; // server-side commit; the PATCH response still stalls
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve(
                committed
                  ? { enabledCount: 1, totalCount: 1 }
                  : { enabledCount: 0, totalCount: 1 },
              ),
          });
        }
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ creators: [row("c1", committed)] }),
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          committed = true; // the write DID commit — the response just stalls
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).toHaveAttribute("aria-checked", "false");

    fireEvent.click(sw); // OFF -> ON optimistic; row PATCH commits but stalls
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Row converges to the committed ON…
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    // …AND the aggregate bulk switch converges too (finding 1: it used to stay
    // OFF, leaving row ON / switch OFF).
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
    // Fully on (1 of 1) — no mixed caption disagreeing with the switch.
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });
});

/**
 * Round 6, finding 2 — a BULK timeout must reconcile BOTH slices: the aggregate
 * counts AND every already-loaded per-creator row. The old code refreshed only
 * the counts, leaving expanded rows stale (counts all-ON while every row stayed
 * OFF). `bulkChange` is emitted only on definite success, so a stalled bulk
 * PATCH never mirrors onto the rows — only the coherent reconcile can.
 */
describe("AlertsDigestToggle · bulk timeout reconciles BOTH slices (round 6, finding 2)", () => {
  it("a committed-but-stalled bulk PATCH refreshes the counts AND every loaded row", async () => {
    let committed = false;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve(
                committed
                  ? { enabledCount: 3, totalCount: 3 }
                  : { enabledCount: 0, totalCount: 3 },
              ),
          });
        }
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                creators: [
                  row("c1", committed),
                  row("c2", committed),
                  row("c3", committed),
                ],
              }),
          });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          patchCalls.push(url);
          committed = true;
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    // Load the rows FIRST (all OFF), so they are the "already-loaded stale"
    // rows finding 2 is about.
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const r1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(r1).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "false");

    fireEvent.click(bulk); // bulk ON; commits server-side but the response stalls
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Counts converge → switch ON…
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
    // …AND every already-loaded row refreshes to ON (finding 2: rows used to
    // stay OFF while the counts flipped ON).
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c3"),
    ).toHaveAttribute("aria-checked", "true");
  });
});

/**
 * Round 6, finding 3 — aborting the browser fetch does NOT cancel the server
 * write, so the FIRST post-timeout re-read can race a late commit and read the
 * OLD value. The bounded-backoff re-reads must let a LATER read pick up the
 * commit (last successful read wins). Modelled deterministically: the list GET
 * reads OLD (OFF) on the first reconcile read and NEW (ON) from the second on.
 */
describe("AlertsDigestCreatorList · late commit picked up by backoff (round 6, finding 3)", () => {
  it("a commit landing AFTER the first reconcile read is picked up by a later read", async () => {
    let listGet = 0;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGet += 1;
          // GET #1 = mount (OFF). GET #2 = first reconcile read, commit NOT yet
          // landed (still OFF). GET #3+ = later reads, commit landed (ON). If
          // the reconcile stopped at the first read the row would be stuck OFF.
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ creators: [row("c1", listGet >= 3)] }),
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init);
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
    expect(sw).toHaveAttribute("aria-checked", "false");

    fireEvent.click(sw); // OFF -> ON optimistic; PATCH stalls
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    // Backoff runs: read 1 (listGet=2) OLD, read 2 (listGet=3) NEW.
    await waitFor(() => expect(listGet).toBeGreaterThanOrEqual(3));
    // Final UI reflects the LATE-committed ON — not the OLD value the first
    // reconcile read returned.
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
  });
});

/**
 * Round 6, finding 3 — when reconciliation cannot establish authoritative state
 * (every bounded-backoff read fails), the component surfaces a RETRY affordance
 * rather than leaving confidently-stale UI, and a subsequent retry converges.
 * Two slices, two retries: the parent counts, and the child list.
 */
describe("AlertsDigestToggle · counts convergence-failure surfaces a retry (round 6, finding 3)", () => {
  it("shows a retry when every counts re-read fails, then converges on retry", async () => {
    let countsShouldFail = false;
    let committed = false;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          if (countsShouldFail) {
            return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
          }
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve(
                committed
                  ? { enabledCount: 3, totalCount: 3 }
                  : { enabledCount: 0, totalCount: 3 },
              ),
          });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          patchCalls.push(url);
          committed = true;
          countsShouldFail = true; // every reconcile counts read will now fail
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />); // list stays collapsed
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(bulk); // bulk PATCH stalls; reconcile counts reads all fail
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Convergence failed → retry affordance appears (not confidently-stale UI).
    const retry = await screen.findByTestId("alerts-digest-counts-retry");

    // Recover the server, retry → counts converge and the retry disappears.
    countsShouldFail = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("alerts-digest-counts-retry")).toBeNull(),
    );
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
  });
});

describe("AlertsDigestCreatorList · list convergence-failure surfaces a retry (round 6, finding 3)", () => {
  it("shows a retry when every list re-read fails, then converges on retry", async () => {
    let listShouldFail = false;
    let committed = false;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          if (listShouldFail) {
            return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
          }
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ creators: [row("c1", committed)] }),
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          committed = true;
          listShouldFail = true; // every reconcile list read will now fail
          return stallUntilAbort(init);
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
    expect(sw).toHaveAttribute("aria-checked", "false");

    fireEvent.click(sw); // PATCH stalls; reconcile list reads all fail
    await waitFor(() => expect(patchCalls).toHaveLength(1));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    const retry = await screen.findByTestId("alerts-digest-reconcile-retry");

    // Recover + retry → list re-reads the committed ON and the retry disappears.
    listShouldFail = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("alerts-digest-reconcile-retry")).toBeNull(),
    );
  });
});

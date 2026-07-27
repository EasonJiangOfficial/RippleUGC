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
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

// Shorten the PATCH timeout, the reconciliation backoff, AND the per-read
// reconcile timeout so the REAL timers fire within the test; keep the real guard
// hook + `reconcileWithBackoff` (spread from `actual`) intact. The backoff is
// [0, 5, 15]ms ABSOLUTE offsets → 3 spaced reads so a "late commit lands between
// read 1 and read 2" scenario is deterministic. The per-read timeout (40ms)
// bounds a reconcile GET that never settles (round 7, finding 3) — it is longer
// than the backoff gaps so a promptly-resolving read never trips it, but short
// enough that a never-resolving read aborts within the test.
vi.mock("@/components/alerts/useDigestMutationGuard", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/components/alerts/useDigestMutationGuard")
    >();
  return {
    ...actual,
    DIGEST_PATCH_TIMEOUT_MS: 25,
    DIGEST_RECONCILE_BACKOFF_MS: [0, 5, 15],
    DIGEST_RECONCILE_READ_TIMEOUT_MS: 40,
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

// A manually-resolvable promise — used to hold a fetch "in flight" across a
// deliberate interleaving (a concurrent sibling PATCH, a reconcile read that
// must still be open while a superseding mutation dispatches).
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
const jsonRes = (body: unknown, ok = true) =>
  Promise.resolve({ ok, json: () => Promise.resolve(body) });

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

/**
 * Round 7, finding 1 (STRUCTURAL) — a per-row reconcile must NEVER clobber a
 * concurrently-saving sibling row. Repro: start row A, then row B; A times out
 * while B is still pending. A whole-list reconcile GET taken WHILE B is in
 * flight carries B's OLD value, so applying it would strand B disabled even
 * though its PATCH later commits enabled. Directive A fixes this as a CLASS:
 * reconciliation runs ONLY when ALL mutations are idle, so A's reconcile is
 * deferred until B settles, then reads authoritative state — rows AND counts.
 */
describe("AlertsDigestToggle · concurrent-row reconcile never clobbers a saving sibling (round 7, finding 1)", () => {
  it("A times out and defers its reconcile while B is pending; once B commits, BOTH rows and the counts converge to the DB", async () => {
    let aCommitted = false; // A's write commits server-side, but its response stalls → timeout
    let bCommitted = false; // B commits ONLY when its (deferred) response resolves
    const bPatch = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          const enabled = (aCommitted ? 1 : 0) + (bCommitted ? 1 : 0);
          return jsonRes({ enabledCount: enabled, totalCount: 2 });
        }
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          return jsonRes({
            creators: [row("c1", aCommitted), row("c2", bCommitted)],
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push("c1");
          aCommitted = true;
          return stallUntilAbort(init);
        }
        if (method === "PATCH" && url === "/api/brand/creators/c2/digest") {
          patchCalls.push("c2");
          // While pending, a list GET still reads c2's OLD (OFF) value — the
          // exact payload the buggy reconcile would strand onto the row.
          return bPatch.promise;
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const swA = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const swB = screen.getByTestId("alerts-digest-creator-toggle-c2");
    expect(swA).toHaveAttribute("aria-checked", "false");
    expect(swB).toHaveAttribute("aria-checked", "false");

    fireEvent.click(swA); // A: optimistic ON, PATCH stalls → will time out
    fireEvent.click(swB); // B: optimistic ON, PATCH pending (not yet committed)
    await waitFor(() => expect(patchCalls).toEqual(["c1", "c2"]));

    // A times out → ambiguous reconcile requested. It MUST be deferred while B is
    // still in flight (finding 1); a reconcile now would read c2's OLD OFF.
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );

    // Now B commits + resolves. Settling the last mutation runs the deferred
    // reconcile against authoritative state.
    bCommitted = true;
    bPatch.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });

    // Both rows converge to the committed ON — B is NEVER stranded OFF…
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c2"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    // …and the aggregate matches the DB (2 of 2 → switch ON, no mixed caption).
    // Without the reconcile the counts would stall at 1/2, since A's success
    // handler (which increments the count) never ran.
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });
});

/**
 * Round 7, finding 2 (STRUCTURAL) + directive B — the bulk switch bumps the
 * shared epoch at DISPATCH, exactly like a row. A reconcile GET that is IN
 * FLIGHT when a new bulk toggle dispatches must therefore YIELD rather than apply
 * its stale payload over the new optimistic value. This is the mutation-smoke
 * target: removing the dispatch epoch bump makes the stale read apply and this
 * test goes RED.
 */
describe("AlertsDigestToggle · in-flight reconcile yields to a superseding bulk toggle (round 7, finding 2 / directive B)", () => {
  it("a stale counts GET resolving mid-flight does NOT overwrite the new toggle's optimistic value; the successful toggle stays reflected", async () => {
    let dbEnabled = 0; // committed DB enabled count
    const total = 3;
    let countsGet = 0;
    let bulkPatch = 0;
    const staleCountsGate =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const secondPatchGate =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGet += 1;
          // #1 = mount. #2 = the first reconcile read (held open across the 2nd
          // dispatch — the "stale GET"). #3+ = authoritative re-reads.
          if (countsGet === 2) return staleCountsGate.promise;
          return jsonRes({ enabledCount: dbEnabled, totalCount: total });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          bulkPatch += 1;
          if (bulkPatch === 1) {
            dbEnabled = total; // 1st bulk ON commits server-side, response stalls → timeout
            return stallUntilAbort(init);
          }
          return secondPatchGate.promise; // 2nd bulk (OFF) — held pending
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />); // list stays collapsed
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(bulk); // 1st bulk ON → optimistic all-on; PATCH stalls
    await waitFor(() => expect(bulkPatch).toBe(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // The reconcile's first counts read is now IN FLIGHT (held on the gate).
    await waitFor(() => expect(countsGet).toBe(2));
    // Optimistic all-on is not reverted on an ambiguous timeout → switch shows ON.
    expect(bulk.getAttribute("aria-checked")).toBe("true");

    // Dispatch a NEW bulk toggle (→ OFF) WHILE the reconcile read is in flight.
    // Directive B bumps the epoch here at dispatch.
    fireEvent.click(bulk);
    await waitFor(() => expect(bulkPatch).toBe(2));
    // New optimistic value: OFF.
    expect(bulk.getAttribute("aria-checked")).toBe("false");

    // The stale reconcile GET now resolves carrying the OLD all-on counts. The
    // dispatch epoch bump must make the reconcile YIELD, so this stale payload is
    // discarded — the switch stays on the new toggle's optimistic OFF.
    await act(async () => {
      staleCountsGate.resolve({
        ok: true,
        json: () => Promise.resolve({ enabledCount: total, totalCount: total }),
      });
    });
    // LOAD-BEARING (mutation smoke): remove the dispatch epoch bump and the stale
    // ON is applied here instead → this assertion flips to "true" → RED.
    expect(bulk.getAttribute("aria-checked")).toBe("false");

    // The 2nd toggle now commits OFF and succeeds; the switch stays OFF and the
    // re-armed reconcile reads the authoritative all-off state.
    dbEnabled = 0;
    await act(async () => {
      secondPatchGate.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true }),
      });
    });
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));
  });
});

/**
 * Round 7, finding 3 (STRUCTURAL) + directive D — a reconciliation GET that
 * never settles must not block the schedule forever. Each read is bounded by its
 * OWN AbortController timeout, so a never-resolving read is aborted, counts as a
 * failed read, and the loop advances. When every read times out, a Retry
 * affordance appears (never confidently-stale UI); recovering + retrying
 * converges.
 */
describe("AlertsDigestCreatorList · never-resolving reconcile GET is bounded per-read (round 7, finding 3)", () => {
  it("aborts each stalled reconcile read at the per-read timeout, still makes later attempts, then surfaces Retry", async () => {
    let listGet = 0;
    let stallReconcile = true;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGet += 1;
          if (listGet === 1) return jsonRes({ creators: [row("c1", false)] });
          // Reconcile reads: never settle on their own → the per-read
          // AbortController timeout must abort each one.
          if (stallReconcile) return stallUntilAbort(init);
          return jsonRes({ creators: [row("c1", true)] }); // recovered: committed ON
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init); // PATCH times out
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

    fireEvent.click(sw); // OFF -> ON optimistic; PATCH stalls → times out
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );

    // Later reconcile reads STILL occur despite the first never resolving on its
    // own — the per-read timeout unblocks the schedule (finding 3: `await read()`
    // no longer blocks forever). mount(1) + 3 bounded reconcile reads = 4.
    await waitFor(() => expect(listGet).toBeGreaterThanOrEqual(4), {
      timeout: 3000,
    });

    // Every read failed → a Retry affordance appears, not confidently-stale UI.
    const retry = await screen.findByTestId("alerts-digest-reconcile-retry");

    // Recover the server + retry → the list re-reads the committed ON and the
    // retry disappears.
    stallReconcile = false;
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

/**
 * Round 7 (STRUCTURAL) directive A — a reconcile that YIELDS to a superseding
 * mutation mid-flight must AUTO-RESTART once that mutation settles, and converge
 * to authoritative state. Here row c1's ambiguous timeout leaves an OPTIMISTIC
 * "on" that the server never actually committed; a superseding c2 toggle makes
 * the in-flight reconcile yield. Only the auto-restart (after c2 settles) re-reads
 * the truth — c1 back OFF — so c1 landing OFF proves the yield converged.
 */
describe("AlertsDigestCreatorList · a yielded reconcile auto-restarts after the superseding mutation settles (round 7, directive A)", () => {
  it("re-reads authoritative state after the superseding mutation settles (the optimistic-but-uncommitted row is corrected)", async () => {
    let dbC1 = false; // c1's PATCH is ambiguous and NEVER actually commits (stays OFF)
    let dbC2 = false; // c2 commits ON when its (deferred) PATCH resolves
    let listGet = 0;
    const readGate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patch2Gate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGet += 1;
          if (listGet === 2) return readGate.promise; // the first reconcile read — held
          return jsonRes({ creators: [row("c1", dbC1), row("c2", dbC2)] });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push("c1");
          return stallUntilAbort(init); // ambiguous timeout; server does NOT commit
        }
        if (method === "PATCH" && url === "/api/brand/creators/c2/digest") {
          patchCalls.push("c2");
          return patch2Gate.promise; // superseding mutation — held pending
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
    const swC1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const swC2 = screen.getByTestId("alerts-digest-creator-toggle-c2");
    expect(swC1).toHaveAttribute("aria-checked", "false");

    fireEvent.click(swC1); // c1 optimistic ON; PATCH stalls → times out
    await waitFor(() => expect(patchCalls).toContain("c1"));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // The first reconcile read is now IN FLIGHT (held on the gate).
    await waitFor(() => expect(listGet).toBe(2));

    // Superseding mutation: toggle c2 while the reconcile read is in flight
    // (directive B bumps the epoch at dispatch → the reconcile will yield).
    fireEvent.click(swC2); // c2 optimistic ON; PATCH pending
    await waitFor(() => expect(patchCalls).toContain("c2"));

    // The held reconcile read resolves → it must YIELD (epoch advanced), so the
    // deferred reconcile re-arms rather than applying.
    await act(async () => {
      readGate.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ creators: [row("c1", true), row("c2", false)] }),
      });
    });

    // c2 commits ON and succeeds → settling it auto-restarts the yielded
    // reconcile, which now reads authoritative state.
    dbC2 = true;
    await act(async () => {
      patch2Gate.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    });

    // c1 converges to the authoritative OFF (its optimistic ON was never
    // committed) — ONLY the auto-restarted reconcile produces this…
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "false"),
    );
    // …and c2 stays at its committed ON.
    expect(
      screen.getByTestId("alerts-digest-creator-toggle-c2"),
    ).toHaveAttribute("aria-checked", "true");
  });
});

/**
 * Round 8 (codex review G) — the reconcile lifecycle effect sets
 * `unmountedRef.current = true` in cleanup but must ALSO reset it to `false` in
 * the setup body. React Strict Mode's DEV setup→cleanup→setup cycle preserves
 * the ref, so without the reset the cleanup's `true` persists onto the still-
 * mounted re-run and permanently short-circuits `requestCountsReconcile` /
 * `requestRowsReconcile` — silently disabling the whole reconcile feature.
 *
 * TEST 1 (mutation-smoke target): under <StrictMode>, a bulk PATCH timeout must
 * STILL run reconciliation GETs and converge to authoritative state. Removing
 * the setup-body reset makes this go RED (no reconcile GET fires; the switch is
 * stranded on the optimistic value).
 */
describe("AlertsDigestToggle · StrictMode reconcile survives the dev double-invoke (round 8, test 1)", () => {
  it("under <StrictMode>, a bulk PATCH timeout still runs reconciliation GETs and converges the switch to authoritative state", async () => {
    let countsGet = 0;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGet += 1;
          // Server NEVER commits (the PATCH stalls, then aborts) — authoritative
          // stays OFF. A working reconcile converges the optimistic ON back to
          // OFF; a StrictMode-poisoned `unmountedRef` never lets the reconcile
          // run, stranding the switch ON.
          return jsonRes({ enabledCount: 0, totalCount: 10 });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(
      <StrictMode>
        <AlertsDigestToggle variant="brand" />
      </StrictMode>,
    );
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    // Baseline: only the mount GET(s) so far — no reconcile has run yet.
    const countsGetAfterMount = countsGet;

    fireEvent.click(sw); // OFF -> ON optimistic; bulk PATCH stalls → times out
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );

    // LOAD-BEARING (mutation smoke): with the setup-body reset removed, the
    // StrictMode cleanup leaves `unmountedRef` permanently true, so
    // requestCountsReconcile early-returns — NO reconcile GET fires and the
    // switch stays stranded on the optimistic ON. Both assertions then flip → RED.
    await waitFor(() => expect(countsGet).toBeGreaterThan(countsGetAfterMount));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
  });
});

/**
 * TEST 2 (mutation-smoke target) — the standalone AlertsDigestCreatorList row
 * path, symmetric to test 1. Under <StrictMode> a row PATCH timeout must STILL
 * run reconciliation GETs and converge the row to authoritative state.
 */
describe("AlertsDigestCreatorList · StrictMode reconcile survives the dev double-invoke (round 8, test 2)", () => {
  it("under <StrictMode>, a standalone row PATCH timeout still runs reconciliation GETs and converges the row to authoritative state", async () => {
    let listGet = 0;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGet += 1;
          // Server NEVER commits — authoritative stays OFF. A working reconcile
          // converges the optimistic ON back to OFF; a StrictMode-poisoned
          // `unmountedRef` never lets it run, stranding the row ON.
          return jsonRes({ creators: [row("c1", false)] });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init);
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(
      <StrictMode>
        <AlertsDigestCreatorList
          variant="brand"
          bulkChange={null}
          onCreatorChanged={vi.fn()}
        />
      </StrictMode>,
    );
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const sw = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(sw).toHaveAttribute("aria-checked", "false");
    // Baseline: only the expand/load GET so far — no reconcile has run yet.
    const listGetAfterLoad = listGet;

    fireEvent.click(sw); // OFF -> ON optimistic; row PATCH stalls → times out
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );

    // LOAD-BEARING (mutation smoke): with the setup-body reset removed, the
    // StrictMode cleanup leaves `unmountedRef` permanently true, so
    // requestRowsReconcile early-returns — NO reconcile GET fires and the row
    // stays stranded on the optimistic ON. Both assertions then flip → RED.
    await waitFor(() => expect(listGet).toBeGreaterThan(listGetAfterLoad));
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "false"),
    );
  });
});

/**
 * TEST 3 — repeated supersession chain. A reconcile must survive being
 * superseded MORE THAN ONCE: c1 times out → its reconcile read is superseded by
 * a c2 mutation (yield + re-arm) → the read restarted after c2 settles is
 * superseded by a c3 mutation (yield + re-arm again) → only after c3 settles
 * does the twice-superseded reconcile finally run against authoritative state
 * and converge. c1's optimistic ON (never committed) landing OFF at the end
 * proves the whole yield→re-arm→yield→re-arm→converge chain held.
 */
describe("AlertsDigestCreatorList · reconcile survives a repeated supersession chain (round 8, test 3)", () => {
  it("timeout → B supersedes (yield+re-arm) → B settles → C supersedes the restart (yield+re-arm) → C settles → final reconcile converges", async () => {
    let dbC1 = false; // c1 ambiguous timeout — server NEVER commits (stays OFF)
    let dbC2 = false; // c2 commits ON when its gate resolves
    let dbC3 = false; // c3 commits ON when its gate resolves
    let listGet = 0;
    const readGate1 = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const readGate2 = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patch2Gate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patch3Gate = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
          listGet += 1;
          // #2 = reconcile A's read (held; will yield to c2). #3 = the read after
          // c2 settles (held; will yield to c3). Both carry a STALE c1 ON so, if a
          // yielded read wrongly applied, c1 would be stranded ON.
          if (listGet === 2) return readGate1.promise;
          if (listGet === 3) return readGate2.promise;
          return jsonRes({
            creators: [row("c1", dbC1), row("c2", dbC2), row("c3", dbC3)],
          });
        }
        if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
          patchCalls.push("c1");
          return stallUntilAbort(init); // ambiguous timeout; never commits
        }
        if (method === "PATCH" && url === "/api/brand/creators/c2/digest") {
          patchCalls.push("c2");
          return patch2Gate.promise;
        }
        if (method === "PATCH" && url === "/api/brand/creators/c3/digest") {
          patchCalls.push("c3");
          return patch3Gate.promise;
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
    const swC1 = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(swC1).toHaveAttribute("aria-checked", "false");

    // c1 times out → reconcile A starts; its first read is held (listGet=2).
    fireEvent.click(swC1);
    await waitFor(() => expect(patchCalls).toContain("c1"));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    await waitFor(() => expect(listGet).toBe(2));

    // B (c2) supersedes: its dispatch bumps the epoch while reconcile A's read is
    // in flight. Resolving the held read now makes reconcile A YIELD.
    fireEvent.click(screen.getByTestId("alerts-digest-creator-toggle-c2"));
    await waitFor(() => expect(patchCalls).toContain("c2"));
    await act(async () => {
      readGate1.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            creators: [row("c1", true), row("c2", false), row("c3", false)],
          }),
      });
    });

    // B settles → the deferred reconcile re-arms and its read is held (listGet=3).
    dbC2 = true;
    await act(async () => {
      patch2Gate.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    });
    await waitFor(() => expect(listGet).toBe(3));

    // C (c3) supersedes the RESTARTED reconcile: another dispatch bumps the epoch.
    fireEvent.click(screen.getByTestId("alerts-digest-creator-toggle-c3"));
    await waitFor(() => expect(patchCalls).toContain("c3"));
    await act(async () => {
      readGate2.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            creators: [row("c1", true), row("c2", true), row("c3", false)],
          }),
      });
    });

    // C settles → the twice-superseded reconcile re-arms once more and now reads
    // authoritative state (listGet=4+) with no further mutation → it converges.
    dbC3 = true;
    await act(async () => {
      patch3Gate.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    });

    // c1's optimistic ON — never committed — is corrected to OFF ONLY by the
    // final reconcile at the end of the chain. c2 and c3 stay at committed ON.
    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "false"),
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
 * TEST 4 — settle-emitter ordering pin. A stale reconcile counts read that is
 * IN FLIGHT when a superseding bulk toggle succeeds must NOT overwrite the new
 * value (it yields on the dispatch epoch bump), and the settle-emitter must
 * re-run the deferred reconcile once the superseding toggle commits so the LATER
 * authoritative read wins. Pins both halves of the ordering: no stale overwrite,
 * later reconciliation state wins.
 */
describe("AlertsDigestToggle · settle-emitter ordering pin — stale read yields, re-armed reconcile wins (round 8, test 4)", () => {
  it("an in-flight stale counts read does NOT overwrite a superseding successful toggle; the settle-driven re-read applies authoritative state", async () => {
    let dbEnabled = 0;
    const total = 3;
    let countsGet = 0;
    let bulkPatch = 0;
    let sawReconcileAfterSettle = false;
    // Track whether PATCH #2's response has actually settled (its promise
    // resolved) — the post-settle reconcile GET (the 3rd+ read) must NEVER
    // fire before that, or it would be reading state from before the mutation
    // it's supposed to be reconciling against actually committed.
    let patch2Settled = false;
    let reconcileFiredBeforePatch2Settled = false;
    const staleReadGate =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const secondPatchGate =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGet += 1;
          if (countsGet === 2) return staleReadGate.promise; // reconcile read #1 — held, goes stale
          if (countsGet >= 3) {
            if (!patch2Settled) reconcileFiredBeforePatch2Settled = true;
            sawReconcileAfterSettle = true; // the re-armed, post-settle read
            // MIXED — observably distinct from both the stale-all-ON read
            // above and the new optimistic all-OFF already on screen, so the
            // assertions below can only pass if THIS exact response was
            // applied (not leftover optimistic state that happens to match).
            return jsonRes({ enabledCount: 1, totalCount: total });
          }
          return jsonRes({ enabledCount: dbEnabled, totalCount: total });
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          bulkPatch += 1;
          if (bulkPatch === 1) {
            dbEnabled = total; // #1 ON commits server-side; response stalls → timeout
            return stallUntilAbort(init);
          }
          return secondPatchGate.promise; // #2 OFF — held pending
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />); // list stays collapsed
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(bulk); // #1 ON → optimistic all-on; PATCH stalls → times out
    await waitFor(() => expect(bulkPatch).toBe(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    await waitFor(() => expect(countsGet).toBe(2)); // reconcile read #1 in flight (held)
    expect(bulk.getAttribute("aria-checked")).toBe("true"); // optimistic ON preserved

    // #2 OFF dispatched WHILE the reconcile read is in flight → epoch bumps.
    fireEvent.click(bulk);
    await waitFor(() => expect(bulkPatch).toBe(2));
    expect(bulk.getAttribute("aria-checked")).toBe("false"); // new optimistic OFF

    // The stale reconcile read resolves carrying the OLD all-ON — it MUST yield
    // (no stale overwrite): the switch stays on the new OFF.
    await act(async () => {
      staleReadGate.resolve({
        ok: true,
        json: () => Promise.resolve({ enabledCount: total, totalCount: total }),
      });
    });
    expect(bulk.getAttribute("aria-checked")).toBe("false");

    // #2 commits — the DB actually converges to a MIXED state (e.g. a
    // concurrent per-creator opt-out landed server-side too), distinct from
    // both prior optimistic values, and settle → the deferred reconcile
    // re-arms and reads that authoritative mixed state (later reconciliation
    // wins).
    dbEnabled = 1;
    await act(async () => {
      patch2Settled = true;
      secondPatchGate.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true }),
      });
    });
    await waitFor(() => expect(sawReconcileAfterSettle).toBe(true));
    // The post-settle reconcile GET must never have fired ahead of PATCH #2
    // actually settling.
    expect(reconcileFiredBeforePatch2Settled).toBe(false);
    // Mixed (1 of 3), not fully-off: the switch still renders OFF while mixed
    // (AlertsDigestToggle's `allEnabled` gate), but the caption must now show
    // the AUTHORITATIVE "On for 1 of 3" — proof the reconcile response was
    // actually applied, not just leftover optimistic OFF that happens to
    // coincide on aria-checked alone.
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));
    await waitFor(() =>
      expect(screen.getByTestId("alerts-digest-mixed")).toHaveTextContent(
        "On for 1 of 3 creators",
      ),
    );
  });
});

/**
 * TEST 5 — hung-read for the AGGREGATE COUNTS reconcile (symmetric counterpart
 * to the existing "never-resolving reconcile GET is bounded per-read" row-list
 * test). A never-resolving counts GET is aborted at DIGEST_RECONCILE_READ_TIMEOUT_MS
 * so the backoff still advances; when every read fails, a Retry affordance
 * appears (never confidently-stale UI); recovering + retrying converges.
 */
describe("AlertsDigestToggle · never-resolving counts reconcile GET is bounded per-read (round 8, test 5)", () => {
  it("aborts each stalled counts reconcile read at the per-read timeout, still makes later attempts, then surfaces Retry", async () => {
    let countsGet = 0;
    let stallReconcile = true;
    const patchCalls: string[] = [];
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGet += 1;
          if (countsGet === 1) return jsonRes({ enabledCount: 0, totalCount: 3 });
          // Reconcile reads: never settle on their own → the per-read
          // AbortController timeout must abort each one.
          if (stallReconcile) return stallUntilAbort(init);
          return jsonRes({ enabledCount: 3, totalCount: 3 }); // recovered: committed ON
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          patchCalls.push(url);
          return stallUntilAbort(init); // PATCH times out
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    render(<AlertsDigestToggle variant="brand" />); // list stays collapsed
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(bulk); // OFF -> ON optimistic; bulk PATCH stalls → times out
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );

    // Later reconcile reads STILL occur despite the first never resolving on its
    // own — the per-read timeout unblocks the schedule. mount(1) + 3 bounded
    // reconcile reads = 4.
    await waitFor(() => expect(countsGet).toBeGreaterThanOrEqual(4), {
      timeout: 3000,
    });

    // Every read failed → a Retry affordance appears, not confidently-stale UI.
    const retry = await screen.findByTestId("alerts-digest-counts-retry");

    // Recover the server + retry → the counts re-read the committed ON and the
    // retry disappears.
    stallReconcile = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("alerts-digest-counts-retry")).toBeNull(),
    );
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("true"));
  });
});

/**
 * TEST 6 — unmounting mid-reconcile must abort the in-flight read IMMEDIATELY
 * (not just eventually let it time out) and must not let the backoff schedule
 * start any further read afterwards. Complements TEST 5 (bounded per-read
 * timeout while mounted): this pins the unmount cleanup path itself
 * (`activeReconcileControllersRef` + `unmountedRef`) rather than the
 * per-read AbortController timeout.
 */
describe("AlertsDigestToggle · unmount aborts an in-flight reconcile read immediately (round 8, test 6)", () => {
  it("aborts the in-flight reconcile GET's AbortSignal on unmount and starts no further backoff GET", async () => {
    let countsGet = 0;
    let bulkPatch = 0;
    let reconcileSignal: AbortSignal | null = null;
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && url === "/api/brand/alerts/digest") {
          countsGet += 1;
          if (countsGet === 1) return jsonRes({ enabledCount: 0, totalCount: 3 });
          // Reconcile read — held open indefinitely; only the component's
          // OWN abort (via unmount cleanup or the per-read timeout) settles it.
          reconcileSignal = init?.signal as AbortSignal;
          return stallUntilAbort(init);
        }
        if (method === "PATCH" && url === "/api/brand/alerts/digest") {
          bulkPatch += 1;
          return stallUntilAbort(init); // PATCH times out → triggers reconcile
        }
        throw new Error(`unexpected ${method} ${url}`);
      },
    );

    const { unmount } = render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(bulk.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(bulk); // ON optimistic; PATCH stalls → times out → reconcile starts
    await waitFor(() => expect(bulkPatch).toBe(1));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Digest update timed out — refreshing",
      ),
    );
    // Reconcile read #1 in flight, held open by stallUntilAbort.
    await waitFor(() => expect(countsGet).toBe(2));
    await waitFor(() => expect(reconcileSignal).not.toBeNull());
    expect(reconcileSignal!.aborted).toBe(false);

    unmount();

    // The unmount cleanup aborts the in-flight controller synchronously —
    // no need to wait for the per-read timeout.
    expect(reconcileSignal!.aborted).toBe(true);

    const countsAtUnmount = countsGet;
    // Wait past the ENTIRE backoff window ([0, 5, 15]ms) plus the per-read
    // timeout (40ms) — long enough for another backoff GET to have started
    // if the unmount hadn't stopped the loop.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(countsGet).toBe(countsAtUnmount);
  });
});

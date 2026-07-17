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

// Shorten the PATCH timeout so real setTimeout fires within the test; keep the
// real guard hook and everything else intact.
vi.mock("@/components/alerts/useDigestMutationGuard", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/components/alerts/useDigestMutationGuard")
    >();
  return { ...actual, DIGEST_PATCH_TIMEOUT_MS: 25 };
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

    // The timeout aborts the PATCH → authoritative re-fetch runs.
    await waitFor(() => expect(listGetCount).toBe(2));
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

    // Timeout → authoritative counts re-fetch.
    await waitFor(() => expect(countsGetCount).toBe(2));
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

// @vitest-environment jsdom
/**
 * Per-chip Retry action (inspiration-fix FIX 2) — coverage round: this UI
 * shipped with zero tests. Covers: the icon renders ONLY on errored chips,
 * clicking it fires the retry POST, the in-flight (spinner/disabled) state,
 * and both failure modes the component actually implements.
 *
 * NOTE on "error toast": the CURRENT implementation has no toast on retry
 * failure — `handleRetrySource`'s `else` branch re-fetches the source list
 * (409/429 re-sync so the chip reflects the server's truth) and its `catch`
 * branch (network error) just resets the in-flight flag and leaves the chip
 * as-is, per its own inline comments. Per TDD-against-current-implementation
 * discipline, these tests assert that REAL behavior rather than a toast that
 * does not exist in the code — flagged as a discrepancy from the "error
 * toast on failure" ask in the coverage-round brief, not fixed here (adding
 * a toast is a product/UX change outside "write tests for existing code").
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: () => null,
}));

import { InspirationSection } from "@/components/campaigns/InspirationSection";

const fetchMock = vi.fn();

const HEALTHY_SOURCE = {
  id: "src_ok",
  origin: "MANUAL",
  platform: "INSTAGRAM",
  username: "healthy_creator",
  publicCreatorId: "pc_ok",
  lastScrapedAt: "2026-05-01T00:00:00Z",
  scrapeError: null,
  videos: [],
};

const ERRORED_SOURCE = {
  id: "src_err",
  origin: "MANUAL",
  platform: "INSTAGRAM",
  username: "broken_creator",
  publicCreatorId: "pc_err",
  lastScrapedAt: "2026-05-01T00:00:00Z",
  scrapeError: "Account is private",
  videos: [],
};

/** Deferred promise so a test can control exactly when the retry POST resolves. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installGetInspiration(sources: unknown[]) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url.includes("/retry") && init?.method === "POST") {
      // Overridden per-test via fetchMock.mockImplementationOnce for the
      // retry call itself; this fallback should not normally be hit.
      return Promise.resolve({ ok: true, json: async () => ({ source: {} }) });
    }
    if (url.endsWith("/api/campaigns/c1/inspiration")) {
      return Promise.resolve({ ok: true, json: async () => ({ sources }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("InspirationSection retry icon — renders only on errored chips", () => {
  it("shows exactly one 'Retry fetch' button, on the errored chip, not the healthy one", async () => {
    installGetInspiration([HEALTHY_SOURCE, ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@healthy_creator")).toBeInTheDocument();
      expect(screen.getByText("@broken_creator")).toBeInTheDocument();
    });

    const retryButtons = screen.getAllByTitle("Retry fetch");
    expect(retryButtons).toHaveLength(1);
    // The single retry button sits in the SAME chip as the errored username
    // (not the healthy one) — walk up to the chip container and confirm.
    const chip = retryButtons[0].closest(".rounded-full");
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain("broken_creator");
    expect(chip!.textContent).not.toContain("healthy_creator");
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
  });

  it("does not render the retry icon at all when nothing has errored", async () => {
    installGetInspiration([HEALTHY_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@healthy_creator")).toBeInTheDocument();
    });
    expect(screen.queryByTitle("Retry fetch")).toBeNull();
  });
});

describe("InspirationSection retry icon — fires the POST + in-flight state", () => {
  it("POSTs to the campaign-scoped retry endpoint and disables the button (spinner) while in flight", async () => {
    installGetInspiration([ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@broken_creator")).toBeInTheDocument();
    });

    const { promise, resolve } = deferred<{
      ok: boolean;
      json: () => Promise<unknown>;
    }>();
    fetchMock.mockImplementationOnce(() => promise);

    const button = screen.getByTitle("Retry fetch");
    expect(button).not.toBeDisabled();
    fireEvent.click(button);

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/campaigns/c1/inspiration/src_err/retry",
      { method: "POST" },
    );
    await waitFor(() => {
      expect(screen.getByTitle("Retry fetch")).toBeDisabled();
    });

    // Settle the in-flight request so the test doesn't leak a dangling act().
    resolve({ ok: true, json: async () => ({ source: ERRORED_SOURCE }) });
    await waitFor(() => {
      // Once resolved, scrapingSourceIds gains the id → the retry button
      // itself disappears (renderSourceChip gates on source.scrapeError &&
      // !scrapingSourceIds.has(id)) and the chip flips to the fetching state.
      expect(screen.queryByTitle("Retry fetch")).toBeNull();
    });
    expect(screen.getByText(/Fetching videos/)).toBeInTheDocument();
  });

  it("on success: clears the error chip optimistically and seeds the mid-scrape (Fetching videos…) state", async () => {
    installGetInspiration([ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    });

    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({ source: { ...ERRORED_SOURCE, scrapeError: null, lastScrapedAt: null } }),
    }));
    fireEvent.click(screen.getByTitle("Retry fetch"));

    await waitFor(() => {
      expect(screen.queryByText("Couldn't fetch")).toBeNull();
      expect(screen.getByText(/Fetching videos/)).toBeInTheDocument();
    });
  });
});

describe("InspirationSection retry icon — failure handling (per the CURRENT implementation)", () => {
  it("on a non-ok response (e.g. 409 nothing-to-retry): re-syncs from the server instead of guessing client-side, and re-enables the button", async () => {
    installGetInspiration([ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    });

    // The retry POST 409s...
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: "This source has no failed fetch to retry" }),
    }));
    // ...and the FOLLOW-UP re-sync GET reflects the server's truth: a
    // background scrape already recovered it (no error, has a video).
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({
        sources: [{ ...ERRORED_SOURCE, scrapeError: null, videos: [{ id: "v1" }] }],
      }),
    }));

    fireEvent.click(screen.getByTitle("Retry fetch"));

    await waitFor(() => {
      // Re-synced state wins: no more error chip, no more retry button, and
      // the button is not left permanently disabled.
      expect(screen.queryByText("Couldn't fetch")).toBeNull();
      expect(screen.queryByTitle("Retry fetch")).toBeNull();
    });
    // The chip now shows the re-synced video count instead of the error.
    expect(screen.getAllByText(/1 videos/).length).toBeGreaterThan(0);
    // The retry POST + the follow-up re-sync GET both happened.
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith("/api/campaigns/c1/inspiration"),
      ),
    ).toHaveLength(2); // initial mount fetch + the post-409 re-sync
  });

  it("on a network error (fetch rejects): leaves the chip in its errored state, re-enables the button, does NOT crash or re-sync", async () => {
    installGetInspiration([ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    });

    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("network down")));

    fireEvent.click(screen.getByTitle("Retry fetch"));

    await waitFor(() => {
      expect(screen.getByTitle("Retry fetch")).not.toBeDisabled();
    });
    // The chip is untouched — no re-fetch happened (network error just
    // resets the in-flight flag per the component's own comment).
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith("/api/campaigns/c1/inspiration"),
      ),
    ).toHaveLength(1); // only the initial mount fetch — no re-sync on network error
  });
});

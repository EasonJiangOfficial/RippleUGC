// @vitest-environment jsdom
/**
 * Read-only "View as" session (codex FINAL F5): the InspirationSection's
 * "Add source" form and the per-manual-source trash button both fire mutations
 * (POST/DELETE /api/campaigns/[id]/inspiration[...]) that the middleware 403s
 * while impersonating. They must be HIDDEN under a read-only signal.
 *
 * inspiration-fix (FIX 5): the user-side tag UI (the previous carrier of this
 * signal, via GET /api/refresh/tags) was removed. The signal now rides GET
 * /api/campaigns/[id]/inspiration itself ({ readOnly: true }) — the SAME fetch
 * that lists sources, so editState resolves atomically with the source list.
 *
 * The read-only signal is `editState !== "editable"`, so BOTH the explicit
 * View-as response ({ readOnly: true }) AND the fail-closed "unknown" state
 * (before the first inspiration fetch resolves) hide the controls. Self
 * (editable) shows them.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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

const ADD_SOURCE_PLACEHOLDER = "Enter username (e.g. @brandname)";

/** One MANUAL source so the per-source trash button (onDelete) is rendered. */
const MANUAL_SOURCE = {
  id: "src_1",
  origin: "MANUAL",
  platform: "INSTAGRAM",
  username: "competitor_ig",
  publicCreatorId: "pc_1",
  lastScrapedAt: "2026-05-01T00:00:00Z",
  scrapeError: null,
  videos: [],
};

/**
 * @param inspirationResponder how GET /api/campaigns/c1/inspiration resolves —
 * this single fetch now drives BOTH the source list and the read-only signal
 * (inspiration-fix / FIX 5). Other routes are stubbed harmlessly.
 */
function installFetch(
  inspirationResponder: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
) {
  fetchMock.mockImplementation((url: string) => {
    if (url.includes("/api/campaigns/c1/inspiration")) {
      return inspirationResponder();
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("InspirationSection — read-only View-as hides source mutations (F5)", () => {
  it("editable (self) session: BOTH the add-source form and the manual trash button render", async () => {
    installFetch(() =>
      Promise.resolve({ ok: true, json: async () => ({ sources: [MANUAL_SOURCE] }) }),
    );
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@competitor_ig")).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText(ADD_SOURCE_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getByTitle("Remove source")).toBeInTheDocument();
  });

  it("read-only View-as ({ readOnly: true }): the add-source form AND the manual trash button are hidden", async () => {
    installFetch(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({ sources: [MANUAL_SOURCE], readOnly: true }),
      }),
    );
    render(<InspirationSection campaignId="c1" />);

    // The source itself still lists (read-only view is not a blank screen).
    await waitFor(() => {
      expect(screen.getByText("@competitor_ig")).toBeInTheDocument();
    });
    // Both mutation controls are gone — no dead-end live-looking UI.
    expect(screen.queryByPlaceholderText(ADD_SOURCE_PLACEHOLDER)).toBeNull();
    expect(screen.queryByTitle("Remove source")).toBeNull();
  });

  it("fail-closed unknown state (inspiration fetch never resolves): controls stay hidden", () => {
    // editState + the source list now come from the SAME fetch (FIX 5), so a
    // pending request means BOTH stay at their initial values — editState
    // never leaves "unknown" and the mutation controls must never appear,
    // not even transiently, before a 200 explicitly confirms "editable".
    installFetch(() => new Promise(() => {} /* never resolves */));
    render(<InspirationSection campaignId="c1" />);

    expect(screen.queryByPlaceholderText(ADD_SOURCE_PLACEHOLDER)).toBeNull();
    expect(screen.queryByTitle("Remove source")).toBeNull();
  });

  it("read-only with no sources (a brand deal the viewer is not in): an honest empty line, never 'Add ... above'", async () => {
    installFetch(() =>
      Promise.resolve({ ok: true, json: async () => ({ sources: [], readOnly: true }) }),
    );
    render(<InspirationSection campaignId="c1" />);
    await waitFor(() => {
      expect(screen.getByText("No tracked creators on this UGC deal yet.")).toBeInTheDocument();
    });
    expect(screen.queryByText(/username above/)).toBeNull();
  });

  it("editable with no sources keeps the add-source prompt", async () => {
    installFetch(() =>
      Promise.resolve({ ok: true, json: async () => ({ sources: [] }) }),
    );
    render(<InspirationSection campaignId="c1" />);
    await waitFor(() => {
      expect(screen.getByText(/username above/)).toBeInTheDocument();
    });
    expect(screen.queryByText("No tracked creators on this UGC deal yet.")).toBeNull();
  });
});


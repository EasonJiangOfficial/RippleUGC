// @vitest-environment jsdom
/**
 * Read-only "View as" session (codex FINAL F5): the InspirationSection's
 * "Add source" form and the per-manual-source trash button both fire mutations
 * (POST/DELETE /api/campaigns/[id]/inspiration[...]) that the middleware 403s
 * while impersonating. They must be HIDDEN under the SAME read-only signal the
 * tag controls already use (useRefreshTags → readOnly), so a leader is never
 * shown a live-looking control that dead-ends at the middleware.
 *
 * The read-only signal is `editState !== "editable"`, so BOTH the explicit
 * View-as response ({ readOnly: true }) AND the fail-closed "unknown" state (a
 * pending / non-OK tags fetch) hide the controls. Self (editable) shows them.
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
 * @param tagsResponder how GET /api/refresh/tags resolves (drives the read-only
 * signal). Non-tags routes are stubbed so the section mounts + lists the source.
 */
function installFetch(tagsResponder: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>) {
  fetchMock.mockImplementation((url: string) => {
    if (url.includes("/api/refresh/tags/assignments")) {
      return Promise.resolve({ ok: true, json: async () => ({ assignments: {} }) });
    }
    if (url.includes("/api/refresh/tags")) {
      return tagsResponder();
    }
    if (url.includes("/api/campaigns/c1/inspiration")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ sources: [MANUAL_SOURCE] }),
      });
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
    installFetch(() => Promise.resolve({ ok: true, json: async () => ({ tags: [] }) }));
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@competitor_ig")).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText(ADD_SOURCE_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getByTitle("Remove source")).toBeInTheDocument();
  });

  it("read-only View-as ({ readOnly: true }): the add-source form AND the manual trash button are hidden", async () => {
    installFetch(() =>
      Promise.resolve({ ok: true, json: async () => ({ tags: [], readOnly: true }) }),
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

  it("fail-closed unknown state (tags fetch never resolves): controls stay hidden", async () => {
    installFetch(() => new Promise(() => {} /* never resolves */));
    render(<InspirationSection campaignId="c1" />);

    // The inspiration list resolves independently of the tags fetch.
    await waitFor(() => {
      expect(screen.getByText("@competitor_ig")).toBeInTheDocument();
    });
    // editState is still "unknown" → readOnly → controls withheld.
    expect(screen.queryByPlaceholderText(ADD_SOURCE_PLACEHOLDER)).toBeNull();
    expect(screen.queryByTitle("Remove source")).toBeNull();
  });
});

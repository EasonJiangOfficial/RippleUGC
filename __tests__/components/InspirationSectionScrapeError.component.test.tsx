// @vitest-environment jsdom
/**
 * Failed inspiration scrapes must NOT show an infinite "Fetching videos…"
 * spinner — they should surface an error state instead (even when
 * lastScrapedAt was never stamped on older rows).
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

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockImplementation((url: string) => {
    if (url.includes("/api/refresh/tags/assignments")) {
      return Promise.resolve({ ok: true, json: async () => ({ assignments: {} }) });
    }
    if (url.includes("/api/refresh/tags")) {
      return Promise.resolve({ ok: true, json: async () => ({ tags: [] }) });
    }
    if (url.includes("/api/campaigns/c1/inspiration")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          sources: [
            {
              id: "src_1",
              origin: "MANUAL",
              platform: "INSTAGRAM",
              username: "itstheinvuvo",
              lastScrapedAt: null,
              scrapeError: "Account is private",
              videos: [],
            },
          ],
        }),
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
});

describe("InspirationSection scrape failures", () => {
  it("shows an error state instead of Fetching videos when scrapeError is set", async () => {
    render(<InspirationSection campaignId="c1" />);

    await waitFor(() => {
      expect(screen.getByText("@itstheinvuvo")).toBeInTheDocument();
    });

    expect(screen.queryByText(/Fetching videos/i)).toBeNull();
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
  });
});

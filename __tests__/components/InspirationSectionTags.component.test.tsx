// @vitest-environment jsdom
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
      return Promise.resolve({
        ok: true,
        json: async () => ({
          assignments: {
            "pc-1": [{ id: "tag-1", name: "Competitors", color: null, sortOrder: 0 }],
          },
        }),
      });
    }
    if (url === "/api/refresh/tags") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          tags: [{ id: "tag-1", name: "Competitors", color: null, sortOrder: 0 }],
        }),
      });
    }
    if (url.includes("/api/campaigns/camp_1/inspiration")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          sources: [
            {
              id: "src-1",
              origin: "MANUAL",
              platform: "INSTAGRAM",
              username: "rival",
              publicCreatorId: "pc-1",
              lastScrapedAt: "2026-06-01T00:00:00.000Z",
              scrapeError: null,
              videos: [{ id: "v1", platformVideoId: "1", caption: null, thumbnailUrl: null, postUrl: "https://x", viewCount: 1, likeCount: 0, commentCount: 0, postedAt: "2026-06-01T00:00:00.000Z", transcript: null }],
            },
          ],
        }),
      });
    }
    return Promise.resolve({ ok: false, json: async () => ({}) });
  });
});

describe("InspirationSection — refresh tags", () => {
  it("shows assigned tag badges on tracked creators", async () => {
    render(<InspirationSection campaignId="camp_1" />);
    await waitFor(() => {
      expect(screen.getByTitle("Competitors")).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/refresh/tags");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/refresh/tags/assignments?campaignId=camp_1",
    );
  });

  it("shows refresh tagged control on each tag", async () => {
    render(<InspirationSection campaignId="camp_1" />);
    await waitFor(() => {
      expect(screen.getByTitle("Refresh tagged — Competitors")).toBeTruthy();
    });
  });
});

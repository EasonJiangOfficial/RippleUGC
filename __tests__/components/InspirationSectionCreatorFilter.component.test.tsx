// @vitest-environment jsdom
/**
 * Video Inspiration creator-scope filter options:
 * All tracked creators / Same campaign / Same niche (+ per-handle).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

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
  InspirationCard: ({ caption }: { caption?: string | null }) => (
    <div data-testid="insp-card">{caption ?? "card"}</div>
  ),
}));

import { InspirationSection } from "@/components/campaigns/InspirationSection";

const fetchMock = vi.fn();

function video(id: string, caption: string) {
  return {
    id,
    platformVideoId: id,
    caption,
    thumbnailUrl: null,
    postUrl: `https://x/${id}`,
    viewCount: 10,
    likeCount: 1,
    commentCount: 0,
    postedAt: "2026-07-01T00:00:00Z",
    transcript: null,
  };
}

const SOURCES = [
  {
    id: "src-manual",
    origin: "MANUAL",
    platform: "INSTAGRAM",
    username: "manual_acct",
    popularNicheId: "niche-a",
    lastScrapedAt: "2026-07-01T00:00:00Z",
    scrapeError: null,
    videos: [video("v-manual", "manual video")],
  },
  {
    id: "src-campaign",
    origin: "CAMPAIGN",
    platform: "TIKTOK",
    username: "peer_acct",
    popularNicheId: "niche-a",
    lastScrapedAt: "2026-07-01T00:00:00Z",
    scrapeError: null,
    videos: [video("v-peer", "campaign video")],
  },
  {
    id: "src-other",
    origin: "CAMPAIGN",
    platform: "INSTAGRAM",
    username: "other_niche",
    popularNicheId: "niche-b",
    lastScrapedAt: "2026-07-01T00:00:00Z",
    scrapeError: null,
    videos: [video("v-other", "other niche video")],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation((url: string) => {
    if (String(url).includes("/api/campaigns/c1/inspiration")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          sources: SOURCES,
          campaignNicheId: "niche-a",
        }),
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderSection() {
  render(<InspirationSection campaignId="c1" />);
  await waitFor(() => {
    expect(screen.getByText("manual video")).toBeInTheDocument();
  });
}

function filterSelect(): HTMLSelectElement {
  // Platform picker + creator filter are both comboboxes — pick the filter
  // (the native <select>; the platform picker is the app's Radix Select).
  const selects = screen
    .getAllByRole("combobox")
    .filter((s): s is HTMLSelectElement => s instanceof HTMLSelectElement);
  const found = selects.find((s) =>
    Array.from(s.options).some((o) => o.value === "all"),
  );
  if (!found) throw new Error("creator filter select not found");
  return found;
}

describe("InspirationSection creator filters", () => {
  it("offers All tracked / Same campaign / Same niche group options", async () => {
    await renderSection();
    const select = filterSelect();
    expect(
      within(select).getByRole("option", { name: "All tracked creators" }),
    ).toBeInTheDocument();
    expect(
      within(select).getByRole("option", { name: "Same UGC deal" }),
    ).toBeInTheDocument();
    expect(
      within(select).getByRole("option", { name: "Same niche" }),
    ).toBeInTheDocument();
  });

  it("Same campaign hides manually added creators' videos", async () => {
    await renderSection();
    fireEvent.change(filterSelect(), { target: { value: "campaign" } });
    await waitFor(() => {
      expect(screen.queryByText("manual video")).not.toBeInTheDocument();
      expect(screen.getByText("campaign video")).toBeInTheDocument();
      expect(screen.getByText("other niche video")).toBeInTheDocument();
    });
  });

  it("Same niche keeps only sources matching campaignNicheId", async () => {
    await renderSection();
    fireEvent.change(filterSelect(), { target: { value: "niche" } });
    await waitFor(() => {
      expect(screen.getByText("manual video")).toBeInTheDocument();
      expect(screen.getByText("campaign video")).toBeInTheDocument();
      expect(screen.queryByText("other niche video")).not.toBeInTheDocument();
    });
  });
});

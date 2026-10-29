// @vitest-environment jsdom
/**
 * CreatorVideosCard — the combined, sortable Videos card on both creator twins
 * (owner 2026-10-23: "the section feauturing videos should be combined and I
 * should be able to sort by whatever and see recent posts, I should be able to
 * click on the post and it'll give me a slideout").
 *
 * Driven through the REAL page fetcher (`creatorVideosFetcher`) with `fetch`
 * stubbed, so every assertion is about the URL the route actually receives.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TopVideo, TopVideosPage } from "@/lib/community/dashboard-types";
import type { PostDetailPayload } from "@/lib/org/post-detail";

vi.mock("@/components/ui/DateField", () => ({
  DateField: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (v: string) => void;
    ariaLabel?: string;
  }) => <input aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />,
}));

import {
  CreatorVideosCard,
  creatorVideosFetcher,
} from "@/components/org/CreatorVideosCard";

const DAY = 86_400_000;

function video(i: number, over: Partial<TopVideo> = {}): TopVideo {
  return {
    postId: `p${i}`,
    platformPostId: `ext${i}`,
    platform: "TIKTOK",
    thumbnailUrl: null,
    permalinkUrl: `https://www.tiktok.com/@ana/video/${i}`,
    caption: `Clip ${i}`,
    views: 1000 * i,
    likes: 10 * i,
    comments: i,
    creatorId: "c1",
    creatorName: "Ana",
    username: "ana",
    // The brand per-creator route still sends it; the card must never show it.
    creatorEmail: "ana@example.com",
    postedAt: new Date(Date.now() - i * DAY).toISOString(),
    shares: i,
    saves: i,
    platforms: ["TIKTOK"],
    ...over,
  };
}

function detail(postId: string): PostDetailPayload {
  const n = Number(postId.slice(1));
  return {
    post: {
      postId,
      platform: "TIKTOK",
      platformPostId: `ext${n}`,
      username: "ana",
      caption: `Clip ${n}`,
      thumbnailUrl: null,
      videoUrl: `https://www.tiktok.com/@ana/video/${n}`,
      mediaType: "VIDEO",
      postedAt: new Date(Date.now() - n * DAY).toISOString(),
      viewsSyncedAt: new Date().toISOString(),
      importedPost: false,
      metrics: { views: 1000 * n, likes: 10 * n, comments: n, shares: n, saves: null, engagementRate: 0.011 },
    },
    combined: null,
    copies: [],
    history: [],
    feedback: [],
    discord: { connected: true, channelMapped: true },
  };
}

let total = 24;
const fetchMock = vi.fn();

function topVideoCalls(): URL[] {
  return fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://x"))
    .filter((u) => u.pathname.endsWith("/top-videos"));
}
const lastQuery = () => topVideoCalls().at(-1)!.searchParams;

beforeEach(() => {
  total = 24;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname.endsWith("/top-videos")) {
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      const videos = Array.from(
        { length: Math.max(0, Math.min(limit, total - offset)) },
        (_, k) => video(offset + k + 1),
      );
      const page: TopVideosPage = {
        videos,
        nextOffset: offset + limit < total ? offset + limit : null,
        total,
        range: "all",
      };
      return { ok: true, status: 200, json: async () => page };
    }
    // The slideout's player probes the org play route (owner, 2026-10-24).
    if (/\/posts\/[^/]+\/play$/.test(url.pathname)) {
      return { ok: true, status: 200, json: async () => ({ state: "unavailable", reason: "no-source-video" }) };
    }
    const m = url.pathname.match(/\/posts\/([^/]+)$/);
    if (m) return { ok: true, status: 200, json: async () => detail(m[1]) };
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCard(
  props: Partial<React.ComponentProps<typeof CreatorVideosCard>> = {},
) {
  const orgKind = props.orgKind ?? "community";
  return render(
    <CreatorVideosCard
      creatorId="c1"
      orgKind={orgKind}
      fetchVideos={creatorVideosFetcher(orgKind, "c1")}
      campaignOptions={[{ id: "deal-1", name: "Glow Serum" }]}
      readOnly={false}
      creatorName="Ana Lopez"
      {...props}
    />,
  );
}

const tile = (n: number) => screen.getByRole("button", { name: new RegExp(`^Clip ${n},`) });

describe("<CreatorVideosCard /> — query params", () => {
  it("loads Newest, All time, 12 per page from the community per-creator route", async () => {
    renderCard();
    await waitFor(() => expect(topVideoCalls()).toHaveLength(1));
    const url = topVideoCalls()[0];
    expect(url.pathname).toBe("/api/community/creators/c1/top-videos");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      range: "all",
      offset: "0",
      limit: "12",
      sort: "recent",
    });
  });

  it("uses the brand route for a brand org", async () => {
    renderCard({ orgKind: "brand" });
    await waitFor(() => expect(topVideoCalls()).toHaveLength(1));
    expect(topVideoCalls()[0].pathname).toBe("/api/brand/creators/c1/top-videos");
  });

  it("each sort key refetches page 1 with that sort", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    for (const [label, key] of [
      ["Views", "views"],
      ["Likes", "likes"],
      ["Comments", "comments"],
      ["Shares", "shares"],
      ["Saves", "saves"],
      ["Newest", "recent"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      await waitFor(() => expect(lastQuery().get("sort")).toBe(key));
      expect(lastQuery().get("offset")).toBe("0");
    }
  });

  it("the phone sort select drives the same sort as the tabs", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    fireEvent.click(screen.getByRole("combobox", { name: "Videos sort" }));
    fireEvent.click(await screen.findByRole("option", { name: "Comments" }));
    await waitFor(() => expect(lastQuery().get("sort")).toBe("comments"));
    expect(screen.getByRole("button", { name: "Comments" })).toHaveAttribute("aria-pressed", "true");
  });

  it("the tile shows the sorted metric", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    expect(tile(2)).toHaveAccessibleName("Clip 2, 2.0K views");
    fireEvent.click(screen.getByRole("button", { name: "Likes" }));
    await waitFor(() => expect(tile(2)).toHaveAccessibleName("Clip 2, 20 likes"));
  });

  it("the range select refetches with that range; custom waits for both dates", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    fireEvent.click(screen.getByRole("combobox", { name: "Videos range" }));
    fireEvent.click(await screen.findByRole("option", { name: "Week" }));
    await waitFor(() => expect(lastQuery().get("range")).toBe("week"));

    const before = topVideoCalls().length;
    fireEvent.click(screen.getByRole("combobox", { name: "Videos range" }));
    fireEvent.click(await screen.findByRole("option", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("Videos range start"), {
      target: { value: "2026-10-01" },
    });
    expect(topVideoCalls()).toHaveLength(before);
    fireEvent.change(screen.getByLabelText("Videos range end"), {
      target: { value: "2026-10-20" },
    });
    await waitFor(() => expect(lastQuery().get("range")).toBe("custom"));
    expect(lastQuery().get("start")).toBe("2026-10-01");
    expect(lastQuery().get("end")).toBe("2026-10-20");
  });

  it("the UGC deal filter refetches with campaignId", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    // The shared filter is the app's Radix Select: open it, pick the option.
    fireEvent.click(screen.getByRole("combobox", { name: "Videos UGC deal filter" }));
    fireEvent.click(await screen.findByRole("option", { name: "Glow Serum" }));
    await waitFor(() => expect(lastQuery().get("campaignId")).toBe("deal-1"));
  });

  // Owner 2026-10-28: "Allow me to sort videos by the UGC deal." The filter
  // existed but sat last in the header, capped at 11rem.
  it("the UGC deal filter is the header's first control, even with one deal", async () => {
    renderCard({ campaignOptions: [{ id: "deal-1", name: "Glow Serum" }] });
    await screen.findByText("1–12 of 24");
    const header = screen.getByRole("heading", { name: "Videos" }).closest("div")!.parentElement!;
    const controls = header.querySelectorAll("select, button, input");
    expect(controls[0]).toBe(screen.getByRole("combobox", { name: "Videos UGC deal filter" }));
  });

  it("the chosen deal reads in full on the closed select (no 11rem cap)", async () => {
    const name = "Glow Serum Summer Launch Partnership";
    renderCard({ campaignOptions: [{ id: "deal-1", name }] });
    await screen.findByText("1–12 of 24");
    const select = screen.getByRole("combobox", { name: "Videos UGC deal filter" });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("option", { name }));
    await waitFor(() => expect(lastQuery().get("campaignId")).toBe("deal-1"));
    // The closed trigger shows the chosen deal's full name.
    expect(select).toHaveTextContent(name);
    expect(select.className).not.toContain("max-w-[11rem]");
    expect(select.className).toContain("max-w-full");
  });

  it("no deals: no deal filter", async () => {
    renderCard({ campaignOptions: [] });
    await screen.findByText("1–12 of 24");
    expect(screen.queryByRole("combobox", { name: "Videos UGC deal filter" })).not.toBeInTheDocument();
  });
});

describe("<CreatorVideosCard /> — one tile per video (owner 2026-10-28)", () => {
  function serve(videos: TopVideo[]) {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: string) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname.endsWith("/top-videos")) {
        const page: TopVideosPage = { videos, nextOffset: null, total: videos.length, range: "all" };
        return { ok: true, status: 200, json: async () => page };
      }
      return base(input);
    });
  }

  it("a tile shows the video's totals; '—' only when the total is null", async () => {
    serve([
      // A YouTube representative whose Instagram copy reports shares: a number, not "—".
      video(1, { platform: "YOUTUBE", platforms: ["INSTAGRAM", "YOUTUBE"], views: 5400, shares: 3, saves: 0 }),
      // YouTube only: no platform reports shares or saves.
      video(2, { platform: "YOUTUBE", platforms: ["YOUTUBE"], shares: null, saves: null }),
    ]);
    renderCard();
    await screen.findByRole("button", { name: /^Clip 1,/ });
    expect(tile(1)).toHaveAccessibleName("Clip 1, 5.4K views");
    fireEvent.click(screen.getByRole("button", { name: "Shares" }));
    await waitFor(() => expect(tile(1)).toHaveAccessibleName("Clip 1, 3 shares"));
    expect(tile(2)).toHaveAccessibleName("Clip 2, — shares");
    fireEvent.click(screen.getByRole("button", { name: "Saves" }));
    await waitFor(() => expect(tile(1)).toHaveAccessibleName("Clip 1, 0 saves"));
    expect(tile(2)).toHaveAccessibleName("Clip 2, — saves");
  });

  it("one pill carries every platform of the video and opens the representative's post", async () => {
    serve([video(1, { platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] })]);
    renderCard();
    await screen.findByRole("button", { name: /^Clip 1,/ });
    const pill = screen.getByRole("link", { name: "Open on TikTok" });
    expect(pill).toHaveAttribute("href", "https://www.tiktok.com/@ana/video/1");
    expect(within(pill).getAllByRole("img").map((i) => i.getAttribute("aria-label"))).toEqual([
      "Instagram",
      "TikTok",
      "YouTube",
    ]);
    expect(screen.getAllByRole("link", { name: /^Open on/ })).toHaveLength(1);
  });
});

describe("<CreatorVideosCard /> — paging", () => {
  it("12 tiles per page; Next/Prev walk the server cursor; a filter returns to page 1", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    expect(screen.getAllByRole("button", { name: /^Clip \d+,/ })).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("13–24 of 24");
    expect(lastQuery().get("offset")).toBe("12");
    expect(tile(13)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    await screen.findByText("1–12 of 24");
    expect(lastQuery().get("offset")).toBe("0");
  });

  it("hides the pager when everything fits on one page", async () => {
    total = 2;
    renderCard();
    await waitFor(() => expect(tile(2)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Videos page")).not.toBeInTheDocument();
  });

  it("shows an empty state with no videos", async () => {
    total = 0;
    renderCard();
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();
  });

  it("an error offers Retry, which refetches", async () => {
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "Boom" }),
    }));
    renderCard();
    expect(await screen.findByText("Boom")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("1–12 of 24");
  });
});

describe("<CreatorVideosCard /> — tiles and the slideout", () => {
  it("the platform pill is a separate anchor to the live post, not nested in the tile button", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    const item = tile(1).closest("li")!;
    const link = within(item).getByRole("link", { name: "Open on TikTok" });
    expect(link).toHaveAttribute("href", "https://www.tiktok.com/@ana/video/1");
    expect(tile(1).contains(link)).toBe(false);
  });

  // The heal rung (the old page tests' "heal-rung mutation check"): a tile
  // with no stored thumbnail starts at the self-healing endpoint for its
  // representative PlatformPost row, so an expired CDN URL never sticks.
  it("each tile's thumbnail heals through /api/thumbnail for its post row", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    const img = tile(1).querySelector("img");
    expect(img?.getAttribute("src")).toBe("/api/thumbnail?id=p1&type=PLATFORM_POST");
  });

  it("a tile click opens the Sheet for that post", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    fireEvent.click(tile(3));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Clip 3" })).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u) === "/api/org/members/c1/posts/p3?orgKind=community"),
    ).toBe(true);
  });

  it("→/← and Prev/Next step through the current page", async () => {
    renderCard();
    await screen.findByText("1–12 of 24");
    fireEvent.click(tile(1));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/^· 1 of 12$/);
    expect(within(dialog).getByRole("button", { name: "Previous video" })).toBeDisabled();

    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(await within(dialog).findByRole("heading", { name: "Clip 2" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Next video" }));
    expect(await within(dialog).findByRole("heading", { name: "Clip 3" })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(await within(dialog).findByRole("heading", { name: "Clip 2" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Previous video" }));
    expect(await within(dialog).findByRole("heading", { name: "Clip 1" })).toBeInTheDocument();
  });

  it("Escape closes the Sheet and returns focus to the tile", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderCard();
    await screen.findByText("1–12 of 24");
    const opener = tile(4);
    await user.click(opener);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("renders no creator email anywhere, closed or open", async () => {
    renderCard({ orgKind: "brand" });
    await screen.findByText("1–12 of 24");
    expect(document.body.textContent).not.toContain("ana@example.com");
    fireEvent.click(tile(1));
    await within(await screen.findByRole("dialog")).findByText(/^· 1 of 12$/);
    expect(document.body.textContent).not.toContain("ana@example.com");
  });

  it("readOnly reaches the slideout: no feedback composer", async () => {
    renderCard({ readOnly: true });
    await screen.findByText("1–12 of 24");
    fireEvent.click(tile(1));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("No feedback yet.");
    expect(within(dialog).queryByRole("textbox", { name: "Feedback" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
  });
});

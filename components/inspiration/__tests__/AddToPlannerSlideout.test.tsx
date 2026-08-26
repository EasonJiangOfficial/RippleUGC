// @vitest-environment jsdom
/**
 * AddToPlannerSlideout — copy-sweep pin.
 *
 * Owner directive (verbatim): "Changes to Add to Auto Poster instead of Post
 * Planner" — the slideout title AND the primary CTA button (the "+ Add to
 * post planner" button from the screenshot) must read "Add to Auto Poster".
 * Pins BOTH the new copy and the absence of any leftover "post planner"
 * user-facing text in this component.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  AddToPlannerSlideout,
  type AddToPlannerSlideoutProps,
} from "@/components/inspiration/AddToPlannerSlideout";
import type { TrendingItem } from "@/components/inspiration/trending-item";
import { ToastProvider } from "@/lib/toast-context";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const ITEM: TrendingItem = {
  id: "trend-1",
  platform: "TIKTOK",
  creatorHandle: "creatorx",
  caption: "Great hook",
  hook: "Wait for it",
  format: null,
  thumbnailUrl: "https://cdn.example.com/thumb.jpg",
  postUrl: "https://www.tiktok.com/@creatorx/video/123",
  viewCount: 5000,
  postedAt: "2026-07-01T00:00:00.000Z",
  velocity: 1.2,
  trendScore: 90,
  direction: "rising",
  // PUBLIC_CREATOR maps (via trendingThumbType) to referenceType
  // "PUBLIC_CREATOR_VIDEO". Transcription is on-demand for both reference
  // types now; this fixture just picks one deterministically.
  source: "PUBLIC_CREATOR",
};

let fetchMock: ReturnType<typeof vi.fn>;

/** InlineVideoPlayer's probe route (see InlineVideoPlayer.tsx's module doc) —
 *  resolved to "playable" by default so the player reaches its working
 *  <video> state exactly like the old synchronous-mount player did; tests
 *  exercising a degraded state override this response. */
function probeBranch(url: string): Response | undefined {
  if (url.includes("/api/inspiration/video/") && url.includes("probe=1")) {
    return { ok: true, status: 200, json: async () => ({ state: "playable", reason: "mirror" }) } as Response;
  }
  return undefined;
}

/**
 * VideoInsightsPanel's own endpoint (see VideoInsightsPanel.tsx +
 * lib/inspiration/video-insights.ts) — this slide-out now renders that panel
 * beside its planner controls (the owner's metrics ask, this time applied to
 * the slide-out they were actually screenshotting). Defaults to a sparse
 * payload — just a views count, distinct from the fixture's own
 * `item.viewCount` (5000) so tests can tell "the insights panel's OWN fetched
 * number" apart from "the feed row's number leaking through some other
 * path" — so it doesn't interfere with the copy-sweep / no-external-link
 * assertions elsewhere in this file. Tests exercising the panel's content
 * override this response.
 */
const DEFAULT_INSIGHTS = {
  viewCount: 777,
  likeCount: null,
  commentCount: null,
  viewsPerHour: null,
  engagementRate: null,
  rank: null,
  caption: null,
  hashtags: [],
  postedAt: null,
  creatorHandle: null,
  followerCount: null,
  transcript: null,
};
function insightsBranch(url: string): Response | undefined {
  if (url.includes("/insights")) {
    return { ok: true, status: 200, json: async () => DEFAULT_INSIGHTS } as Response;
  }
  return undefined;
}

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const probed = probeBranch(url);
    if (probed) return probed;
    const insighted = insightsBranch(url);
    if (insighted) return insighted;
    if (url.includes("/api/campaigns")) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
      } as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSlideout(props: Partial<AddToPlannerSlideoutProps> = {}) {
  return render(
    withToast(
      <AddToPlannerSlideout item={ITEM} onClose={() => {}} {...props} />,
    ),
  );
}

describe("AddToPlannerSlideout — 'Auto Poster' copy sweep", () => {
  it("titles the panel 'Add to Auto Poster'", async () => {
    renderSlideout();
    expect(
      await screen.findByRole("heading", { name: "Add to Auto Poster" }),
    ).toBeInTheDocument();
  });

  it("labels the primary CTA button 'Add to Auto Poster'", async () => {
    renderSlideout();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    expect(
      await screen.findByRole("button", { name: "Add to Auto Poster" }),
    ).toBeInTheDocument();
  });

  it("never renders the old 'post planner' copy anywhere in the panel", async () => {
    const { container } = renderSlideout();
    await screen.findByRole("heading", { name: "Add to Auto Poster" });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    expect(container.textContent).not.toMatch(/post planner/i);
  });
});

describe("AddToPlannerSlideout — submit button width matches the UGC-deal select", () => {
  it("stretches the primary CTA full width and does not pin items-start on its wrapper", async () => {
    renderSlideout();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    const button = await screen.findByRole("button", {
      name: "Add to Auto Poster",
    });
    expect(button.className).toMatch(/\bw-full\b/);
    expect(button.className).toMatch(/\bjustify-center\b/);
    const wrapper = button.parentElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper!.className).not.toMatch(/\bitems-start\b/);
    expect(wrapper!.className).toMatch(/\bflex-col\b/);
    const select = document.getElementById("planner-campaign-select");
    expect(select).not.toBeNull();
    expect(select!.className).toMatch(/\bw-full\b/);
  });
});

describe("AddToPlannerSlideout — metrics via VideoInsightsPanel, still no external link", () => {
  /**
   * This used to pin the OPPOSITE — "no metrics" — which was literally the
   * bug the owner kept reporting a third time: this exact slide-out (opened
   * from Trending Now / InspirationCard) had no metrics at all, while the
   * OTHER inspiration slide-out (VideoPreviewSlideout) already had them. Now
   * that VideoInsightsPanel is wired in here too, metrics SHOULD render — via
   * the panel's own fetch, not by leaking the feed row's own `item.viewCount`
   * directly.
   */
  it("renders metrics through VideoInsightsPanel, sourced from ITS OWN fetch rather than the feed row's viewCount", async () => {
    // SlideoutPanel portals its content to document.body (see its module
    // doc), so assertions here read the DOCUMENT, not the local `container` —
    // `container.textContent` would just be empty and pass vacuously.
    renderSlideout();
    await screen.findByRole("heading", { name: "Add to Auto Poster" });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    // The insights panel fetched scoped by id + the mapped source
    // (PUBLIC_CREATOR → PUBLIC_CREATOR_VIDEO).
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/inspiration/video/trend-1/insights?source=PUBLIC_CREATOR_VIDEO",
    );
    await screen.findByTestId("insights-section-performance");
    const text = document.body.textContent ?? "";
    // The insights panel's OWN fetched number (DEFAULT_INSIGHTS.viewCount).
    expect(text).toMatch(/777/);
    // The feed row's OWN viewCount (5000, from the ITEM fixture passed to
    // this slide-out) must never leak directly — only the insights panel's
    // authoritative, freshly-fetched number is ever rendered.
    expect(text).not.toMatch(/5000/);
  });

  it("VideoInsightsPanel never renders a transcript section of its own — the script lives in VideoTranscriptSection below both columns, with its own 'Get script' control", async () => {
    renderSlideout();
    await screen.findByTestId("insights-section-performance");
    expect(
      screen.queryByTestId("insights-section-transcript"),
    ).not.toBeInTheDocument();
    // DEFAULT_INSIGHTS has no stored transcript, so the slide-out's OWN
    // "Get script" control renders (VideoTranscriptSection's `actions` slot).
    expect(
      await screen.findByRole("button", { name: /get script/i }),
    ).toBeInTheDocument();
  });

  it("never renders a 'View on TikTok/Instagram' link or any anchor out to the source platform", async () => {
    const { container } = renderSlideout();
    await screen.findByRole("heading", { name: "Add to Auto Poster" });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).not.toMatch(/view on/i);
    expect(container.textContent).not.toMatch(/watch on/i);
  });

  it("points the inline player at the resolve+redirect route, scoped by id and source", async () => {
    renderSlideout();
    const video = await screen.findByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute(
      "src",
      expect.stringContaining(
        `/api/inspiration/video/${ITEM.id}/play?source=PUBLIC_CREATOR_VIDEO`,
      ),
    );
    // The poster routes through the self-healing thumbnail proxy, not the
    // raw stored thumbnailUrl (same as the rest of the inspiration surface).
    expect(video).toHaveAttribute(
      "poster",
      "/api/thumbnail?id=trend-1&type=PUBLIC_CREATOR_VIDEO",
    );
    expect(video).toHaveAttribute("controls");
    // React sets `muted` as a DOM property (not a reflected attribute) on
    // <video> — assert the property directly rather than hasAttribute.
    expect((video as HTMLVideoElement).muted).toBe(true);
  });
});

/**
 * The fixture's ITEM is TIKTOK. TikTok inspiration videos are now lazily
 * mirrored to our own storage on first play (see InlineVideoPlayer.tsx's
 * module doc), so a TikTok mirror failure is RETRYABLE, not permanent — a
 * fresh Retry might succeed even after a prior failure. What must ALSO be
 * offered is the "Open on TikTok" escape hatch, which only renders if
 * AddToPlannerSlideout passes `item.postUrl` through to InlineVideoPlayer's
 * `postUrl` prop.
 */
describe("AddToPlannerSlideout — degraded (playback-failed) state passes postUrl through", () => {
  it("shows the honest 'couldn't be downloaded' message, DOES offer Retry, and offers a working 'Open on TikTok' link when the TikTok mirror fails", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/inspiration/video/") && url.includes("probe=1")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ state: "unavailable", reason: "tiktok-mirror-failed" }),
        } as Response;
      }
      const insighted = insightsBranch(url);
      if (insighted) return insighted;
      if (url.includes("/api/campaigns")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    renderSlideout();
    const fallback = await screen.findByTestId(
      "inline-video-player-unavailable",
    );
    expect(fallback).toHaveTextContent(
      "This TikTok couldn't be downloaded right now. It may be temporary, so try again in a bit.",
    );

    // Retryable — TikTok mirroring failures are no longer permanently
    // unsupported.
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();

    const link = await screen.findByRole("link", { name: /open on tiktok/i });
    expect(link).toHaveAttribute("href", ITEM.postUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("still renders Retry (plus the fallback link) for an INSTAGRAM item — that platform's failures are transient and Retry genuinely re-scrapes", async () => {
    const igItem: TrendingItem = {
      ...ITEM,
      platform: "INSTAGRAM",
      postUrl: "https://www.instagram.com/p/abc/",
    };
    renderSlideout({ item: igItem });
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: /open on instagram/i });
    expect(link).toHaveAttribute("href", igItem.postUrl);
  });

  it("withholds Retry for a genuinely-unsupported platform (YouTube), offering only the fallback link", async () => {
    const youtubeItem: TrendingItem = {
      ...ITEM,
      platform: "YOUTUBE",
      postUrl: "https://www.youtube.com/watch?v=1",
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/inspiration/video/") && url.includes("probe=1")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ state: "unsupported", reason: "no-playable-media-for-YOUTUBE" }),
        } as Response;
      }
      const insighted = insightsBranch(url);
      if (insighted) return insighted;
      if (url.includes("/api/campaigns")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    renderSlideout({ item: youtubeItem });
    await screen.findByTestId("inline-video-player-unavailable");

    expect(
      screen.queryByRole("button", { name: /retry/i }),
    ).not.toBeInTheDocument();
    const link = await screen.findByRole("link", { name: /open on youtube/i });
    expect(link).toHaveAttribute("href", youtubeItem.postUrl);
  });
});

describe("AddToPlannerSlideout — transcript line breaks", () => {
  it("renders a multi-sentence transcript one sentence per line (display-only reflow)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const probed = probeBranch(url);
      if (probed) return probed;
      const insighted = insightsBranch(url);
      if (insighted) return insighted;
      if (url.includes("/api/campaigns")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
        } as Response;
      }
      if (url.includes("/api/transcribe")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ transcript: "Hello world. This is a test." }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    renderSlideout();
    const btn = await screen.findByRole("button", { name: /get script/i });
    fireEvent.click(btn);

    // Removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here.
    const el = await screen.findByTestId("video-transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
  });

  it("a 429 asr_budget_exhausted denial shows the honest capacity message and disables Get script (no guaranteed-no-op retry)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const probed = probeBranch(url);
      if (probed) return probed;
      const insighted = insightsBranch(url);
      if (insighted) return insighted;
      if (url.includes("/api/campaigns")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
        } as Response;
      }
      if (url.includes("/api/transcribe")) {
        return {
          ok: false,
          status: 429,
          json: async () => ({
            error: "Transcription is temporarily at capacity. Please try again later.",
            code: "asr_budget_exhausted",
          }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    // A distinct item id — the module-level transcriptCache is shared across
    // tests in this file, and an earlier test already cached a transcript for
    // ITEM's id, which would otherwise render "Show transcript" instead.
    renderSlideout({ item: { ...ITEM, id: "budget-exhausted-1" } });
    const btn = await screen.findByRole("button", { name: /get script/i });
    fireEvent.click(btn);

    expect(
      await screen.findByText(
        /transcription is temporarily at capacity\. please try again later\./i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /get script/i }),
    ).toBeDisabled();
  });
});

/**
 * TREND_VIDEO transcripts — this panel is the surface the owner screenshotted
 * with a greyed-out "Get transcript" and the copy "Transcripts are only
 * available for creator videos." A trending tile whose `source` is
 * "TREND_VIDEO" maps (via trendingThumbType) to referenceType "TREND_VIDEO",
 * which used to be the disabled case. It must now behave identically to a
 * PUBLIC_CREATOR_VIDEO tile.
 */
describe("AddToPlannerSlideout — TREND_VIDEO transcripts", () => {
  const TREND_ITEM: TrendingItem = { ...ITEM, id: "tv-9", source: "TREND_VIDEO" };

  it("fetches the insights panel scoped by source=TREND_VIDEO for a Trending Now (not padded-creator) item", async () => {
    renderSlideout({ item: TREND_ITEM });
    await screen.findByTestId("insights-section-performance");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/inspiration/video/tv-9/insights?source=TREND_VIDEO",
    );
  });

  it("renders an ENABLED 'Get script' button with no unsupported warning", async () => {
    renderSlideout({ item: TREND_ITEM });

    const btn = await screen.findByRole("button", { name: /get script/i });
    expect(btn).toBeEnabled();
    // The gate rendered a helper span wired to the button via aria-describedby.
    expect(btn).not.toHaveAttribute("aria-describedby");
    expect(
      screen.queryByText(/only available for creator videos/i),
    ).not.toBeInTheDocument();
  });

  it("POSTs referenceType TREND_VIDEO and renders the returned transcript", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const probed = probeBranch(url);
      if (probed) return probed;
      const insighted = insightsBranch(url);
      if (insighted) return insighted;
      if (url.includes("/api/campaigns")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: "camp-1", name: "Summer Skincare" }],
        } as Response;
      }
      if (url.includes("/api/transcribe")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ transcript: "Trend transcript." }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    renderSlideout({ item: TREND_ITEM });
    fireEvent.click(await screen.findByRole("button", { name: /get script/i }));

    expect(await screen.findByTestId("video-transcript-text")).toHaveTextContent(
      "Trend transcript.",
    );

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/transcribe"),
    );
    expect(call).toBeDefined();
    expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
      videoId: "tv-9",
      referenceType: "TREND_VIDEO",
    });
  });
});

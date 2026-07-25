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
import type { TrendingItem } from "@/components/inspiration/TrendingNowSection";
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
  velocity: 1.2,
  trendScore: 90,
  direction: "rising",
  // PUBLIC_CREATOR maps (via trendingThumbType) to referenceType
  // "PUBLIC_CREATOR_VIDEO". Transcription is on-demand for both reference
  // types now; this fixture just picks one deterministically.
  source: "PUBLIC_CREATOR",
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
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

describe("AddToPlannerSlideout — playable on RippleUGC (no metrics, no external link)", () => {
  it("never renders view/save/comment/like metrics for a popular/trending video", async () => {
    const { container } = renderSlideout();
    await screen.findByRole("heading", { name: "Add to Auto Poster" });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/campaigns"),
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\bviews\b/i);
    expect(text).not.toMatch(/\bsaves\b/i);
    expect(text).not.toMatch(/\bcomments\b/i);
    expect(text).not.toMatch(/\blikes\b/i);
    // The raw viewCount number from the fixture (5000) must not leak either.
    expect(text).not.toMatch(/5000/);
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
 * The fixture's ITEM is TIKTOK, whose playback failures are PERMANENT
 * (lib/inspiration/media-proxy.ts:139 refuses non-INSTAGRAM before any
 * scrape is attempted) — Retry there is a guaranteed no-op and must not be
 * offered. What must be offered instead is the "Open on TikTok" escape
 * hatch, which only renders if AddToPlannerSlideout passes `item.postUrl`
 * through to InlineVideoPlayer's `postUrl` prop.
 */
describe("AddToPlannerSlideout — degraded (playback-failed) state passes postUrl through", () => {
  it("renders NO Retry button but a working 'Open on TikTok' link when inline playback errors", async () => {
    renderSlideout();
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);

    const fallback = await screen.findByTestId(
      "inline-video-player-unavailable",
    );
    expect(fallback).toBeInTheDocument();

    expect(
      screen.queryByRole("button", { name: /retry/i }),
    ).not.toBeInTheDocument();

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
});

describe("AddToPlannerSlideout — transcript line breaks", () => {
  it("renders a multi-sentence transcript one sentence per line (display-only reflow)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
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
    const btn = await screen.findByRole("button", { name: /get transcript/i });
    fireEvent.click(btn);

    // Removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here.
    const el = await screen.findByTestId("transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
  });

  it("a 429 asr_budget_exhausted denial shows the honest capacity message and disables Get transcript (no guaranteed-no-op retry)", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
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
    const btn = await screen.findByRole("button", { name: /get transcript/i });
    fireEvent.click(btn);

    expect(
      await screen.findByText(
        /transcription is temporarily at capacity\. please try again later\./i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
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

  it("renders an ENABLED 'Get transcript' button with no unsupported warning", async () => {
    renderSlideout({ item: TREND_ITEM });

    const btn = await screen.findByRole("button", { name: /get transcript/i });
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
    fireEvent.click(await screen.findByRole("button", { name: /get transcript/i }));

    expect(await screen.findByTestId("transcript-text")).toHaveTextContent(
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

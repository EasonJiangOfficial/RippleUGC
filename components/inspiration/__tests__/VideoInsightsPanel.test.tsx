// @vitest-environment jsdom
/**
 * VideoInsightsPanel — the content beside the video in VideoPreviewSlideout.
 * Pins the owner's ask (performance numbers, why-it's-trending, post details,
 * transcript) AND the hard requirement that drives it: every section is
 * ABSENT (not rendered empty/zeroed) when its backing data isn't there. See
 * lib/inspiration/video-insights.ts for the field-availability rules this
 * component just renders.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  VideoInsightsPanel,
  type VideoInsightsItem,
} from "@/components/inspiration/VideoInsightsPanel";
import type { VideoInsights } from "@/lib/inspiration/video-insights";

// The minimal shape both VideoPreviewSlideout and AddToPlannerSlideout
// structurally satisfy — see VideoInsightsPanel.tsx's module doc for why this
// isn't VideoPreviewItem.
const ITEM: VideoInsightsItem = {
  id: "v1",
  platform: "INSTAGRAM",
  source: "PUBLIC_CREATOR_VIDEO",
};

const FULL_DATA: VideoInsights = {
  viewCount: 250_000,
  likeCount: 12_000,
  commentCount: 430,
  viewsPerHour: 8200,
  engagementRate: 0.0497,
  rank: { position: 3, of: 84 },
  caption: "the caption line one\nline two #fyp #newformat",
  hashtags: ["#fyp", "#newformat"],
  postedAt: "2026-07-20T12:00:00.000Z",
  creatorHandle: "bigcreator",
  followerCount: 500_000,
  postUrl: "https://www.instagram.com/reel/AbCdEf123/",
  transcript: "This is the hook. This is the rest of the script.",
};

const EMPTY_DATA: VideoInsights = {
  viewCount: 900,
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
  postUrl: null,
  transcript: null,
};

let fetchMock: ReturnType<typeof vi.fn>;
function mockFetchOnce(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  );
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VideoInsightsPanel — fetch wiring", () => {
  it("fetches the insights endpoint scoped by id and source when it mounts", async () => {
    mockFetchOnce(200, EMPTY_DATA);
    render(<VideoInsightsPanel item={ITEM} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/inspiration/video/v1/insights?source=PUBLIC_CREATOR_VIDEO",
    );
  });

  it("shows a loading state before the fetch resolves", () => {
    fetchMock.mockReturnValue(new Promise(() => {})); // never resolves
    render(<VideoInsightsPanel item={ITEM} />);
    expect(screen.getByTestId("insights-panel-loading")).toBeInTheDocument();
  });

  it("shows a retryable error state on fetch failure, and retrying re-fetches", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-panel-error");

    mockFetchOnce(200, EMPTY_DATA);
    screen.getByRole("button", { name: /try again/i }).click();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await screen.findByTestId("insights-section-performance");
  });

  it("shows a retryable error state on a non-ok response", async () => {
    mockFetchOnce(500, { error: "boom" });
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-panel-error");
  });
});

describe("VideoInsightsPanel — full data", () => {
  beforeEach(() => mockFetchOnce(200, FULL_DATA));

  it("renders the performance section with views, likes, comments, and views/hr", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-performance");
    expect(screen.getByText("250.0K")).toBeInTheDocument(); // views
    expect(screen.getByText("12.0K")).toBeInTheDocument(); // likes
    expect(screen.getByText("430")).toBeInTheDocument(); // comments
    // Same formatCompact(v) + "/hr" convention as TrendingNowSection's flame figure.
    expect(screen.getByText("8.2K/hr")).toBeInTheDocument();
  });

  it("renders why-it's-trending with engagement rate and rank", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    const section = await screen.findByTestId("insights-section-why-trending");
    expect(section.textContent).toMatch(/4\.97%/);
    expect(section.textContent).toMatch(/#3/);
    expect(section.textContent).toMatch(/84/);
  });

  it("renders post details: caption, hashtags, posted date, creator handle, follower count, platform", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    const section = await screen.findByTestId("insights-section-post-details");
    expect(section.textContent).toMatch(/@bigcreator/);
    expect(section.textContent).toMatch(/500\.0K/); // followers
    expect(section.textContent).toMatch(/Instagram/);
    expect(screen.getByText(/the caption line one/)).toBeInTheDocument();
    expect(screen.getByText("#fyp")).toBeInTheDocument();
    expect(screen.getByText("#newformat")).toBeInTheDocument();
    // postedAt renders as a formatted date, not the raw ISO string.
    expect(section.textContent).not.toMatch(/2026-07-20T12:00:00/);
  });

  it("hands the stored transcript UP via onTranscript instead of rendering it locally", async () => {
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    await screen.findByTestId("insights-section-performance");
    await waitFor(() =>
      expect(onTranscript).toHaveBeenCalledWith(
        "This is the hook. This is the rest of the script.",
      ),
    );
    // The panel itself renders no transcript UI anymore — it moved to
    // VideoTranscriptSection, rendered full-width by the slide-out.
    expect(
      screen.queryByTestId("insights-section-transcript"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-transcript-scroll"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-transcript-text"),
    ).not.toBeInTheDocument();
  });

  it("never renders an acceleration stat anywhere — it is not computable for either source this panel serves", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-why-trending");
    expect(document.body.textContent ?? "").not.toMatch(/acceleratio/i);
  });
});

describe("VideoInsightsPanel — sparse data (sections absent, not empty)", () => {
  beforeEach(() => mockFetchOnce(200, EMPTY_DATA));

  it("still renders performance (views always known) but omits likes/comments/velocity tiles", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    const section = await screen.findByTestId("insights-section-performance");
    expect(screen.getByText("900")).toBeInTheDocument();
    expect(section.textContent).not.toMatch(/likes/i);
    expect(section.textContent).not.toMatch(/comments/i);
    expect(section.textContent).not.toMatch(/velocity/i);
  });

  it("omits the why-it's-trending section ENTIRELY (no empty header) when neither engagement rate nor rank is available", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-performance");
    expect(
      screen.queryByTestId("insights-section-why-trending"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/why it's trending/i)).not.toBeInTheDocument();
  });

  it("omits the post-details section ENTIRELY when caption/hashtags/postedAt/handle/followers are all missing (platform-only isn't 'post details')", async () => {
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-performance");
    expect(
      screen.queryByTestId("insights-section-post-details"),
    ).not.toBeInTheDocument();
  });

  it("omits the transcript section ENTIRELY (no empty box) when transcript is null, and calls onTranscript(null)", async () => {
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    await screen.findByTestId("insights-section-performance");
    expect(
      screen.queryByTestId("insights-section-transcript"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-transcript-scroll"),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(onTranscript).toHaveBeenLastCalledWith(null));
  });
});

describe("VideoInsightsPanel — partial post details (platform always known, only some sub-fields present)", () => {
  it("renders post details when only creatorHandle is present, still omitting followerCount/caption/hashtags/date", async () => {
    mockFetchOnce(200, { ...EMPTY_DATA, creatorHandle: "someone" });
    render(<VideoInsightsPanel item={ITEM} />);
    const section = await screen.findByTestId("insights-section-post-details");
    expect(section.textContent).toMatch(/@someone/);
    expect(section.textContent).not.toMatch(/followers/i);
  });
});

describe("VideoInsightsPanel — refetch on item change", () => {
  it("re-fetches when switching to a different video (keyed remount happens one level up, but the effect also re-runs on prop change)", async () => {
    mockFetchOnce(200, FULL_DATA);
    const { rerender } = render(<VideoInsightsPanel item={ITEM} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    mockFetchOnce(200, EMPTY_DATA);
    const OTHER: VideoInsightsItem = {
      ...ITEM,
      id: "v2",
      source: "TRENDING_FORMAT_EXAMPLE",
    };
    rerender(<VideoInsightsPanel item={OTHER} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/inspiration/video/v2/insights?source=TRENDING_FORMAT_EXAMPLE",
    );
  });
});

describe("VideoInsightsPanel — TREND_VIDEO item (AddToPlannerSlideout's source)", () => {
  const TREND_ITEM: VideoInsightsItem = {
    id: "t1",
    platform: "TIKTOK",
    source: "TREND_VIDEO",
  };

  it("fetches scoped by id and source=TREND_VIDEO and renders performance/why-trending/post-details", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={TREND_ITEM} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/inspiration/video/t1/insights?source=TREND_VIDEO",
    );
    await screen.findByTestId("insights-section-performance");
    await screen.findByTestId("insights-section-why-trending");
    await screen.findByTestId("insights-section-post-details");
  });
});

describe("VideoInsightsPanel — onTranscript hand-off (no local transcript rendering)", () => {
  it("calls onTranscript with the stored transcript once the fetch resolves", async () => {
    mockFetchOnce(200, FULL_DATA);
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    await waitFor(() =>
      expect(onTranscript).toHaveBeenCalledWith(
        "This is the hook. This is the rest of the script.",
      ),
    );
  });

  it("calls onTranscript with null when the payload has no transcript", async () => {
    mockFetchOnce(200, EMPTY_DATA);
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    await screen.findByTestId("insights-section-performance");
    await waitFor(() => expect(onTranscript).toHaveBeenLastCalledWith(null));
  });

  it("calls onTranscript with null when the fetch fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    await screen.findByTestId("insights-panel-error");
    await waitFor(() => expect(onTranscript).toHaveBeenLastCalledWith(null));
  });

  it("clears to null at the start of every fetch, before the payload arrives", () => {
    fetchMock.mockReturnValue(new Promise(() => {})); // never resolves
    const onTranscript = vi.fn();
    render(<VideoInsightsPanel item={ITEM} onTranscript={onTranscript} />);
    expect(onTranscript).toHaveBeenCalledWith(null);
  });

  it("never renders a transcript section of its own, even when the payload has one and onTranscript is omitted (VideoPreviewSlideout's original usage is unaffected)", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-performance");
    expect(
      screen.queryByTestId("insights-section-transcript"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-transcript-scroll"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-transcript-text"),
    ).not.toBeInTheDocument();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("VideoInsightsPanel — showPerformance (the editor's opt-out)", () => {
  /**
   * Owner, verbatim: *"why si the reference video performance here, it doesnt
   * matter for the editor"*. The panel is SHARED with the creator side, where
   * those numbers are the point, so the sections are gated rather than
   * deleted, and the flag DEFAULTS ON so every creator-side consumer keeps
   * them without passing anything.
   */
  it("defaults to showing performance and why-it's-trending — no caller has to opt in", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-performance");
    expect(screen.getByTestId("insights-section-why-trending")).toBeTruthy();
  });

  it("showPerformance={false} drops BOTH sections and every number in them", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} showPerformance={false} />);
    await screen.findByTestId("insights-section-post-details");

    expect(
      screen.queryByTestId("insights-section-performance"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-section-why-trending"),
    ).not.toBeInTheDocument();
    // The rendered TEXT, not just the two containers: views, velocity, likes,
    // comments, the engagement rate and the creator rank must all be gone.
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/views/i);
    expect(text).not.toMatch(/velocity/i);
    expect(text).not.toMatch(/likes/i);
    expect(text).not.toMatch(/comments/i);
    expect(text).not.toMatch(/engagement rate/i);
    expect(text).not.toMatch(/Ranks/i);
  });

  it("showPerformance={false} KEEPS the brief — caption, hashtags, handle, date, platform", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} showPerformance={false} />);
    await screen.findByTestId("insights-section-post-details");

    expect(screen.getByText(/the caption line one/)).toBeTruthy();
    expect(screen.getByText("#fyp")).toBeTruthy();
    expect(screen.getByText("#newformat")).toBeTruthy();
    expect(screen.getByText("@bigcreator")).toBeTruthy();
    expect(screen.getByText("Instagram")).toBeTruthy();
  });

  it("still hands the stored transcript up — the fetch is not gated, only the rendering", async () => {
    mockFetchOnce(200, FULL_DATA);
    const onTranscript = vi.fn();
    render(
      <VideoInsightsPanel
        item={ITEM}
        showPerformance={false}
        onTranscript={onTranscript}
      />,
    );
    await waitFor(() =>
      expect(onTranscript).toHaveBeenCalledWith(
        "This is the hook. This is the rest of the script.",
      ),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sparse payload + showPerformance={false} still renders the platform line rather than an empty panel", async () => {
    mockFetchOnce(200, EMPTY_DATA);
    render(<VideoInsightsPanel item={ITEM} showPerformance={false} />);
    // EMPTY_DATA has no caption, hashtags, date, handle or follower count, so
    // the post-details section would be omitted on the creator side. Here it
    // is the ONLY section left, and "which platform is this from" is real
    // information for an editor.
    const section = await screen.findByTestId("insights-section-post-details");
    expect(section.textContent).toContain("Instagram");
  });
});

// ─── Link to the original post (owner, 2026-09-01) ───────────────────────────
// "on inspriatoin posts there should be a link to the actual post on the
// social media platform". Coexists with the older "no button to leave and
// watch" ruling — see VideoPreviewSlideout.tsx's module doc.
describe("VideoInsightsPanel — link to the original post", () => {
  it("renders a new-tab link named for the platform, in post details", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} />);

    const link = (await screen.findByTestId(
      "insights-post-url",
    )) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(
      "https://www.instagram.com/reel/AbCdEf123/",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("View on Instagram");
    // It belongs to POST DETAILS, not a section of its own.
    expect(
      screen.getByTestId("insights-section-post-details").contains(link),
    ).toBe(true);
  });

  it("names TikTok when the item is a TikTok post", async () => {
    mockFetchOnce(200, {
      ...FULL_DATA,
      postUrl: "https://www.tiktok.com/@c/video/123",
    });
    render(<VideoInsightsPanel item={{ ...ITEM, platform: "TIKTOK" }} />);
    const link = await screen.findByTestId("insights-post-url");
    expect(link.textContent).toContain("View on TikTok");
  });

  it("renders NO link and no empty row when postUrl is null (unusable URL)", async () => {
    mockFetchOnce(200, { ...FULL_DATA, postUrl: null });
    render(<VideoInsightsPanel item={ITEM} />);
    await screen.findByTestId("insights-section-post-details");
    expect(screen.queryByTestId("insights-post-url")).toBeNull();
  });

  it("is shown to editors too — post details are the brief", async () => {
    mockFetchOnce(200, FULL_DATA);
    render(<VideoInsightsPanel item={ITEM} showPerformance={false} />);
    expect(await screen.findByTestId("insights-post-url")).toBeTruthy();
  });
});

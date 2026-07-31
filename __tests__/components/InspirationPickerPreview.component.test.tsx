// @vitest-environment jsdom
/**
 * InspirationPickerPanel — inline preview flow (the "click a video → attach OR
 * transcribe" UX).
 *
 * Two groups of assertions live here, for different reasons.
 *
 * 1. UNIFICATION (2026-07-29). The preview sub-views now render
 *    `VideoDetailBody` — the same body the three inspiration slide-outs use —
 *    instead of a bespoke `EmbedFrame` + two-metric line. Owner report:
 *    "why doesnt this slidout have all the metrics And allow the user just to
 *    play on the component instead of having to go to Instagram or TikTok ...
 *    This should still be the same component." So: an Instagram/TikTok card
 *    must reach a real `<video>`, not a static poster with a "View on
 *    Instagram" pill; all FOUR insights categories must render; and YouTube —
 *    which has no playable-media path anywhere in this codebase — must still
 *    take the iframe branch.
 *
 * 2. PICKER-ONLY RESPONSIBILITIES. Everything the shared body does NOT do is
 *    still this panel's job, and unification is only safe if none of it moved:
 *    the two DIFFERENT attach paths (catalogue PATCH vs. campaign from-url
 *    POST), ASR-spending "Get transcript" with its budget-exhausted disable and
 *    aria-live status, "Use transcript", "Copy link", "Back to list" (which
 *    must NOT close the panel), the no-permalink explainer, and the attach
 *    concurrency lock. Each has a test below.
 *
 * Network is fully stubbed. Mounting a preview now issues TWO requests the
 * pre-unification panel never made — GET .../insights (VideoInsightsPanel) and
 * GET .../play?probe=1 (InlineVideoPlayer) — so every case must answer them or
 * the panel renders its error/unavailable shells instead of the real UI.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { __transcriptCacheForTests } from "@/components/posts/useReferenceTranscript";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const CARD = {
  id: "pcv-1",
  type: "PUBLIC_CREATOR_VIDEO" as const,
  title: "Cool dance transition",
  thumbnailUrl: "https://cdn.example.com/pcv-1.jpg",
  videoUrl: "https://www.tiktok.com/@creator/video/123",
  // On the wire as of the picker-preview unification — InlineVideoPlayer needs
  // it for the "Open on <Platform>" escape hatch in its failed state.
  postUrl: "https://www.tiktok.com/@creator/video/123",
  platform: "tiktok",
  createdAt: "2026-05-01T00:00:00.000Z",
};

const YOUTUBE_CARD = {
  id: "tv-yt",
  type: "TREND_VIDEO" as const,
  title: "A YouTube short",
  thumbnailUrl: null,
  videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  postUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  platform: "youtube",
  createdAt: "2026-05-01T00:00:00.000Z",
};

const SERVER_SNAPSHOT = {
  title: "Cool dance transition",
  thumbnailUrl: "https://cdn.example.com/pcv-1.jpg",
  videoUrl: "https://www.tiktok.com/@creator/video/123",
  postUrl: null,
  platform: "TIKTOK",
  createdAt: "2026-05-01T00:00:00.000Z",
};

/** Every field VideoInsightsPanel can render — at least one per category. */
const FULL_INSIGHTS = {
  viewCount: 185,
  likeCount: 2,
  commentCount: 7,
  viewsPerHour: 1250,
  engagementRate: 0.0486,
  rank: { position: 3, of: 40 },
  caption: "Cool dance transition #dance #fyp",
  hashtags: ["#dance", "#fyp"],
  postedAt: "2026-04-30T00:00:00.000Z",
  creatorHandle: "creator",
  followerCount: 12000,
  transcript: "Stored script line.",
};

/** One campaign inspiration source, as GET /api/campaigns/[id]/inspiration serves it. */
const CAMPAIGN_SOURCES = [
  {
    id: "src-1",
    platform: "INSTAGRAM" as const,
    username: "rival",
    lastScrapedAt: "2026-05-01T00:00:00.000Z",
    scrapeError: null,
    videos: [
      {
        id: "cv-1",
        platformVideoId: "abc",
        caption: "Rival hook",
        thumbnailUrl: "https://cdn.example.com/cv-1.jpg",
        postUrl: "https://www.instagram.com/reel/abc/",
        viewCount: 900,
        likeCount: 30,
        commentCount: 4,
        postedAt: "2026-05-01T00:00:00.000Z",
        transcript: "Campaign line one. Campaign line two.",
      },
      {
        id: "cv-2",
        platformVideoId: "def",
        caption: "Linkless clip",
        thumbnailUrl: null,
        // No permalink ⇒ canAttach false ⇒ the explainer renders.
        postUrl: null,
        viewCount: 10,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-04-30T00:00:00.000Z",
        transcript: null,
      },
    ],
  },
];

interface StubOptions {
  items?: readonly unknown[];
  /** Probe answer for GET .../play?probe=1. */
  probe?: Record<string, unknown>;
  /** Insights payload, or "error" to fail the fetch. */
  insights?: Record<string, unknown> | "error";
  transcribe?: () => Response;
  /** Response (possibly pending) for the catalogue attach PATCH. */
  attach?: () => Response;
  /** Response for the campaign attach POST (.../reference-video/from-url). */
  fromUrl?: () => Response;
  campaignSources?: readonly unknown[];
}

let fetchMock: ReturnType<typeof vi.fn>;

function installFetch(opts: StubOptions = {}) {
  const {
    items = [CARD],
    probe = { state: "playable", url: "https://media.example.com/pcv-1.mp4" },
    insights = FULL_INSIGHTS,
    campaignSources = CAMPAIGN_SOURCES,
  } = opts;

  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items, nextCursor: null }),
      } as Response;
    }
    if (url.includes("/insights")) {
      if (insights === "error") {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return { ok: true, status: 200, json: async () => insights } as Response;
    }
    if (url.includes("/play")) {
      return { ok: true, status: 200, json: async () => probe } as Response;
    }
    if (url.includes("/api/campaigns") && url.includes("/inspiration")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sources: campaignSources }),
      } as Response;
    }
    if (url.includes("/reference-video/from-url") && method === "POST") {
      if (opts.fromUrl) return opts.fromUrl();
      return {
        ok: true,
        status: 200,
        json: async () => ({
          referenceVideoType: "PUBLIC_CREATOR_VIDEO",
          referenceVideoId: "cv-1",
          referenceVideoSnapshot: SERVER_SNAPSHOT,
        }),
      } as Response;
    }
    if (url.includes("/reference-video") && method === "PATCH") {
      if (opts.attach) return opts.attach();
      return {
        ok: true,
        status: 200,
        json: async () => ({ referenceVideoSnapshot: SERVER_SNAPSHOT }),
      } as Response;
    }
    if (url.includes("/api/transcribe") && method === "POST") {
      if (opts.transcribe) return opts.transcribe();
      return {
        ok: true,
        status: 200,
        json: async () => ({ transcript: "hello from whisper" }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
  __transcriptCacheForTests.clear();
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Open the catalogue preview for the default CARD. */
async function openPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: /preview cool dance transition/i }),
  );
}

describe("InspirationPickerPanel — inline preview", () => {
  it("clicking a card opens the preview with Attach + transcript controls (does NOT attach yet)", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    // Card loads from the listing fetch.
    const card = await screen.findByRole("button", {
      name: /preview cool dance transition/i,
    });
    await user.click(card);

    // Preview is shown; nothing attached yet (no PATCH fired on click).
    expect(
      screen.getByRole("button", { name: /attach as reference/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /back to list/i })).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init?.method ?? "GET").toUpperCase() === "PATCH",
      ),
    ).toBe(false);
  });

  it("Attach as reference PATCHes the post and fires onPicked with the server snapshot", async () => {
    const onPicked = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={onPicked}
        />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /attach as reference/i }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    expect(onPicked).toHaveBeenCalledWith({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-1",
      snapshot: SERVER_SNAPSHOT,
    });
    const patch = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/api/posts/post-1/reference-video") &&
        (init?.method ?? "").toUpperCase() === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(JSON.parse((patch![1] as RequestInit).body as string)).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-1",
    });
  });

  it("Get transcript POSTs /api/transcribe and renders the transcript", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    expect(await screen.findByText("hello from whisper")).toBeInTheDocument();
    const transcribePost = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/api/transcribe") &&
        (init?.method ?? "").toUpperCase() === "POST",
    );
    expect(transcribePost).toBeTruthy();
    expect(
      JSON.parse((transcribePost![1] as RequestInit).body as string),
    ).toEqual({ videoId: "pcv-1", referenceType: "PUBLIC_CREATOR_VIDEO" });
  });

  it("a 429 asr_budget_exhausted denial shows the honest capacity message and disables Get transcript", async () => {
    installFetch({
      transcribe: () =>
        ({
          ok: false,
          status: 429,
          json: async () => ({
            error:
              "Transcription is temporarily at capacity. Please try again later.",
            code: "asr_budget_exhausted",
          }),
        }) as Response,
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    expect(
      await screen.findByText(
        /transcription is temporarily at capacity\. please try again later\./i,
      ),
    ).toBeInTheDocument();
    // No guaranteed-no-op retry once the daily budget is spent.
    expect(
      screen.getByRole("button", { name: /get transcript/i }),
    ).toBeDisabled();
  });

  it("renders a multi-sentence transcript one sentence per line (display-only reflow)", async () => {
    installFetch({
      transcribe: () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ transcript: "Hello world. This is a test." }),
        }) as Response,
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    // Removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here. The
    // testid is VideoTranscriptSection's — the transcript is now drawn by the
    // SHARED body, full-width beneath both columns, not by a bespoke <pre>.
    const el = await screen.findByTestId("video-transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
  });

  it("Back to list returns to the grid", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /back to list/i }));

    // Tabs (grid view) are back; the preview's Attach button is gone.
    expect(screen.getByRole("tab", { name: /trend/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /attach as reference/i }),
    ).not.toBeInTheDocument();
  });
});

// ─── Unification: the picker uses the SHARED inspiration body ────────────────

describe("InspirationPickerPanel — preview is the shared VideoDetailBody", () => {
  it("plays an Instagram/TikTok card INLINE — a real <video>, not a static 'View on' poster", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);

    // The whole point of the owner's report: a player, pointed at the URL the
    // probe already resolved — not EmbedFrame's static poster + full-bleed
    // "View on <platform>" pill, which is what a TikTok card fell through to.
    const video = await screen.findByTestId("inline-video-player");
    expect(video).toHaveAttribute("src", "https://media.example.com/pcv-1.mp4");
    expect(video).toHaveAttribute(
      "poster",
      "https://cdn.example.com/pcv-1.jpg",
    );
    // EmbedFrame's fallthrough branch is gone for this platform.
    expect(screen.queryByTestId("video-detail-body")).toBeInTheDocument();
  });

  it("renders all four insights categories beside the video", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);

    // 1. Performance — views / velocity / likes / comments.
    const performance = await screen.findByTestId(
      "insights-section-performance",
    );
    expect(within(performance).getByText("185")).toBeInTheDocument();
    expect(within(performance).getByText("1.3K/hr")).toBeInTheDocument();
    expect(within(performance).getByText("2")).toBeInTheDocument();
    expect(within(performance).getByText("7")).toBeInTheDocument();

    // 2. Why it's trending — engagement rate + creator rank.
    const why = screen.getByTestId("insights-section-why-trending");
    expect(within(why).getByText("4.86%")).toBeInTheDocument();
    expect(within(why).getByText("#3")).toBeInTheDocument();

    // 3. Post details — handle, followers, hashtags.
    const details = screen.getByTestId("insights-section-post-details");
    expect(within(details).getByText("@creator")).toBeInTheDocument();
    expect(within(details).getByText("#dance")).toBeInTheDocument();

    // 4. Script — a full-width section of its own beneath both columns.
    //    (It is OMITTED entirely when a video has no script; an empty bordered
    //    box labelled "Script" is worse than its absence.)
    expect(screen.getByTestId("video-transcript-section")).toBeInTheDocument();
    expect(screen.getByTestId("video-transcript-text")).toHaveTextContent(
      "Stored script line.",
    );
  });

  it("shows the STORED script from the insights payload without spending ASR", async () => {
    installFetch({
      insights: { ...FULL_INSIGHTS, transcript: "Stored line." },
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);

    expect(await screen.findByTestId("video-transcript-text")).toHaveTextContent(
      "Stored line.",
    );
    // No transcription was requested — the text came free with the insights.
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes("/api/transcribe"),
      ),
    ).toBe(false);
  });

  it("keeps the iframe branch for YouTube (no playable-media path exists for it)", async () => {
    installFetch({ items: [YOUTUBE_CARD] });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await user.click(
      await screen.findByRole("button", { name: /preview a youtube short/i }),
    );

    // SlideoutPanel portals to document.body, so query the document — not the
    // render container, which holds only the (empty) mount point.
    const iframe = await waitFor(() => {
      const el = document.querySelector("iframe");
      expect(el).toBeTruthy();
      return el!;
    });
    expect(iframe.getAttribute("src")).toContain("youtube-nocookie.com");
    // InlineVideoPlayer must not have mounted at all — for YouTube it could
    // only ever render its permanently-unsupported shell.
    expect(screen.queryByTestId("inline-video-player")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("inline-video-player-unavailable"),
    ).not.toBeInTheDocument();
    // And no play probe was ever issued for it.
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/play")),
    ).toBe(false);
  });

  it("offers the 'Open on <Platform>' escape hatch when playback fails (needs postUrl on the wire)", async () => {
    installFetch({
      probe: { state: "unavailable", reason: "tiktok-mirror-failed" },
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);

    const shell = await screen.findByTestId("inline-video-player-unavailable");
    // Honest, reason-specific copy — never the old blanket TikTok dead end.
    expect(
      within(shell).getByText(/couldn't be downloaded right now/i),
    ).toBeInTheDocument();
    // A retryable failure keeps Retry, AND links out — which only works
    // because GET /api/inspiration/videos now returns postUrl.
    expect(within(shell).getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const escape = within(shell).getByRole("link", { name: /open on tiktok/i });
    expect(escape).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@creator/video/123",
    );
  });
});

// ─── Picker-only responsibilities (must not regress) ─────────────────────────

describe("InspirationPickerPanel — picker-only responsibilities survive unification", () => {
  it("keeps the aria-live progress line alongside Get transcript", async () => {
    // A 202 is the ONLY thing that populates `transcriptStatus` — the worker
    // job is enqueued and the hook starts polling. That progress line is the
    // picker's own affordance (the shared body has no equivalent), so it has
    // to survive the migration of everything around it.
    installFetch({
      transcribe: () =>
        ({
          ok: true,
          status: 202,
          json: async () => ({ status: "processing" }),
        }) as Response,
    });
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /get transcript/i }));

    const line = await screen.findByText(
      /transcribing… this can take up to a minute\./i,
    );
    // Announced politely, so a screen reader hears progress rather than
    // silence during a job that can run for a minute.
    expect(line).toHaveAttribute("role", "status");
    expect(line).toHaveAttribute("aria-live", "polite");
  });

  it("copies the source link and flips to a Copied confirmation", async () => {
    const user = userEvent.setup();
    // AFTER setup(): userEvent installs its own clipboard stub on setup, so
    // defining ours first would simply be overwritten and writeText never
    // called.
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);
    await user.click(screen.getByRole("button", { name: /copy tiktok link/i }));

    expect(writeText).toHaveBeenCalledWith(
      "https://www.tiktok.com/@creator/video/123",
    );
    expect(
      await screen.findByRole("button", { name: /copied/i }),
    ).toBeInTheDocument();
  });

  it("Back to list does NOT close the panel, and flips the panel title back", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={onClose} onPicked={() => {}} />,
      ),
    );

    await openPreview(user);
    expect(screen.getByText("Preview video")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /back to list/i }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Inspiration & references")).toBeInTheDocument();
  });

  it("holds a synchronous lock so a double-click can only fire ONE attach PATCH", async () => {
    let resolvePatch: (r: Response) => void = () => {};
    installFetch({
      attach: () =>
        new Promise<Response>((res) => {
          resolvePatch = res;
        }) as unknown as Response,
    });
    const onPendingChange = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
          onPendingChange={onPendingChange}
        />,
      ),
    );

    await openPreview(user);
    const attach = screen.getByRole("button", { name: /attach as reference/i });
    await user.click(attach);
    // The button is disabled while in flight, so dispatch directly to simulate
    // the real race the synchronous submittingKeyRef guard exists for.
    attach.click();
    attach.click();

    const patches = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).includes("/reference-video") &&
        (init?.method ?? "").toUpperCase() === "PATCH",
    );
    expect(patches).toHaveLength(1);
    // The parent was told a mutation is pending, so a resolving 15s poll
    // can't clobber the attach.
    expect(onPendingChange).toHaveBeenCalledWith("post-1", true);

    resolvePatch({
      ok: true,
      status: 200,
      json: async () => ({ referenceVideoSnapshot: SERVER_SNAPSHOT }),
    } as Response);
    await waitFor(() =>
      expect(onPendingChange).toHaveBeenCalledWith("post-1", false),
    );
  });
});

describe("InspirationPickerPanel — campaign tab preview", () => {
  function renderCampaign(props: Record<string, unknown> = {}) {
    return render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          onClose={() => {}}
          onPicked={() => {}}
          campaignId="camp-1"
          {...props}
        />,
      ),
    );
  }

  it("attaches a campaign video through the from-url route (NOT the enum PATCH)", async () => {
    const onPicked = vi.fn();
    const user = userEvent.setup();
    renderCampaign({ onPicked });

    await user.click(
      await screen.findByRole("button", { name: /preview rival hook/i }),
    );
    await user.click(screen.getByRole("button", { name: /attach as reference/i }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).includes("/reference-video/from-url") &&
        (init?.method ?? "").toUpperCase() === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse((post![1] as RequestInit).body as string)).toEqual({
      url: "https://www.instagram.com/reel/abc/",
    });
    // The catalogue's enum PATCH must NOT be used for a campaign card.
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init?.method ?? "GET").toUpperCase() === "PATCH",
      ),
    ).toBe(false);
  });

  it("fetches insights for a campaign card as PUBLIC_CREATOR_VIDEO (its id IS one)", async () => {
    const user = userEvent.setup();
    renderCampaign();

    await user.click(
      await screen.findByRole("button", { name: /preview rival hook/i }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes(
            "/api/inspiration/video/cv-1/insights?source=PUBLIC_CREATOR_VIDEO",
          ),
        ),
      ).toBe(true),
    );
    // Metrics now come from the shared insights panel — the old two-item
    // "185 views · 2 likes" line is what the owner sent a screenshot of.
    expect(
      await screen.findByTestId("insights-section-performance"),
    ).toBeInTheDocument();
  });

  it("routes the campaign thumbnail through the self-healing proxy", async () => {
    const user = userEvent.setup();
    renderCampaign();

    await user.click(
      await screen.findByRole("button", { name: /preview rival hook/i }),
    );

    // Campaign thumbnails arrive as RAW provider URLs (unlike the catalogue's,
    // healed server-side), and signed IG/TikTok CDN URLs expire within hours.
    const video = await screen.findByTestId("inline-video-player");
    expect(video).toHaveAttribute(
      "poster",
      "/api/thumbnail?id=cv-1&type=PUBLIC_CREATOR_VIDEO",
    );
  });

  it("Use transcript fills the planner script and closes the panel", async () => {
    const onUseTranscript = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderCampaign({ onUseTranscript, onClose });

    await user.click(
      await screen.findByRole("button", { name: /preview rival hook/i }),
    );
    await user.click(screen.getByRole("button", { name: /use transcript/i }));

    expect(onUseTranscript).toHaveBeenCalledWith(
      "Campaign line one. Campaign line two.",
      "cv-1",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("explains why a campaign video with no permalink can't be attached", async () => {
    const user = userEvent.setup();
    renderCampaign();

    await user.click(
      await screen.findByRole("button", { name: /preview linkless clip/i }),
    );

    expect(
      screen.getByText(/no shareable link, so it can't be attached/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /attach as reference/i }),
    ).not.toBeInTheDocument();
  });
});

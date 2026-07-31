// @vitest-environment jsdom
/**
 * InspirationPickerPanel — the unified "This campaign" tab (#4). Verifies:
 *   - the Campaign tab only appears when a campaignId is passed, and is the
 *     default tab; with no campaignId the panel never hits /inspiration;
 *   - the campaign tab loads GET /api/campaigns/[id]/inspiration, normalises
 *     the scraped sources into cards (with view/like metric badges);
 *   - "Attach as reference" POSTs exactly { url: postUrl } to the from-url
 *     route and fires onPicked with the server-returned type/id/snapshot;
 *   - a video with no postUrl hides Attach but still offers Use transcript;
 *   - a 403 from from-url shows the Pro message and does NOT fire onPicked;
 *   - the add-source form POSTs { username, platform } to the campaign route.
 *
 * Network is fully stubbed and routed by (url, method).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const toastErrorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: toastErrorMock,
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const CAMPAIGN_ID = "camp-1";

function video(over: Partial<Record<string, unknown>> & { id: string }) {
  return {
    platformVideoId: `pv_${over.id}`,
    caption: "Great hook",
    thumbnailUrl: "https://cdn.example.com/x.jpg",
    postUrl: "https://www.tiktok.com/@creator/video/123",
    viewCount: 5000,
    likeCount: 250,
    commentCount: 3,
    postedAt: "2026-06-01T00:00:00.000Z",
    transcript: "hello there",
    ...over,
  };
}

const SOURCES = [
  {
    id: "src-1",
    platform: "TIKTOK",
    username: "creatorx",
    lastScrapedAt: "2026-06-01T00:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc-1",
    videos: [video({ id: "vid-1", caption: "Great hook" })],
  },
];

const FROM_URL_RESULT = {
  referenceVideoType: "PUBLIC_CREATOR_VIDEO",
  referenceVideoId: "ref-99",
  referenceVideoSnapshot: {
    title: "Great hook",
    thumbnailUrl: "https://cdn.example.com/x.jpg",
    videoUrl: "https://www.tiktok.com/@creator/video/123",
    postUrl: "https://www.tiktok.com/@creator/video/123",
    platform: "TIKTOK",
    createdAt: "2026-06-01T00:00:00.000Z",
  },
};

let fetchMock: ReturnType<typeof vi.fn>;
let fromUrlStatus = 200;
let campaignSourcesResponse: unknown = { sources: SOURCES };

beforeEach(() => {
  fromUrlStatus = 200;
  campaignSourcesResponse = { sources: SOURCES };
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`)) {
      if (method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ source: { id: "src-new", videos: [], lastScrapedAt: null } }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => campaignSourcesResponse,
      } as Response;
    }
    if (url.includes("/reference-video/from-url") && method === "POST") {
      return {
        ok: fromUrlStatus === 200,
        status: fromUrlStatus,
        json: async () =>
          fromUrlStatus === 200 ? FROM_URL_RESULT : { error: "nope" },
      } as Response;
    }
    if (url.includes("/api/inspiration/videos")) {
      // Catalogue listing (used when there is no campaign tab).
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    }
    // Opening a campaign preview mounts the SHARED VideoDetailBody, which
    // fetches insights (VideoInsightsPanel) and probes playback
    // (InlineVideoPlayer). Neither is what this file is about — answer them
    // minimally so the preview renders its real shell rather than an error one.
    if (url.includes("/insights")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          viewCount: 5000,
          likeCount: 250,
          commentCount: 3,
          viewsPerHour: null,
          engagementRate: null,
          rank: null,
          caption: "Great hook",
          hashtags: [],
          postedAt: "2026-06-01T00:00:00.000Z",
          creatorHandle: "creatorx",
          followerCount: null,
          transcript: null,
        }),
      } as Response;
    }
    if (url.includes("/play")) {
      // Terminal and non-retryable, so no poll timer outlives the test.
      return {
        ok: true,
        status: 200,
        json: async () => ({
          state: "unsupported",
          reason: "no-playable-media-for-TIKTOK",
        }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function calls(predicate: (url: string, init?: RequestInit) => boolean) {
  return fetchMock.mock.calls.filter(([url, init]) =>
    predicate(String(url), init as RequestInit | undefined),
  );
}

describe("InspirationPickerPanel — campaign tab", () => {
  it("hides the Campaign tab and never fetches /inspiration when no campaignId", async () => {
    render(
      withToast(
        <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={() => {}} />,
      ),
    );
    // Catalogue listing fired; campaign endpoint did not.
    await waitFor(() =>
      expect(calls((u) => u.includes("/api/inspiration/videos")).length).toBeGreaterThan(0),
    );
    expect(screen.queryByRole("tab", { name: /this campaign/i })).not.toBeInTheDocument();
    expect(calls((u) => u.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`))).toHaveLength(0);
  });

  it("shows the Campaign tab by default and renders normalised cards with metric badges", async () => {
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );
    expect(screen.getByRole("tab", { name: /this campaign/i })).toBeInTheDocument();
    // Card loaded from the campaign inspiration fetch.
    expect(
      await screen.findByRole("button", { name: /preview great hook/i }),
    ).toBeInTheDocument();
    // 5000 views → "5K" badge.
    expect(screen.getByText("5K")).toBeInTheDocument();
    expect(
      calls((u, i) => u.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`) && (i?.method ?? "GET") === "GET").length,
    ).toBeGreaterThan(0);
  });

  it("Attach as reference POSTs { url } to from-url and fires onPicked with the server reference", async () => {
    const onPicked = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={onPicked}
        />,
      ),
    );
    await user.click(await screen.findByRole("button", { name: /preview great hook/i }));
    await user.click(screen.getByRole("button", { name: /attach as reference/i }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    expect(onPicked.mock.calls[0][0]).toMatchObject({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "ref-99",
    });
    const post = calls(
      (u, i) => u.includes("/api/posts/post-1/reference-video/from-url") && i?.method === "POST",
    );
    expect(post).toHaveLength(1);
    expect(JSON.parse((post[0][1] as RequestInit).body as string)).toEqual({
      url: "https://www.tiktok.com/@creator/video/123",
    });
  });

  it("hides Attach for a video with no postUrl but still offers Use transcript", async () => {
    campaignSourcesResponse = {
      sources: [
        {
          ...SOURCES[0],
          videos: [video({ id: "vid-nolink", caption: "No link clip", postUrl: null })],
        },
      ],
    };
    const onUseTranscript = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={() => {}}
          onUseTranscript={onUseTranscript}
        />,
      ),
    );
    await user.click(await screen.findByRole("button", { name: /preview no link clip/i }));
    expect(screen.queryByRole("button", { name: /attach as reference/i })).not.toBeInTheDocument();
    const useT = screen.getByRole("button", { name: /use transcript/i });
    await user.click(useT);
    expect(onUseTranscript).toHaveBeenCalledWith("hello there", "vid-nolink");
  });

  it("a 403 from from-url shows the Pro message and does NOT fire onPicked", async () => {
    fromUrlStatus = 403;
    const onPicked = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={onPicked}
        />,
      ),
    );
    await user.click(await screen.findByRole("button", { name: /preview great hook/i }));
    await user.click(screen.getByRole("button", { name: /attach as reference/i }));

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Reference videos are a Pro feature. Upgrade to enable.",
      ),
    );
    expect(onPicked).not.toHaveBeenCalled();
  });

  it("renders a multi-sentence campaign video transcript one sentence per line", async () => {
    campaignSourcesResponse = {
      sources: [
        {
          ...SOURCES[0],
          videos: [
            video({
              id: "vid-lines",
              caption: "Multi-sentence clip",
              transcript: "Hello world. This is a test.",
            }),
          ],
        },
      ],
    };
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );
    await user.click(
      await screen.findByRole("button", { name: /preview multi-sentence clip/i }),
    );
    // Removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here. The
    // testid is VideoTranscriptSection's — the campaign preview now renders
    // the SHARED body, so the script is the same full-width block every other
    // inspiration slide-out draws, not a bespoke <pre>.
    const el = screen.getByTestId("video-transcript-text");
    expect(el.textContent).toBe("Hello world.\nThis is a test.");
  });

  it("the add-source form POSTs { username, platform } to the campaign route", async () => {
    const user = userEvent.setup();
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId={CAMPAIGN_ID}
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );
    await screen.findByRole("button", { name: /preview great hook/i });
    await user.type(screen.getByLabelText(/inspiration creator username/i), "newguy");
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    await waitFor(() =>
      expect(
        calls((u, i) => u.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`) && i?.method === "POST").length,
      ).toBe(1),
    );
    const post = calls(
      (u, i) => u.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`) && i?.method === "POST",
    );
    expect(JSON.parse((post[0][1] as RequestInit).body as string)).toEqual({
      username: "newguy",
      platform: "INSTAGRAM",
    });
  });
});

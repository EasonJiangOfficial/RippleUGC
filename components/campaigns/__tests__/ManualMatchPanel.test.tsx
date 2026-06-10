// @vitest-environment jsdom
/**
 * Component tests for the shared ManualMatchPanel — pinning the brand/creator
 * "Mark Irrelevant" split:
 *
 *  - CREATOR side (no `irrelevantUrl` prop — exactly how
 *    app/campaigns/[id]/page.tsx mounts the panel): NO Mark Irrelevant / Undo
 *    control renders on any card, in either tab. Creators can keep matching;
 *    the irrelevant flag is the BRAND's lens only (the API rejects creator
 *    sessions too — see app/api/brand/posts/[id]/irrelevant tests).
 *  - BRAND side (`irrelevantUrl` provided): the control renders.
 *
 * framer-motion is mocked to plain elements; useToast is mocked module-level
 * (the real one needs the app-shell provider).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

// framer-motion → plain elements (motion.* are passthrough tags), CACHED per
// tag so re-renders never remount subtrees.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";

const CAMPAIGN_ID = "camp-1";

/** One matched IG+TikTok group (creator-family response shape). */
function matchedPayload() {
  return {
    items: [
      {
        id: "uv-1",
        label: null,
        videoId: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        platformPosts: [
          {
            linkId: "lk-ig",
            platformPostId: "pp-ig",
            platform: "INSTAGRAM",
            username: "ig_user",
            caption: "hello world",
            mediaUrl: null,
            viewCount: 100,
            likeCount: 5,
            commentCount: 1,
            postedAt: "2026-01-01T00:00:00.000Z",
            manualOverride: false,
          },
          {
            linkId: "lk-tt",
            platformPostId: "pp-tt",
            platform: "TIKTOK",
            username: "tt_user",
            caption: "hello world",
            mediaUrl: null,
            viewCount: 250,
            likeCount: 9,
            commentCount: 2,
            postedAt: "2026-01-01T00:05:00.000Z",
            manualOverride: false,
          },
        ],
        aggregated: {
          totalViews: 350,
          totalLikes: 14,
          totalComments: 3,
          platformCount: 2,
          postCount: 2,
        },
      },
    ],
    total: 1,
    page: 1,
    limit: 50,
  };
}

/** Two unmatched posts for the builder columns. */
function unmatchedPayload() {
  return {
    items: [
      {
        id: "up-ig",
        platform: "INSTAGRAM",
        username: "ig_solo",
        caption: "solo ig",
        mediaUrl: null,
        viewCount: 11,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-03T00:00:00.000Z",
        hashStatus: "hashed",
      },
      {
        id: "up-tt",
        platform: "TIKTOK",
        username: "tt_solo",
        caption: "solo tt",
        mediaUrl: null,
        viewCount: 22,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-03T00:01:00.000Z",
        hashStatus: "hashed",
      },
    ],
    total: 2,
    page: 1,
    limit: 100,
  };
}

function installFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const ok = (payload: unknown) =>
      new Response(JSON.stringify(payload), { status: 200 });
    if (url.startsWith("/api/unified-videos/unmatched")) {
      return ok(unmatchedPayload());
    }
    if (url.startsWith("/api/unified-videos?")) {
      return ok(matchedPayload());
    }
    return ok({ error: "unexpected" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const noop = () => {};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ManualMatchPanel — creator side has NO Mark Irrelevant", () => {
  it("renders no irrelevant control in either tab without irrelevantUrl", async () => {
    installFetch();
    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );

    // Matched tab — the group card renders, with no irrelevant verb.
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    expect(screen.queryByText(/mark irrelevant/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/undo irrelevant/i)).not.toBeInTheDocument();

    // Unmatched tab — post cards render, still no irrelevant verb.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_solo")).toBeInTheDocument();
    });
    expect(screen.queryByText(/mark irrelevant/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/undo irrelevant/i)).not.toBeInTheDocument();
  });

  it("renders the irrelevant control when irrelevantUrl IS provided (brand side)", async () => {
    installFetch();
    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        irrelevantUrl={(postId) => `/api/brand/posts/${postId}/irrelevant`}
        onClose={noop}
        onMatched={noop}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    expect(screen.getAllByText(/mark irrelevant/i).length).toBeGreaterThan(0);
  });
});

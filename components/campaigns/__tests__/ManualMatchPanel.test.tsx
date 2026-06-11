// @vitest-environment jsdom
/**
 * Component tests for the shared ManualMatchPanel — pinning the brand/creator
 * "Mark Irrelevant" split and the canonical payout display:
 *
 *  - CREATOR side (no `irrelevantUrl` prop — exactly how
 *    app/campaigns/[id]/page.tsx mounts the panel): NO Mark Irrelevant / Undo
 *    control renders on any card, in either tab. Creators can keep matching;
 *    the irrelevant flag is the BRAND's lens only (the API rejects creator
 *    sessions too — see app/api/brand/posts/[id]/irrelevant tests).
 *  - BRAND side (`irrelevantUrl` provided): the control renders.
 *  - MONEY (both sides — it is the creator's own pay): when
 *    `endpoints.earningsUrl` loads the canonical breakdown, the panel header
 *    shows the total payout and every group / standalone card gets a payout
 *    chip (flagged or excluded videos show a dimmed $0.00). When the
 *    endpoint is absent or fails, NO money UI renders and matching still
 *    works.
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

/**
 * The canonical earnings breakdown (lib/video-earnings payload shape) for the
 * fixtures above: the IG+TikTok group pays $100 (incl. a $75 bonus share),
 * the standalone IG post pays $25, and the standalone TikTok post is flagged
 * irrelevant by the brand → $0. Total $125.
 */
function earningsPayload() {
  return {
    videos: [
      {
        earningId: "uv-1",
        unifiedVideoId: "uv-1",
        platforms: [{ postId: "pp-tt" }, { postId: "pp-ig" }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 75,
        attributedTotal: 100,
      },
      {
        earningId: "up-ig",
        unifiedVideoId: null,
        platforms: [{ postId: "up-ig" }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 0,
        attributedTotal: 25,
      },
      {
        earningId: "up-tt",
        unifiedVideoId: null,
        platforms: [{ postId: "up-tt" }],
        excluded: false,
        markedIrrelevant: true,
        attributedBonus: 0,
        attributedTotal: 0,
      },
    ],
    totalEarnings: 125,
  };
}

function installFetch(opts: { withEarnings?: boolean } = {}) {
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
    if (url === `/api/campaigns/${CAMPAIGN_ID}/videos/earnings`) {
      // Without earnings the endpoint answers like a failure (the default
      // garbage body below also exercises the shape validation).
      if (opts.withEarnings) return ok(earningsPayload());
      return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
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

describe("ManualMatchPanel — canonical payout display", () => {
  it("shows the total in the header and a payout chip per group + standalone video", async () => {
    installFetch({ withEarnings: true });
    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );

    // Header total — the creator's canonical total for this campaign scope.
    await waitFor(() => {
      expect(screen.getByText("Total payout")).toBeInTheDocument();
    });
    expect(screen.getByText("$125.00")).toBeInTheDocument();

    // Matched tab: the group card carries ITS canonical amount (own pay +
    // bonus share), looked up by the UnifiedVideo id.
    expect(screen.getByText("$100.00")).toBeInTheDocument();

    // Unmatched tab: each standalone post carries its own amount; the
    // brand-flagged post shows a dimmed $0.00 instead of its raw pay.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_solo")).toBeInTheDocument();
    });
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    // The header total stays visible on the Unmatched tab too.
    expect(screen.getByText("$125.00")).toBeInTheDocument();
  });

  it("renders NO money UI when the earnings endpoint fails, and matching still works", async () => {
    installFetch(); // earnings endpoint answers 500
    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    // No header total, no chips — and no error toast for money alone.
    expect(screen.queryByText("Total payout")).not.toBeInTheDocument();
    expect(screen.queryByText(/\$\d/)).not.toBeInTheDocument();
    expect(state.toast.error).not.toHaveBeenCalled();
  });

  it("renders NO money UI when the earnings endpoint returns a non-canonical shape", async () => {
    // The default fallthrough mock answers 200 with { error: "unexpected" } —
    // the panel must reject the shape silently rather than render NaN money.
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

    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    expect(screen.queryByText("Total payout")).not.toBeInTheDocument();
    expect(screen.queryByText(/\$\d/)).not.toBeInTheDocument();
  });
});

describe("ManualMatchPanel — member visibility (onCampaign: false posts)", () => {
  /** Brand-family payloads with one personal (off-campaign) version/post. */
  function installOffCampaignFetch() {
    const matched = matchedPayload();
    // The TikTok version of the group lives on the member's personal
    // campaign — visible, display-only.
    matched.items[0].platformPosts = matched.items[0].platformPosts.map((p) =>
      p.platformPostId === "pp-tt" ? { ...p, onCampaign: false } : { ...p, onCampaign: true },
    );
    const unmatched = unmatchedPayload();
    unmatched.items = unmatched.items.map((p) =>
      p.id === "up-tt" ? { ...p, onCampaign: false } : { ...p, onCampaign: true },
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (payload: unknown) =>
        new Response(JSON.stringify(payload), { status: 200 });
      if (url.startsWith("/api/unified-videos/unmatched")) return ok(unmatched);
      if (url.startsWith("/api/unified-videos?")) return ok(matched);
      return ok({ error: "unexpected" });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("renders ALL versions of a group spanning brand + personal accounts, with the badge", async () => {
    installOffCampaignFetch();
    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        irrelevantUrl={(postId) => `/api/brand/posts/${postId}/irrelevant`}
        onClose={noop}
        onMatched={noop}
      />,
    );

    // Both versions render — the personal copy is not withheld.
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    expect(screen.getByText("@tt_user")).toBeInTheDocument();
    expect(screen.getAllByText("Not on your campaign").length).toBeGreaterThan(0);
  });

  it("hides EVERY mutation control on a group touching a personal account", async () => {
    installOffCampaignFetch();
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
    // No per-version Unmatch anywhere in the group — the brand unlink route
    // fails closed (404) on a group with an off-campaign member, so the
    // control is never offered (not even on the on-campaign version).
    expect(screen.queryByText("Unmatch")).not.toBeInTheDocument();
    // No placeholder slots either — add-link would fail the same way.
    expect(screen.queryByText(/^Add /)).not.toBeInTheDocument();
    // The irrelevant toggle renders ONLY on the on-campaign version.
    expect(screen.getAllByText(/mark irrelevant/i)).toHaveLength(1);
  });

  it("an off-campaign unmatched post is unselectable and carries no irrelevant control", async () => {
    installOffCampaignFetch();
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
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@tt_solo")).toBeInTheDocument();
    });

    // The personal post's select card is disabled; the badge explains why.
    const personalCard = screen
      .getByText("@tt_solo")
      .closest("button") as HTMLButtonElement;
    expect(personalCard.disabled).toBe(true);
    expect(screen.getByText("Not on your campaign")).toBeInTheDocument();
    // The on-campaign post stays selectable.
    const brandCard = screen
      .getByText("@ig_solo")
      .closest("button") as HTMLButtonElement;
    expect(brandCard.disabled).toBe(false);
    // Exactly ONE irrelevant control: the on-campaign card's.
    expect(screen.getAllByText(/mark irrelevant/i)).toHaveLength(1);
  });
});

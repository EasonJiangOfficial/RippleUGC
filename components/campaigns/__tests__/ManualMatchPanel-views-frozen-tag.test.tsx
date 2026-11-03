// @vitest-environment jsdom
/**
 * The row-level "Views final" tag in the creator's Posted Videos gallery.
 *
 * The tag is DERIVED from each post's OWN postedAt against the deal's
 * resolved window (lib/campaigns/deal-view-window isRowViewsFrozen), never
 * from a deal-level flag — a row reading a deal-level value was the defect
 * fixed in a0c5a97ee — and never from PlatformPost.viewsFrozen, which is
 * only stamped when a sync path runs.
 *
 * Without `viewFreezeDays` (the brand lens today) NO row is tagged.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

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

vi.mock("@/lib/toast-context", () => ({ useToast: () => state.toast }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";

const CAMPAIGN_ID = "camp-1";
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

/** One matched group: a 2-day-old IG post (live) + a 60-day-old TikTok. */
function matchedPayload() {
  return {
    items: [
      {
        id: "uv-1",
        label: null,
        videoId: null,
        createdAt: daysAgo(90),
        platformPosts: [
          {
            linkId: "lk-ig",
            platformPostId: "pp-ig",
            platform: "INSTAGRAM",
            username: "live_row",
            caption: null,
            mediaUrl: null,
            viewCount: 100,
            likeCount: 0,
            commentCount: 0,
            postedAt: daysAgo(2),
            manualOverride: false,
          },
          {
            linkId: "lk-tt",
            platformPostId: "pp-tt",
            platform: "TIKTOK",
            username: "frozen_row",
            caption: null,
            mediaUrl: null,
            viewCount: 250,
            likeCount: 0,
            commentCount: 0,
            postedAt: daysAgo(60),
            manualOverride: false,
          },
        ],
        aggregated: {
          totalViews: 350,
          totalLikes: 0,
          totalComments: 0,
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

/** Unmatched: one live post, one past its window, one with NO postedAt. */
function unmatchedPayload() {
  return {
    items: [
      {
        id: "up-ig",
        platform: "INSTAGRAM",
        username: "solo_live",
        caption: null,
        mediaUrl: null,
        viewCount: 11,
        likeCount: 0,
        commentCount: 0,
        postedAt: daysAgo(3),
        hashStatus: "hashed",
      },
      {
        id: "up-tt",
        platform: "TIKTOK",
        username: "solo_frozen",
        caption: null,
        mediaUrl: null,
        viewCount: 22,
        likeCount: 0,
        commentCount: 0,
        postedAt: daysAgo(45),
        hashStatus: "hashed",
      },
      {
        id: "up-yt",
        platform: "YOUTUBE",
        username: "solo_undated",
        caption: null,
        mediaUrl: null,
        viewCount: 33,
        likeCount: 0,
        commentCount: 0,
        postedAt: null,
        hashStatus: "hashed",
      },
    ],
    total: 3,
    page: 1,
    limit: 100,
  };
}

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (payload: unknown) =>
        new Response(JSON.stringify(payload), { status: 200 });
      if (url.startsWith("/api/unified-videos/unmatched")) {
        return ok(unmatchedPayload());
      }
      if (url.startsWith("/api/unified-videos?")) return ok(matchedPayload());
      return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
    }),
  );
}

const noop = () => {};

function renderPanel(viewFreezeDays: number | null | undefined) {
  return render(
    <ManualMatchPanel
      open
      variant="inline"
      payoutAttributionLens="creator"
      endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
      viewFreezeDays={viewFreezeDays}
      onClose={noop}
      onMatched={noop}
    />,
  );
}

beforeEach(() => {
  // Pin Date to a date far from any DST edge. differenceInDays counts local
  // calendar days, so across a 25-hour fall-back day a 48h-old post is "1
  // day" old and the 1-day-window case went red the week after DST ended.
  // Only Date is faked; waitFor's timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  vi.clearAllMocks();
  installFetch();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Views final tag — matched video rows", () => {
  it("tags only the row past the window, not its still-counting sibling", async () => {
    renderPanel(14);
    await waitFor(() => {
      expect(screen.getByText("@frozen_row")).toBeInTheDocument();
    });
    const tags = screen.getAllByTestId("views-frozen-tag");
    expect(tags).toHaveLength(1);
    expect(tags[0]).toHaveTextContent("Views final");
    // The tag says what it means, in the row's own title attribute.
    expect(tags[0].getAttribute("title")).toMatch(
      /view counting window .* has ended/i,
    );
  });

  it("a shorter deal override freezes a row the site default would not", async () => {
    // Same fixtures, a 1-day deal window: the 2-day-old row is now final too.
    renderPanel(1);
    await waitFor(() => {
      expect(screen.getByText("@frozen_row")).toBeInTheDocument();
    });
    expect(screen.getAllByTestId("views-frozen-tag")).toHaveLength(2);
  });

  it("tags nothing when the host passes no resolved window", async () => {
    renderPanel(null);
    await waitFor(() => {
      expect(screen.getByText("@frozen_row")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("views-frozen-tag")).not.toBeInTheDocument();
  });
});

describe("Views final tag — unmatched video rows", () => {
  it("tags the past-window row, leaves the live and the undated ones alone", async () => {
    renderPanel(14);
    await waitFor(() => {
      expect(screen.getByText("@live_row")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@solo_frozen")).toBeInTheDocument();
    });
    // Both tabs' cards can be mounted; scope to the unmatched columns by
    // asserting the count of tagged rows against the frozen post only.
    expect(screen.getByText("@solo_undated")).toBeInTheDocument();
    expect(screen.getByText("@solo_live")).toBeInTheDocument();
    expect(screen.getAllByTestId("views-frozen-tag")).toHaveLength(1);
  });
});

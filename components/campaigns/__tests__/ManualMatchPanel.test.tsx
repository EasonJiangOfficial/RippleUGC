// @vitest-environment jsdom
/**
 * Component tests for the shared ManualMatchPanel — pinning the brand/creator
 * "Mark Irrelevant" families, the canonical payout display, and the
 * click-to-edit pay pill:
 *
 *  - NEITHER irrelevant family configured (no `irrelevantUrl`, no
 *    `creatorIrrelevantUrl`): NO Mark Irrelevant / Undo control renders on
 *    any card, in either tab.
 *  - BRAND family (`irrelevantUrl`): the control renders (POST/DELETE).
 *  - CREATOR family (`creatorIrrelevantUrl` — exactly how
 *    app/campaigns/[id]/page.tsx mounts the inline gallery): the control
 *    renders and PATCHes { irrelevant }; the undo affordance is DISABLED on
 *    BRAND-marked posts (only the brand can re-include those — the server
 *    403s it too) and the badge attributes the mark ("by you" / "by your
 *    brand").
 *  - MONEY (both sides — it is the creator's own pay): when
 *    `endpoints.earningsUrl` loads the canonical breakdown, the panel header
 *    shows the total payout and every group / standalone card gets a payout
 *    chip (flagged or excluded videos show a dimmed $0.00). When the
 *    endpoint is absent or fails, NO money UI renders and matching still
 *    works.
 *  - PAY PILL (click-to-edit): with `endpoints.overrideRequest`, clicking a
 *    chip opens an inline editor — Enter PATCHes the family's override
 *    route, Escape cancels, invalid input toasts without a request;
 *    overridden rows carry a "Custom" badge whose reset control clears the
 *    override (paymentOverride/override: null).
 *  - SORT: one shared control re-orders BOTH lists (the unmatched columns
 *    sort per-post).
 *
 * framer-motion is mocked to plain elements; useToast is mocked module-level
 * (the real one needs the app-shell provider).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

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
import { NO_VIEW_READING } from "@/lib/format-views";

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

describe("ManualMatchPanel — no irrelevant family configured", () => {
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
    expect(
      screen.getAllByText("Not on your UGC deal, not counted for pay").length,
    ).toBeGreaterThan(0);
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
    expect(
      screen.getByText("Not on your UGC deal, not counted for pay"),
    ).toBeInTheDocument();
    // The on-campaign post stays selectable.
    const brandCard = screen
      .getByText("@ig_solo")
      .closest("button") as HTMLButtonElement;
    expect(brandCard.disabled).toBe(false);
    // Exactly ONE irrelevant control: the on-campaign card's.
    expect(screen.getAllByText(/mark irrelevant/i)).toHaveLength(1);

    // Test 16 — the label is SCOPED to off-campaign rows only. The badge lives
    // inside the off-campaign card and is ABSENT from the on-campaign card, so
    // an attached post is never mislabeled as unpaid.
    const personalCardBtn = screen
      .getByText("@tt_solo")
      .closest("button") as HTMLButtonElement;
    expect(
      within(personalCardBtn).getByText("Not on your UGC deal, not counted for pay"),
    ).toBeInTheDocument();
    expect(
      within(brandCard).queryByText("Not on your UGC deal, not counted for pay"),
    ).toBeNull();
  });
});

// ─── CREATOR irrelevant family (creatorIrrelevantUrl) ────────────────────────

describe("ManualMatchPanel — creator Mark Irrelevant family", () => {
  /**
   * Creator-family payloads with actor stamps: the matched group's IG post
   * carries a BRAND mark (undo locked for the creator), the unmatched
   * TikTok post carries the creator's OWN mark (undo enabled).
   */
  function installCreatorIrrelevantFetch() {
    const matched = matchedPayload();
    matched.items[0].platformPosts = matched.items[0].platformPosts.map((p) =>
      p.platformPostId === "pp-ig"
        ? { ...p, markedIrrelevant: true, markedIrrelevantBy: "BRAND" }
        : p,
    );
    const unmatched = unmatchedPayload();
    unmatched.items = unmatched.items.map((p) =>
      p.id === "up-tt"
        ? { ...p, markedIrrelevant: true, markedIrrelevantBy: "CREATOR" }
        : p,
    );
    const patches: Array<{ url: string; body: unknown }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const ok = (payload: unknown) =>
          new Response(JSON.stringify(payload), { status: 200 });
        if (init?.method === "PATCH" && url.includes("/irrelevant")) {
          patches.push({ url, body: JSON.parse(String(init.body)) });
          return ok({ success: true });
        }
        if (url.startsWith("/api/unified-videos/unmatched")) return ok(unmatched);
        if (url.startsWith("/api/unified-videos?")) return ok(matched);
        return ok({ error: "unexpected" });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, patches };
  }

  function renderCreatorPanel() {
    return render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        creatorIrrelevantUrl={(postId) => `/api/posts/${postId}/irrelevant`}
        onClose={noop}
        onMatched={noop}
      />,
    );
  }

  it("marks a post via PATCH { irrelevant: true } on the creator route", async () => {
    const { patches } = installCreatorIrrelevantFetch();
    renderCreatorPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    // The unmarked TikTok version offers "Mark Irrelevant"; clicking PATCHes.
    const marks = screen.getAllByText(/^mark irrelevant$/i);
    expect(marks.length).toBeGreaterThan(0);
    fireEvent.click(marks[0]);
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0].url).toBe("/api/posts/pp-tt/irrelevant");
    expect(patches[0].body).toEqual({ irrelevant: true });
  });

  it("attributes a BRAND mark and DISABLES its undo for the creator", async () => {
    installCreatorIrrelevantFetch();
    renderCreatorPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    // The badge says whose call it was (group header + the post card).
    expect(screen.getAllByText(/by your brand/i).length).toBeGreaterThan(0);
    // The brand-marked post's undo is visible but inert (server 403s it too).
    const undo = screen
      .getByText(/undo irrelevant/i)
      .closest("button") as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    expect(undo.title).toBe("Your brand marked this video; ask them to undo it.");
  });

  it("lets the creator undo their OWN mark via PATCH { irrelevant: false }", async () => {
    const { patches } = installCreatorIrrelevantFetch();
    renderCreatorPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@tt_solo")).toBeInTheDocument();
    });
    // The creator's own mark: attributed "by you", undo ENABLED.
    expect(screen.getByText(/by you$/i)).toBeInTheDocument();
    const undo = screen
      .getByText(/undo irrelevant/i)
      .closest("button") as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    fireEvent.click(undo);
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0].url).toBe("/api/posts/up-tt/irrelevant");
    expect(patches[0].body).toEqual({ irrelevant: false });
  });
});

// ─── Click-to-edit pay pill ──────────────────────────────────────────────────

describe("ManualMatchPanel — click-to-edit pay pill (creator family)", () => {
  /**
   * Stateful fetch: the earnings endpoint reflects the last override PATCH
   * (the silent reconcile reload must not wipe the saved state), and every
   * PATCH to the creator override route is recorded.
   */
  function installOverrideFetch(opts: { startOverridden?: boolean } = {}) {
    let overridden = opts.startOverridden === true;
    let overrideAmount = 150;
    const patches: Array<{ url: string; body: unknown }> = [];
    const earnings = () => {
      const base = earningsPayload();
      if (!overridden) return base;
      return {
        ...base,
        totalEarnings: overrideAmount + 25,
        videos: base.videos.map((v) =>
          v.earningId === "uv-1"
            ? {
                ...v,
                hasOverride: true,
                attributedBonus: 0,
                attributedTotal: overrideAmount,
              }
            : v,
        ),
      };
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const ok = (payload: unknown) =>
          new Response(JSON.stringify(payload), { status: 200 });
        if (init?.method === "PATCH" && url === "/api/finances/post-payment") {
          const body = JSON.parse(String(init.body)) as {
            paymentOverride: number | null;
          };
          patches.push({ url, body });
          overridden = body.paymentOverride !== null;
          if (body.paymentOverride !== null) overrideAmount = body.paymentOverride;
          return ok({ success: true, updatedRows: 2 });
        }
        if (url.startsWith("/api/unified-videos/unmatched")) {
          return ok(unmatchedPayload());
        }
        if (url.startsWith("/api/unified-videos?")) return ok(matchedPayload());
        if (url === `/api/campaigns/${CAMPAIGN_ID}/videos/earnings`) {
          return ok(earnings());
        }
        return ok({ error: "unexpected" });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, patches };
  }

  function renderPanel() {
    return render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
  }

  it("click → inline input → Enter PATCHes the creator override route and shows Custom", async () => {
    const { patches } = installOverrideFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("$100.00")).toBeInTheDocument();
    });

    // The group's chip is a click-to-edit button.
    fireEvent.click(screen.getByText("$100.00"));
    const input = screen.getByLabelText("Custom pay amount") as HTMLInputElement;
    expect(input.value).toBe("100.00");
    fireEvent.change(input, { target: { value: "150" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    // earningId addresses the UnifiedVideo group; the route propagates.
    expect(patches[0].body).toEqual({ earningId: "uv-1", paymentOverride: 150 });
    // Optimistic + reconciled: the new amount and the Custom badge render.
    await waitFor(() => {
      expect(screen.getByText("$150.00")).toBeInTheDocument();
    });
    expect(screen.getByText("Custom")).toBeInTheDocument();
    expect(state.toast.success).toHaveBeenCalled();
  });

  it("the Custom badge's reset control clears the override (paymentOverride: null)", async () => {
    const { patches } = installOverrideFetch({ startOverridden: true });
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("Custom")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Reset to standard pay"));
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0].body).toEqual({ earningId: "uv-1", paymentOverride: null });
    // Deferred to the reconcile reload: the canonical (standard) amount and
    // no Custom badge once the silent refetch lands.
    await waitFor(() => {
      expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    });
    expect(screen.getByText("$100.00")).toBeInTheDocument();
  });

  it("rejects invalid input with a toast and NO request; Escape cancels silently", async () => {
    const { patches } = installOverrideFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("$100.00")).toBeInTheDocument();
    });

    // Invalid (negative) → toast.error, no PATCH.
    fireEvent.click(screen.getByText("$100.00"));
    const input = screen.getByLabelText("Custom pay amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "-5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state.toast.error).toHaveBeenCalledWith(
      "Enter a valid amount of $0.00 or more",
    );
    expect(patches).toHaveLength(0);

    // Escape → editor closes, nothing sent.
    fireEvent.click(screen.getByText("$100.00"));
    const input2 = screen.getByLabelText("Custom pay amount") as HTMLInputElement;
    fireEvent.keyDown(input2, { key: "Escape" });
    expect(screen.queryByLabelText("Custom pay amount")).not.toBeInTheDocument();
    expect(patches).toHaveLength(0);
  });

  it("zeroed (irrelevant) chips are NOT editable", async () => {
    installOverrideFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("$100.00")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("$0.00")).toBeInTheDocument();
    });
    // The flagged post's dimmed $0.00 is a plain span, not a button.
    expect(screen.getByText("$0.00").closest("button")).toBeNull();
  });
});

describe("brandMatchPanelEndpoints — override family mapping", () => {
  it("addresses the brand override route by post id with { override }", async () => {
    const { brandMatchPanelEndpoints } = await import(
      "@/components/brand/BrandVideoMatchingSection"
    );
    const endpoints = brandMatchPanelEndpoints("creator-9");
    const req = endpoints.overrideRequest!(
      { earningId: "uv-1", postId: "pp-7" },
      12.5,
    );
    expect(req).toEqual({
      url: "/api/brand/posts/pp-7/override",
      body: { override: 12.5 },
    });
    // No addressable post → no request (fail closed).
    expect(
      endpoints.overrideRequest!({ earningId: "uv-1", postId: null }, 1),
    ).toBeNull();
  });
});

// ─── Shared sort control ─────────────────────────────────────────────────────

describe("ManualMatchPanel — shared sort across both lists", () => {
  function installSortFetch() {
    const unmatched = unmatchedPayload();
    // Two IG posts: newer with FEWER views, older with MORE views — so
    // most-recent and most-views produce opposite orders.
    unmatched.items = [
      ...unmatched.items,
      {
        id: "up-ig-old",
        platform: "INSTAGRAM",
        username: "ig_old_viral",
        caption: "old but viral",
        mediaUrl: null,
        viewCount: 9_999,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-01T00:00:00.000Z",
        hashStatus: "hashed",
      },
    ];
    unmatched.total = 3;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (payload: unknown) =>
        new Response(JSON.stringify(payload), { status: 200 });
      if (url.startsWith("/api/unified-videos/unmatched")) return ok(unmatched);
      if (url.startsWith("/api/unified-videos?")) return ok(matchedPayload());
      return ok({ error: "unexpected" });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("re-orders the unmatched columns when the sort changes", async () => {
    installSortFetch();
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
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_solo")).toBeInTheDocument();
    });

    const order = () => {
      const names = screen
        .getAllByText(/@ig_solo|@ig_old_viral/)
        .map((el) => el.textContent);
      return names;
    };
    // Default: most recent first.
    expect(order()).toEqual(["@ig_solo", "@ig_old_viral"]);

    // Flip to most views — the older viral post leads.
    fireEvent.change(screen.getByLabelText("Sort unmatched videos"), {
      target: { value: "most-views" },
    });
    expect(order()).toEqual(["@ig_old_viral", "@ig_solo"]);
  });
});

// ── Thumbnail click-throughs to the live post ────────────────────────────────

describe("ManualMatchPanel — thumbnails click through to the video", () => {
  const IG_PERMALINK = "https://www.instagram.com/reel/DAbCd123xYz/";

  /**
   * Payloads carrying the click-through fields the serializers now send:
   * the matched group's IG post has a stored permalink, its TikTok post
   * constructs from externalPostId + handle; the unmatched IG post has a
   * permalink, the unmatched TikTok post is UNRESOLVABLE (no permalink, no
   * external id) and must stay a non-link.
   */
  function installClickthroughFetch() {
    const matched = matchedPayload();
    matched.items[0].platformPosts = matched.items[0].platformPosts.map((p) =>
      p.platformPostId === "pp-ig"
        ? { ...p, permalinkUrl: IG_PERMALINK, externalPostId: "18354684430209500" }
        : { ...p, permalinkUrl: null, externalPostId: "7300000001" },
    );
    const unmatched = unmatchedPayload();
    unmatched.items = unmatched.items.map((p) =>
      p.id === "up-ig"
        ? { ...p, permalinkUrl: IG_PERMALINK, externalPostId: "18354684430209500" }
        : p, // up-tt: no permalink, no externalPostId → unresolvable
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

  function renderPanel() {
    return render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
  }

  it("matched cards: permalink-first anchor, new tab, constructed TikTok fallback", async () => {
    installClickthroughFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });

    // IG version: the stored permalink wins (numeric Graph id can't construct).
    const igLink = screen.getByRole("link", {
      name: "Open this post on Instagram",
    });
    expect(igLink).toHaveAttribute("href", IG_PERMALINK);
    expect(igLink).toHaveAttribute("target", "_blank");
    expect(igLink).toHaveAttribute("rel", "noopener noreferrer");

    // TikTok version: no permalink → constructed from external id + handle.
    const ttLink = screen.getByRole("link", {
      name: "Open this post on TikTok",
    });
    expect(ttLink).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@tt_user/video/7300000001",
    );
    expect(ttLink).toHaveAttribute("target", "_blank");
  });

  it("unmatched cards: anchor on resolvable posts, NON-LINK when nothing resolves", async () => {
    installClickthroughFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_solo")).toBeInTheDocument();
    });

    // The IG post (stored permalink) gets the anchor…
    const igLink = screen.getByRole("link", {
      name: "Open this post on Instagram",
    });
    expect(igLink).toHaveAttribute("href", IG_PERMALINK);
    expect(igLink).toHaveAttribute("target", "_blank");
    // …the TikTok post (no permalink, no external id) renders NO link at all
    // — never a dead one.
    expect(
      screen.queryByRole("link", { name: "Open this post on TikTok" }),
    ).toBeNull();
  });

  it("clicking the thumbnail anchor does NOT toggle selection (stopPropagation pin)", async () => {
    installClickthroughFetch();
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("@ig_user")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("@ig_solo")).toBeInTheDocument();
    });

    // Clicking the IG card's thumbnail link must NOT start a match draft.
    fireEvent.click(
      screen.getByRole("link", { name: "Open this post on Instagram" }),
    );
    expect(screen.queryByText("Selecting...")).toBeNull();

    // The REST of the card is still the selection target.
    fireEvent.click(
      screen.getByText("@ig_solo").closest("button") as HTMLButtonElement,
    );
    expect(screen.getByText("Selecting...")).toBeInTheDocument();
  });
});

// ── Silent reload must not wipe earnings (Bugbot, PR #343 round 2) ──────────

describe("silent reload keeps stale earnings on a failed earnings fetch", () => {
  it("refreshToken reload with a failing earnings endpoint keeps the payout chips", async () => {
    const matched = { items: [] };
    // Videos on two platforms: zero videos shows no payout row at all (F1).
    const unmatchedPost = (id: string, platform: string) => ({
      id,
      platform,
      username: `${platform.toLowerCase()}_user`,
      caption: id,
      mediaUrl: null,
      viewCount: 1,
      likeCount: 0,
      commentCount: 0,
      postedAt: "2026-01-01T00:00:00.000Z",
      hashStatus: "hashed",
    });
    const unmatched = {
      items: [unmatchedPost("p-ig", "INSTAGRAM"), unmatchedPost("p-tt", "TIKTOK")],
    };
    const earnings = {
      videos: [
        {
          earningId: "uv-1",
          unifiedVideoId: "uv-1",
          platforms: [{ postId: "pp-1" }],
          excluded: false,
          markedIrrelevant: false,
          attributedBonus: 0,
          attributedTotal: 42,
        },
      ],
      totalEarnings: 42,
    };
    let earningsCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("earnings")) {
          earningsCalls += 1;
          // First load succeeds; the silent reload's earnings fetch fails.
          if (earningsCalls > 1) return new Response("oops", { status: 500 });
          return new Response(JSON.stringify(earnings), { status: 200 });
        }
        if (String(url).includes("unmatched")) {
          return new Response(JSON.stringify(unmatched), { status: 200 });
        }
        return new Response(JSON.stringify(matched), { status: 200 });
      }),
    );

    const { rerender } = render(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={() => {}}
        onMatched={() => {}}
        refreshToken={0}
      />,
    );
    // Initial load lands the money UI.
    expect(await screen.findByText(/\$42/)).toBeInTheDocument();

    // External refresh (Sync & Refresh) — earnings fetch now fails.
    rerender(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={() => {}}
        onMatched={() => {}}
        refreshToken={1}
      />,
    );
    await waitFor(() => expect(earningsCalls).toBeGreaterThan(1));
    // The stale money stays — never wiped by the failed silent reload.
    expect(screen.getByText(/\$42/)).toBeInTheDocument();
  });
});

/**
 * Matched-videos pagination — owner report 2026-07-17: "I told you to
 * implement a load limit on the matched videos section on the campaign page.
 * Why is this not done?" (the dropped half of the #872 Scheduled Posts
 * pagination task). Same 5-per-page client-side slice, same
 * ScheduledPostsPagination control, and the "Matched (N)" tab label keeps
 * reading the TOTAL — never the current page's count.
 */
describe("ManualMatchPanel — matched-videos pagination (5 per page)", () => {
  /**
   * N synthetic 2-platform matched groups. The panel's "most-recent"/"oldest"
   * sorts key off matchGroupOldestPostedAt() — the MIN `postedAt` across a
   * group's platformPosts (lib/matching/sort.ts) — NOT `createdAt`. Group i's
   * posts get a postedAt that DECREASES as i increases, so group 0 is newest
   * and group (n-1) is oldest: "most-recent" (default) renders 0,1,2…
   * ascending by index, "oldest" renders (n-1)…0 descending.
   */
  function matchedGroupsPayload(n: number) {
    const items = Array.from({ length: n }, (_, i) => {
      const postedAt = new Date(2026, 0, n - i, 12, 0, 0).toISOString();
      return {
        id: `uv-${i}`,
        label: null,
        videoId: null,
        createdAt: postedAt,
        platformPosts: [
          {
            linkId: `lk-ig-${i}`,
            platformPostId: `pp-ig-${i}`,
            platform: "INSTAGRAM",
            username: `ig_user_${i}`,
            caption: `caption ${i}`,
            mediaUrl: null,
            viewCount: 100 + i,
            likeCount: 1,
            commentCount: 0,
            postedAt,
            manualOverride: false,
          },
          {
            linkId: `lk-tt-${i}`,
            platformPostId: `pp-tt-${i}`,
            platform: "TIKTOK",
            username: `tt_user_${i}`,
            caption: `caption ${i}`,
            mediaUrl: null,
            viewCount: 200 + i,
            likeCount: 2,
            commentCount: 1,
            postedAt,
            manualOverride: false,
          },
        ],
        aggregated: {
          totalViews: 300 + 2 * i,
          totalLikes: 3,
          totalComments: 1,
          platformCount: 2,
          postCount: 2,
        },
      };
    });
    return { items, total: n, page: 1, limit: 50 };
  }

  function installMatchedFetch(n: number) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (payload: unknown) =>
        new Response(JSON.stringify(payload), { status: 200 });
      if (url.startsWith("/api/unified-videos/unmatched")) {
        return ok({ items: [], total: 0, page: 1, limit: 100 });
      }
      if (url.startsWith("/api/unified-videos?")) {
        return ok(matchedGroupsPayload(n));
      }
      return ok({ error: "unexpected" });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("empty list: no matched groups and no videos → the one empty line, no tabs, no pagination controls", async () => {
    installMatchedFetch(0);
    render(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();
    expect(screen.queryByText(/^Matched \(/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Matched videos pagination" }),
    ).not.toBeInTheDocument();
  });

  it("exactly-page-size list (5 groups): all 5 render, NO pagination controls (pageCount === 1)", async () => {
    installMatchedFetch(5);
    render(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
    // Tab label shows the TOTAL.
    expect(await screen.findByText("Matched (5)")).toBeInTheDocument();
    for (let i = 0; i < 5; i++) {
      expect(await screen.findByText(`@ig_user_${i}`)).toBeInTheDocument();
    }
    expect(
      screen.queryByRole("navigation", { name: "Matched videos pagination" }),
    ).not.toBeInTheDocument();
  });

  it(">page-size list (12 groups): page 1 shows the FIRST 5, total badge stays 12, controls render and page", async () => {
    installMatchedFetch(12);
    render(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
    // Total badge reads the TOTAL (12), never the page slice (5).
    expect(await screen.findByText("Matched (12)")).toBeInTheDocument();

    // Sorted "most-recent" (default) → group 0 has the newest createdAt, so
    // page 1 is groups 0-4.
    for (let i = 0; i < 5; i++) {
      expect(screen.getByText(`@ig_user_${i}`)).toBeInTheDocument();
    }
    for (let i = 5; i < 12; i++) {
      expect(screen.queryByText(`@ig_user_${i}`)).not.toBeInTheDocument();
    }

    const nav = screen.getByRole("navigation", {
      name: "Matched videos pagination",
    });
    // 3 pages (ceil(12/5)): Prev disabled on page 1, page-2 button present.
    expect(within(nav).getByLabelText("Previous page")).toBeDisabled();
    expect(within(nav).getByLabelText("Next page")).not.toBeDisabled();
    const page2Button = within(nav).getByRole("button", { name: "2" });

    fireEvent.click(page2Button);

    // Page 2 shows groups 5-9; page 1's groups are gone; total badge unchanged.
    await waitFor(() => {
      expect(screen.getByText("@ig_user_5")).toBeInTheDocument();
    });
    for (let i = 0; i < 5; i++) {
      expect(screen.queryByText(`@ig_user_${i}`)).not.toBeInTheDocument();
    }
    for (let i = 5; i < 10; i++) {
      expect(screen.getByText(`@ig_user_${i}`)).toBeInTheDocument();
    }
    expect(screen.getByText("Matched (12)")).toBeInTheDocument();

    // Page 3 (last, partial — 2 groups: 10, 11).
    fireEvent.click(within(nav).getByRole("button", { name: "3" }));
    await waitFor(() => {
      expect(screen.getByText("@ig_user_10")).toBeInTheDocument();
    });
    expect(screen.getByText("@ig_user_11")).toBeInTheDocument();
    expect(within(nav).getByLabelText("Next page")).toBeDisabled();
  });

  it("re-sorting resets back to page 1", async () => {
    installMatchedFetch(12);
    render(
      <ManualMatchPanel
        open
        variant="inline"
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );
    await screen.findByText("Matched (12)");
    const nav = screen.getByRole("navigation", {
      name: "Matched videos pagination",
    });
    fireEvent.click(within(nav).getByRole("button", { name: "2" }));
    await waitFor(() =>
      expect(screen.getByText("@ig_user_5")).toBeInTheDocument(),
    );

    // Flip the sort — the page must NOT stay stranded on a stale page 2.
    fireEvent.change(screen.getByLabelText("Sort matched videos"), {
      target: { value: "oldest" },
    });

    await waitFor(() => {
      // "oldest" reverses the order — group 11 (oldest createdAt) is now
      // first, so page 1 shows groups 11 down to 7.
      expect(screen.getByText("@ig_user_11")).toBeInTheDocument();
    });
  });
});

/**
 * WIRING GUARD for lib/format-views.ts on a LIVE per-post surface.
 *
 * lib/__tests__/format-views.test.ts proves the FUNCTION returns a dash for a
 * missing reading. It cannot prove any screen calls it. The only test that did
 * was colocated with components/campaigns/UnifiedVideoCard.tsx and died with it
 * (PR #1516), so this replaces it on a surface that is still mounted.
 *
 * WHY IT MATTERS: 269 live campaigns price on views. A Facebook post that never
 * received a provider reading stores viewCount 0 (Int @default(0), no null
 * state). Rendered as a literal "0 views" it tells a brand the creator earned
 * nothing on a video nobody ever measured. That defect shipped once already and
 * was fixed in PR #1483.
 */
describe("ManualMatchPanel — missing view reading renders a dash, never a 0", () => {
  it("shows '— views' on a Facebook post with no reading", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const ok = (payload: unknown) =>
          new Response(JSON.stringify(payload), { status: 200 });
        if (url.startsWith("/api/unified-videos/unmatched")) {
          return ok({ items: [], total: 0, page: 1, limit: 100 });
        }
        if (url.startsWith("/api/unified-videos?")) {
          return ok({
            items: [
              {
                id: "uv-fb",
                label: null,
                videoId: null,
                createdAt: "2026-01-02T00:00:00.000Z",
                platformPosts: [
                  {
                    linkId: "lk-fb",
                    platformPostId: "pp-fb",
                    platform: "FACEBOOK",
                    username: "fb_user",
                    caption: null,
                    mediaUrl: null,
                    // Never measured: the write guard left the default in place.
                    viewCount: 0,
                    likeCount: 3,
                    commentCount: 1,
                    postedAt: "2026-01-01T00:00:00.000Z",
                    manualOverride: false,
                  },
                ],
                aggregated: {
                  totalViews: 0,
                  totalLikes: 3,
                  totalComments: 1,
                  platformCount: 1,
                  postCount: 1,
                },
              },
            ],
            total: 1,
            page: 1,
            limit: 50,
          });
        }
        return ok({ error: "unexpected" });
      }),
    );

    render(
      <ManualMatchPanel
        open
        endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
        onClose={noop}
        onMatched={noop}
      />,
    );

    const card = await screen.findByText("@fb_user");
    const readout = card.closest("div")!.parentElement!;
    expect(readout).toHaveTextContent(`${NO_VIEW_READING} views`);
    expect(readout).not.toHaveTextContent("0 views");
  });
});

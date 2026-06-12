// @vitest-environment jsdom
/**
 * Component tests for BrandMatchingLibrary — the brand creator-detail page's
 * INLINE matching library (the page's Videos card mounts it directly; it is
 * the whole Videos surface). It mounts the shared ManualMatchPanel
 * (variant="inline") against the brand-scoped
 * /api/brand/creators/[id]/matching family.
 *
 * This replaced the old "Video Matching" summary card + "Manage Matching"
 * slideout, so the suite pins:
 *  - INLINE rendering: the library loads its lists immediately on mount — no
 *    trigger button, no slideout chrome, no card shell or heading of its own
 *    (the page's Videos card provides the one and only shell + header);
 *  - the brand endpoint family drives the lists (never the creator-side
 *    /api/unified-videos);
 *  - the per-post unmatch round-trip: confirm → DELETE to the brand
 *    removeLink URL → onChanged fires (so the page refreshes earnings);
 *  - canonical payout chips + total from the brand earnings route, and the
 *    click-to-edit pay pill PATCHing the brand override route;
 *  - building a manual match in the Unmatched tab: two cards → submit →
 *    POST to the brand create URL with BOTH post ids (one group, never
 *    pairwise links);
 *  - Mark Irrelevant wiring (brand POST/DELETE family) on matched and
 *    unmatched cards, including the add-to-group picker gates;
 *  - read-only impersonation: every mutating control is hidden while the
 *    lists stay reviewable;
 *  - refreshToken: a bump from the host (the page's matchVersion) silently
 *    reloads the lists.
 *
 * framer-motion is mocked to plain elements; useImpersonation and useToast
 * are mocked module-level (the real ones need app-shell providers).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  readOnly: false,
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

// framer-motion → plain elements (motion.* are passthrough tags, cached per
// tag so re-renders never remount subtrees).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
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

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: state.readOnly, viewingName: null }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

import { BrandMatchingLibrary } from "@/components/brand/BrandVideoMatchingSection";

const CREATOR_ID = "creator-1";
const BASE = `/api/brand/creators/${CREATOR_ID}/matching`;

/** One matched IG+TikTok group as the brand matched-groups route returns it. */
function matchedPayload(opts: { flagIg?: boolean } = {}) {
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
            // Group-side flag: a flagged member disowns the WHOLE group for
            // new additions (the link route 400s; the panel hides the slots).
            markedIrrelevant: opts.flagIg === true,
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

/** Two unmatched posts (one IG, one TikTok) for the builder columns —
 *  `addFacebook` appends an unmatched FACEBOOK post (the 4th column). */
function unmatchedPayload(
  opts: { flagTikTok?: boolean; addFacebook?: boolean } = {},
) {
  const items = [
    {
      id: "up-ig",
      platform: "INSTAGRAM",
      username: "ig_user",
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
      username: "tt_user",
      caption: "solo tt",
      mediaUrl: null,
      viewCount: 22,
      likeCount: 0,
      commentCount: 0,
      postedAt: "2026-01-03T00:01:00.000Z",
      hashStatus: "pending",
      // "Mark Irrelevant": flagged posts stay listed (muted + badge + Undo)
      // but can't be selected into a NEW manual match.
      markedIrrelevant: opts.flagTikTok === true,
    },
    ...(opts.addFacebook
      ? [
          {
            id: "up-fb",
            platform: "FACEBOOK",
            username: "fb_user",
            caption: "solo fb",
            mediaUrl: null,
            viewCount: 33,
            likeCount: 0,
            commentCount: 0,
            postedAt: "2026-01-03T00:02:00.000Z",
            hashStatus: "hashed",
          },
        ]
      : []),
  ];
  return { items, total: items.length, page: 1, limit: 50 };
}

/** One clean unmatched FACEBOOK post for the matched-tab placeholder picker. */
function facebookPickerPayload() {
  return {
    items: [
      {
        id: "up-fb-ok",
        platform: "FACEBOOK",
        username: "fb_ok",
        caption: "clean fb",
        mediaUrl: null,
        viewCount: 55,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-04T00:02:00.000Z",
        hashStatus: "hashed",
        markedIrrelevant: false,
      },
    ],
    total: 1,
    page: 1,
    limit: 100,
  };
}

/** Two unmatched YOUTUBE posts for the matched-tab placeholder picker —
 *  one flagged irrelevant, one clean (the platform-filtered unmatched URL). */
function youtubePickerPayload() {
  return {
    items: [
      {
        id: "up-yt-flagged",
        platform: "YOUTUBE",
        username: "yt_flagged",
        caption: "flagged yt",
        mediaUrl: null,
        viewCount: 33,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-04T00:00:00.000Z",
        hashStatus: "hashed",
        // Flagged posts stay LISTED in the picker but are muted+unselectable
        // (the add-link route 400s them server-side too).
        markedIrrelevant: true,
      },
      {
        id: "up-yt-ok",
        platform: "YOUTUBE",
        username: "yt_ok",
        caption: "clean yt",
        mediaUrl: null,
        viewCount: 44,
        likeCount: 0,
        commentCount: 0,
        postedAt: "2026-01-04T00:01:00.000Z",
        hashStatus: "hashed",
        markedIrrelevant: false,
      },
    ],
    total: 2,
    page: 1,
    limit: 100,
  };
}

/**
 * Canonical earnings breakdown for the fixtures (the same payload the brand
 * Video Ledger reads from GET /api/brand/creators/[id]/videos): the IG+TT
 * group pays $40, the standalone posts $25 and $10. Total $75.
 */
function brandEarningsPayload() {
  return {
    videos: [
      {
        earningId: "uv-1",
        unifiedVideoId: "uv-1",
        platforms: [{ postId: "pp-tt" }, { postId: "pp-ig" }],
        excluded: false,
        markedIrrelevant: false,
        attributedBonus: 15,
        attributedTotal: 40,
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
        markedIrrelevant: false,
        attributedBonus: 0,
        attributedTotal: 10,
      },
    ],
    totalEarnings: 75,
  };
}

/** URL-routed fetch mock covering the whole brand matching family. */
function installFetch(
  opts: {
    flagTikTokUnmatched?: boolean;
    flagIgMatched?: boolean;
    addFacebookUnmatched?: boolean;
  } = {},
) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });

    const ok = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status });

    if (method === "GET" && url.startsWith(`${BASE}?`)) {
      return ok(matchedPayload({ flagIg: opts.flagIgMatched }));
    }
    // The panel's canonical earnings source on the brand side — the SAME
    // breakdown route the Video Ledger consumes.
    if (
      method === "GET" &&
      url === `/api/brand/creators/${CREATOR_ID}/videos`
    ) {
      return ok(brandEarningsPayload());
    }
    // The placeholder pickers' platform-filtered unmatched lists — must be
    // routed BEFORE the generic unmatched URL (same path, extra param).
    if (
      method === "GET" &&
      url.startsWith(`${BASE}/unmatched`) &&
      url.includes("platform=YOUTUBE")
    ) {
      return ok(youtubePickerPayload());
    }
    if (
      method === "GET" &&
      url.startsWith(`${BASE}/unmatched`) &&
      url.includes("platform=FACEBOOK")
    ) {
      return ok(facebookPickerPayload());
    }
    if (method === "GET" && url.startsWith(`${BASE}/unmatched`)) {
      return ok(
        unmatchedPayload({
          flagTikTok: opts.flagTikTokUnmatched,
          addFacebook: opts.addFacebookUnmatched,
        }),
      );
    }
    if (method === "POST" && url === `${BASE}/create`) {
      return ok({ id: "uv-new" }, 201);
    }
    if (method === "POST" && url === `${BASE}/uv-1/link`) {
      return ok({ id: "lk-new" }, 201);
    }
    if (method === "DELETE" && url.startsWith(`${BASE}/uv-1/link/`)) {
      return ok({ deleted: true, groupRemoved: true });
    }
    // The brand-only "Mark Irrelevant" toggle (POST flags / DELETE undoes).
    if (
      (method === "POST" || method === "DELETE") &&
      /\/api\/brand\/posts\/[^/]+\/irrelevant$/.test(url)
    ) {
      return ok({ success: true });
    }
    // The brand pay-pill override route (group-propagated server-side).
    if (
      method === "PATCH" &&
      /\/api\/brand\/posts\/[^/]+\/override$/.test(url)
    ) {
      return ok({ success: true });
    }
    return ok({ error: "unexpected" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

function renderLibrary(
  props: {
    onChanged?: () => void;
    refreshToken?: number;
  } = {},
) {
  return render(<BrandMatchingLibrary creatorId={CREATOR_ID} {...props} />);
}

/** The library loads its lists on MOUNT — wait for the matched groups. */
async function awaitLoaded() {
  await waitFor(() => {
    expect(screen.getByText("@ig_user")).toBeInTheDocument();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.readOnly = false;
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("BrandMatchingLibrary — inline rendering (slideout is GONE)", () => {
  it("mounts the full panel inline on render: no trigger button, no slideout chrome, no card shell", async () => {
    installFetch();
    renderLibrary();
    await awaitLoaded();

    // The old summary-card affordances are gone.
    expect(
      screen.queryByRole("button", { name: /manage matching/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /view matches/i }),
    ).not.toBeInTheDocument();
    // No slideout chrome (the SlideoutPanel's title heading).
    expect(screen.queryByText("Match Videos")).not.toBeInTheDocument();

    // No heading of its own either — the page's Videos card header is the
    // one and only header; the panel's tabs render directly.
    expect(
      screen.queryByRole("heading", { name: /matching library/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /matched \(1\)/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /unmatched \(2\)/i }),
    ).toBeInTheDocument();

    // No card shell of its OWN around the section — the page's Videos card
    // is the shell. (The panel's individual group cards deeper down are
    // GlassCards by design; the pin is that the section root isn't one.)
    expect(
      screen.getByRole("region", { name: "Matching library" }).closest(
        ".surface-card",
      ),
    ).toBeNull();
  });

  it("fetches the BRAND endpoint family on mount (never the creator-side family)", async () => {
    const { calls } = installFetch();
    renderLibrary();
    await awaitLoaded();

    const urls = calls.map((c) => c.url);
    expect(urls).toContain(`${BASE}?limit=50`);
    expect(urls).toContain(`${BASE}/unmatched?limit=100`);
    // Canonical money rides the brand Video Ledger route.
    expect(urls).toContain(`/api/brand/creators/${CREATOR_ID}/videos`);
    expect(urls.some((u) => u.startsWith("/api/unified-videos"))).toBe(false);
  });

  it("a refreshToken bump from the host silently reloads the lists", async () => {
    const { fetchMock } = installFetch();
    const { rerender } = render(
      <BrandMatchingLibrary creatorId={CREATOR_ID} refreshToken={0} />,
    );
    await awaitLoaded();
    const callsBefore = fetchMock.mock.calls.length;

    rerender(<BrandMatchingLibrary creatorId={CREATOR_ID} refreshToken={1} />);

    // The matched + unmatched + earnings trio refetches.
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(
        callsBefore + 3,
      );
    });
    // Still inline, still loaded — no spinner collapse.
    expect(screen.getByText("@ig_user")).toBeInTheDocument();
  });
});

describe("BrandMatchingLibrary — matched groups", () => {
  it("renders the creator's matched groups from the brand endpoints", async () => {
    installFetch();
    renderLibrary();
    await awaitLoaded();

    expect(screen.getByText(/matched on 2 platforms/i)).toBeInTheDocument();
    expect(screen.getByText("@tt_user")).toBeInTheDocument();
  });

  it("unmatches one post via DELETE to the brand removeLink URL and fires onChanged", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    renderLibrary({ onChanged });
    await awaitLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: /remove INSTAGRAM post from match/i }),
    );

    await waitFor(() => {
      expect(
        calls.some(
          (c) => c.method === "DELETE" && c.url === `${BASE}/uv-1/link/lk-ig`,
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it("shows the creator total and per-card payout chips from the brand earnings route", async () => {
    installFetch();
    renderLibrary();
    await awaitLoaded();

    // Header total — the same number the Video Ledger and pay cycle show.
    expect(screen.getByText("Total payout")).toBeInTheDocument();
    expect(screen.getByText("$75.00")).toBeInTheDocument();
    // The group's chip (paid once, on its best platform).
    expect(screen.getByText("$40.00")).toBeInTheDocument();
  });

  it("the click-to-edit pay pill PATCHes the brand override route (group-addressed by post id)", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    renderLibrary({ onChanged });
    await awaitLoaded();

    // The group's $40.00 chip is a click-to-edit button on the brand family.
    fireEvent.click(screen.getByRole("button", { name: "$40.00" }));
    const input = await screen.findByLabelText("Custom pay amount");
    fireEvent.change(input, { target: { value: "55" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      const patch = calls.find((c) => c.method === "PATCH");
      expect(patch).toBeTruthy();
      // platforms[0] of the group is pp-tt — any member post id addresses
      // the whole group (the route propagates server-side).
      expect(patch!.url).toBe("/api/brand/posts/pp-tt/override");
      expect(patch!.body).toEqual({ override: 55 });
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalled();
    });
  });
});

describe("BrandMatchingLibrary — manual match builder", () => {
  it("builds a manual match and POSTs BOTH post ids to the brand create URL", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    renderLibrary({ onChanged });
    await awaitLoaded();

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo ig")).toBeInTheDocument();
    });

    // Select one card per platform, then submit the single pending match.
    fireEvent.click(screen.getByText("solo ig"));
    fireEvent.click(screen.getByText("solo tt"));
    fireEvent.click(screen.getByRole("button", { name: /match 1 group/i }));

    await waitFor(() => {
      const create = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/create`,
      );
      expect(create).toBeTruthy();
      expect(create!.body).toEqual({
        platformPostIds: expect.arrayContaining(["up-ig", "up-tt"]),
      });
    });
  });
});

describe("BrandMatchingLibrary — read-only impersonation", () => {
  it("hides every mutating control while keeping the lists reviewable", async () => {
    state.readOnly = true;
    installFetch();
    renderLibrary();
    await awaitLoaded();

    // The standalone read-only hint renders above the panel.
    expect(
      screen.getByText(/read-only while a view-as session is live/i),
    ).toBeInTheDocument();

    // Matched tab: no per-post remove controls, no placeholder add-slots,
    // no Mark Irrelevant.
    expect(
      screen.queryByRole("button", { name: /remove .* post from match/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/add youtube/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/mark irrelevant/i)).not.toBeInTheDocument();

    // Unmatched tab: cards inert, no Match submit.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo ig")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /match \d+ group/i }),
    ).not.toBeInTheDocument();
    const igCard = screen.getByText("solo ig").closest("button");
    expect(igCard).toHaveProperty("disabled", true);
  });
});

describe("BrandMatchingLibrary — Mark Irrelevant (panel cards)", () => {
  it("matched-group cards expose a red Mark Irrelevant control that POSTs", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    renderLibrary({ onChanged });
    await awaitLoaded();

    // One toggle per post card in the group (IG + TT).
    const toggles = screen.getAllByRole("button", { name: /mark irrelevant/i });
    expect(toggles.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(toggles[0]);

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url === "/api/brand/posts/pp-ig/irrelevant",
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it("a flagged unmatched card is muted+badged, unselectable, and Undo DELETEs", async () => {
    const { calls } = installFetch({ flagTikTokUnmatched: true });
    renderLibrary();
    await awaitLoaded();

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo tt")).toBeInTheDocument();
    });

    // Badge + disabled select button.
    expect(screen.getByText("Irrelevant")).toBeInTheDocument();
    const ttCard = screen.getByText("solo tt").closest("button");
    expect(ttCard).toHaveProperty("disabled", true);

    // The Undo control reverses the flag via DELETE.
    fireEvent.click(
      screen.getByRole("button", { name: /undo irrelevant/i }),
    );
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" &&
            c.url === "/api/brand/posts/up-tt/irrelevant",
        ),
      ).toBe(true);
    });
  });

  it("the matched-tab placeholder picker mutes+disables flagged posts (add-to-group gate)", async () => {
    const { calls } = installFetch();
    renderLibrary();
    await awaitLoaded();

    // The IG+TT group is missing YouTube → open its Add YouTube picker.
    fireEvent.click(screen.getByText(/add youtube/i));
    await waitFor(() => {
      expect(screen.getByText("@yt_ok")).toBeInTheDocument();
    });

    // The flagged option is disabled; the clean one adds via POST link.
    const flagged = screen.getByText("@yt_flagged").closest("button");
    expect(flagged).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByText("@yt_ok"));

    await waitFor(() => {
      const link = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/uv-1/link`,
      );
      expect(link).toBeTruthy();
      expect(link!.body).toEqual({ platformPostId: "up-yt-ok" });
    });
  });

  it("a group with a FLAGGED member hides its placeholder slots (no mixed groups)", async () => {
    installFetch({ flagIgMatched: true });
    renderLibrary();
    await awaitLoaded();

    // The group is disowned — no Add YouTube / Add Facebook slots offered.
    expect(screen.queryByText(/add youtube/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/add facebook/i)).not.toBeInTheDocument();
  });
});

describe("BrandMatchingLibrary — Facebook (4-platform matching)", () => {
  it("the Unmatched tab renders a 4th Facebook column with its posts", async () => {
    installFetch({ addFacebookUnmatched: true });
    renderLibrary();
    await awaitLoaded();

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo fb")).toBeInTheDocument();
    });
    expect(screen.getByText("Facebook")).toBeInTheDocument();
    expect(screen.getByText("@fb_user")).toBeInTheDocument();
  });

  it("builds an IG + FACEBOOK manual match and POSTs both ids to create", async () => {
    const { calls } = installFetch({ addFacebookUnmatched: true });
    renderLibrary();
    await awaitLoaded();

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo fb")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("solo ig"));
    fireEvent.click(screen.getByText("solo fb"));
    fireEvent.click(screen.getByRole("button", { name: /match 1 group/i }));

    await waitFor(() => {
      const create = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/create`,
      );
      expect(create).toBeTruthy();
      expect(create!.body).toEqual({
        platformPostIds: expect.arrayContaining(["up-ig", "up-fb"]),
      });
    });
  });

  it("matched groups missing Facebook expose an Add Facebook placeholder slot", async () => {
    const { calls } = installFetch();
    renderLibrary();
    await awaitLoaded();

    fireEvent.click(screen.getByText(/add facebook/i));
    await waitFor(() => {
      expect(screen.getByText("@fb_ok")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("@fb_ok"));

    await waitFor(() => {
      const link = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/uv-1/link`,
      );
      expect(link).toBeTruthy();
      expect(link!.body).toEqual({ platformPostId: "up-fb-ok" });
    });
  });

  it("read-only mode hides the Add Facebook placeholder slot too", async () => {
    state.readOnly = true;
    installFetch();
    renderLibrary();
    await awaitLoaded();

    expect(screen.queryByText(/add facebook/i)).not.toBeInTheDocument();
  });
});

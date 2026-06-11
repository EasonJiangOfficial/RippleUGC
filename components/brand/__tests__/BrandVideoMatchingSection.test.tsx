// @vitest-environment jsdom
/**
 * Component tests for BrandVideoMatchingSection — the brand creator-detail
 * page's "Video Matching" segment (embedded inside the combined Videos card
 * via CreatorVideoBreakdown's matchingSlot) that reuses the shared
 * ManualMatchPanel against the brand-scoped /api/brand/creators/[id]/matching
 * family.
 *
 * Covers:
 *  - embedded rendering: NO card shell of its own (the combined Videos card
 *    provides the one and only shell);
 *  - the summary line (matched-group / unmatched-video counts) fetched from
 *    the BRAND endpoints (never the creator-side /api/unified-videos);
 *  - opening the panel loads + renders the creator's groups and unmatched
 *    posts from the brand endpoints;
 *  - the per-post unmatch round-trip: confirm → DELETE to the brand
 *    removeLink URL → onChanged fires (so the page refreshes earnings);
 *  - building a manual match in the Unmatched tab: two cards → submit →
 *    POST to the brand create URL with BOTH post ids (one group, never
 *    pairwise links);
 *  - read-only impersonation: the trigger relabels to "View Matches" and the
 *    panel hides every mutating control (no remove buttons, no placeholder
 *    add-slots, no Match submit) while keeping the lists reviewable.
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

// framer-motion → plain elements (motion.* are passthrough tags).
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
        props;
      return React.createElement(tag, { ...rest, ref });
    });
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

import { BrandVideoMatchingSection } from "@/components/brand/BrandVideoMatchingSection";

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
    return ok({ error: "unexpected" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

async function openPanel(label: RegExp) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  // The panel's Matched tab renders once the brand groups load.
  await waitFor(() => {
    expect(screen.getByText("@ig_user")).toBeInTheDocument();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.readOnly = false;
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("BrandVideoMatchingSection — embedded segment", () => {
  it("renders WITHOUT its own card shell (the combined Videos card is the shell)", async () => {
    installFetch();
    const { container } = render(
      <BrandVideoMatchingSection creatorId={CREATOR_ID} />,
    );
    await waitFor(() => {
      expect(
        screen.getByText("1 matched group · 2 unmatched videos"),
      ).toBeInTheDocument();
    });
    // No GlassCard of its own — it sits inside CreatorVideoBreakdown's card.
    expect(container.querySelector(".surface-card")).toBeNull();
    // The segment keeps its own heading so the combined card stays scannable.
    expect(screen.getByText("Video Matching")).toBeInTheDocument();
  });
});

describe("BrandVideoMatchingSection — summary", () => {
  it("fetches the BRAND endpoints and shows group/orphan counts", async () => {
    const { calls } = installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);

    await waitFor(() => {
      expect(
        screen.getByText("1 matched group · 2 unmatched videos"),
      ).toBeInTheDocument();
    });
    // Strictly the brand family — never the creator-side /api/unified-videos.
    expect(calls.every((c) => c.url.startsWith(BASE))).toBe(true);
  });

  it("falls back to a neutral line when the summary fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await waitFor(() => {
      expect(screen.getByText("Match status unavailable")).toBeInTheDocument();
    });
  });
});

describe("BrandVideoMatchingSection — panel (manage mode)", () => {
  it("opens the panel and renders the creator's matched groups", async () => {
    installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    expect(screen.getByText("@tt_user")).toBeInTheDocument();
    // Mutating controls are present: per-post remove + missing-platform slot.
    expect(
      screen.getByRole("button", { name: /remove INSTAGRAM post from match/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/add youtube/i)).toBeInTheDocument();
  });

  it("unmatches one post via DELETE to the brand removeLink URL and fires onChanged", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    render(
      <BrandVideoMatchingSection creatorId={CREATOR_ID} onChanged={onChanged} />,
    );
    await openPanel(/manage matching/i);

    fireEvent.click(
      screen.getByRole("button", { name: /remove INSTAGRAM post from match/i }),
    );

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === "DELETE" && c.url === `${BASE}/uv-1/link/lk-ig`,
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it("shows the creator total and per-card payout chips from the brand earnings route", async () => {
    const { calls } = installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    // Header total + the group's payout chip, fed by the SAME canonical
    // breakdown route the Video Ledger reads (never re-computed client-side).
    expect(screen.getByText("Total payout")).toBeInTheDocument();
    expect(screen.getByText("$75.00")).toBeInTheDocument();
    expect(screen.getByText("$40.00")).toBeInTheDocument();
    expect(
      calls.some(
        (c) =>
          c.method === "GET" &&
          c.url === `/api/brand/creators/${CREATOR_ID}/videos`,
      ),
    ).toBe(true);

    // Unmatched tab: each standalone post carries its own canonical amount.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo ig")).toBeInTheDocument();
    });
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.getByText("$10.00")).toBeInTheDocument();
  });

  it("builds a manual match and POSTs BOTH post ids to the brand create URL", async () => {
    const { calls } = installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    // Switch to the Unmatched tab and click one card per platform.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo ig")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("solo ig"));
    fireEvent.click(screen.getByText("solo tt"));

    const submit = screen.getByRole("button", { name: /match 1 group/i });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => {
      const create = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/create`,
      );
      expect(create).toBeDefined();
      expect(
        (create!.body as { platformPostIds: string[] }).platformPostIds.sort(),
      ).toEqual(["up-ig", "up-tt"]);
    });
  });
});

describe("BrandVideoMatchingSection — read-only impersonation", () => {
  it("relabels the trigger and hides every mutating control in the panel", async () => {
    state.readOnly = true;
    installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);

    // Trigger is the read-only label (and stays clickable — GET-only).
    await openPanel(/view matches/i);

    // Matched tab: no per-post remove, no add-platform placeholder slot.
    expect(
      screen.queryByRole("button", { name: /remove .* post from match/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/add youtube/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/read-only: exit the view-as session/i),
    ).toBeInTheDocument();

    // Unmatched tab: cards inert, no submit button.
    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo ig")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /match \d+ group/i }),
    ).not.toBeInTheDocument();
    // Every post card is disabled in read-only mode.
    const igCard = screen.getByText("solo ig").closest("button");
    expect(igCard).toBeDisabled();

    // Mark Irrelevant is a mutation — its controls are hidden too.
    expect(
      screen.queryByRole("button", { name: /mark irrelevant/i }),
    ).not.toBeInTheDocument();
  });
});

describe("BrandVideoMatchingSection — Mark Irrelevant (panel cards)", () => {
  it("matched-group cards expose a red Mark Irrelevant control that POSTs", async () => {
    const { calls } = installFetch();
    const onChanged = vi.fn();
    render(
      <BrandVideoMatchingSection creatorId={CREATOR_ID} onChanged={onChanged} />,
    );
    await openPanel(/manage matching/i);

    // One control per post card (IG + TikTok in the group).
    const toggles = screen.getAllByRole("button", { name: /mark irrelevant/i });
    expect(toggles.length).toBe(2);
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
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo tt")).toBeInTheDocument();
    });

    // The flagged card renders the red badge and its select button is inert —
    // it can't join a NEW manual match (flag ≠ unmatch).
    expect(screen.getByText("Irrelevant")).toBeInTheDocument();
    const ttCard = screen.getByText("solo tt").closest("button");
    expect(ttCard).toBeDisabled();
    // The relevant IG card stays selectable.
    const igCard = screen.getByText("solo ig").closest("button");
    expect(igCard).toBeEnabled();

    // Undo sends DELETE to the irrelevant endpoint for that post.
    fireEvent.click(screen.getByRole("button", { name: /undo irrelevant/i }));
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
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    // The IG+TikTok group is missing YouTube — open its placeholder picker.
    // (The slot button's accessible name is its visible "Add YouTube" text.)
    fireEvent.click(screen.getByText(/add youtube/i));
    await waitFor(() => {
      expect(screen.getByText("@yt_ok")).toBeInTheDocument();
    });

    // The flagged option renders muted with the red badge and is NOT
    // selectable — a pre-flagged post must not join an existing group
    // (its unflagged siblings' views would still count in brand stats).
    expect(screen.getByText("Irrelevant")).toBeInTheDocument();
    const flagged = screen.getByText("@yt_flagged").closest("button");
    expect(flagged).toBeDisabled();
    fireEvent.click(flagged!);
    expect(
      calls.some((c) => c.method === "POST" && c.url === `${BASE}/uv-1/link`),
    ).toBe(false);

    // The clean option stays selectable and POSTs to the brand add-link URL.
    const clean = screen.getByText("@yt_ok").closest("button");
    expect(clean).toBeEnabled();
    fireEvent.click(clean!);
    await waitFor(() => {
      const link = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/uv-1/link`,
      );
      expect(link).toBeDefined();
      expect(link!.body).toEqual({ platformPostId: "up-yt-ok" });
    });
  });

  it("a group with a FLAGGED member hides its placeholder slots (no mixed groups)", async () => {
    // Mirror of the server guard: the link route 400s a clean post joining a
    // group with flagged members, so the panel doesn't offer the pick at all.
    installFetch({ flagIgMatched: true });
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    // The IG+TikTok group is missing YouTube AND Facebook, but its IG member
    // is flagged — neither placeholder slot may render.
    expect(screen.queryByText(/add youtube/i)).toBeNull();
    expect(screen.queryByText(/add facebook/i)).toBeNull();
  });
});

describe("BrandVideoMatchingSection — Facebook (4-platform matching)", () => {
  it("the Unmatched tab renders a 4th Facebook column with its posts", async () => {
    installFetch({ addFacebookUnmatched: true });
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo fb")).toBeInTheDocument();
    });
    // All four platform column headers render, Facebook included.
    expect(screen.getByText("Instagram")).toBeInTheDocument();
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getByText("YouTube")).toBeInTheDocument();
    expect(screen.getByText("Facebook")).toBeInTheDocument();
    // The FB card lives in the Facebook column and is selectable.
    const fbCard = screen.getByText("solo fb").closest("button");
    expect(fbCard).toBeEnabled();
  });

  it("builds an IG + FACEBOOK manual match and POSTs both ids to create", async () => {
    const { calls } = installFetch({ addFacebookUnmatched: true });
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    fireEvent.click(screen.getByRole("button", { name: /unmatched \(3\)/i }));
    await waitFor(() => {
      expect(screen.getByText("solo fb")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("solo ig"));
    fireEvent.click(screen.getByText("solo fb"));

    const submit = screen.getByRole("button", { name: /match 1 group/i });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => {
      const create = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/create`,
      );
      expect(create).toBeDefined();
      expect(
        (create!.body as { platformPostIds: string[] }).platformPostIds.sort(),
      ).toEqual(["up-fb", "up-ig"]);
    });
  });

  it("matched groups missing Facebook expose an Add Facebook placeholder slot", async () => {
    const { calls } = installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/manage matching/i);

    // The IG+TikTok group is missing BOTH YouTube and Facebook — one slot each.
    expect(screen.getByText(/add youtube/i)).toBeInTheDocument();
    expect(screen.getByText(/add facebook/i)).toBeInTheDocument();

    // Opening the Facebook slot fetches the FACEBOOK-filtered unmatched list…
    fireEvent.click(screen.getByText(/add facebook/i));
    await waitFor(() => {
      expect(screen.getByText("@fb_ok")).toBeInTheDocument();
    });
    expect(
      calls.some(
        (c) =>
          c.method === "GET" &&
          c.url.startsWith(`${BASE}/unmatched`) &&
          c.url.includes("platform=FACEBOOK"),
      ),
    ).toBe(true);

    // …and picking the clean FB post POSTs to the brand add-link URL.
    fireEvent.click(screen.getByText("@fb_ok").closest("button")!);
    await waitFor(() => {
      const link = calls.find(
        (c) => c.method === "POST" && c.url === `${BASE}/uv-1/link`,
      );
      expect(link).toBeDefined();
      expect(link!.body).toEqual({ platformPostId: "up-fb-ok" });
    });
  });

  it("read-only mode hides the Add Facebook placeholder slot too", async () => {
    state.readOnly = true;
    installFetch();
    render(<BrandVideoMatchingSection creatorId={CREATOR_ID} />);
    await openPanel(/view matches/i);
    expect(screen.queryByText(/add facebook/i)).toBeNull();
  });
});

// @vitest-environment jsdom
/**
 * PostPlannerTable — the review link on every Ripple row with a video.
 *
 * Owner ruling (2026-07-26): "The link itself should be just on all posts, on
 * all Ripple rows If a Creator has a video attached to the row" — with a copy
 * button on hover. The planner is those rows, and it was the one post surface
 * that shipped no link at all: `GET /api/posts` stripped the raw columns and
 * derived nothing, so the feature was invisible exactly where it was ordered.
 *
 * Four things are pinned here, and each is a way this could ship broken:
 *
 *  1. THE LABEL IS ALWAYS RENDERED, not hover-gated. It is the creator's only
 *     signal that a live public URL points at a video on their own connected
 *     account, now that the creator consent gate is gone. A hover-only
 *     indicator is not an indicator.
 *  2. COPYING DOES NOT OPEN THE SLIDE-OUT. The row is a click target and also
 *     carries dnd-kit's drag listeners; without `stopPropagation` on the copy
 *     button the creator gets a slide-out every time they copy a link.
 *  3. THE AFFORDANCE OUTLIVES THE TOKEN. Links carry a 7-day TTL that starts at
 *     video ATTACH, so a row whose video landed a fortnight ago has a dead
 *     token — and the ruling is about rows, not about the first week of a row's
 *     life. Copying an EXPIRED (or never-minted) row therefore re-mints through
 *     `POST /api/posts/[id]/review-link` and copies THAT. Without this the
 *     feature is a one-week pulse.
 *  4. A DEAD LINK THAT CANNOT BE RE-MINTED IS NOT COPYABLE, and no token ever
 *     reaches the DOM except as the live URL. REVOKED is that case: an
 *     off-switch a copy button can undo is not an off-switch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

// ─── Mock surface (mirrors planner-drive-fill-ui.test.tsx) ───────────────────

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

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

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const TOKEN = "b1c2d3e4f5061728394a5b6c7d8e9f00";
const URL_ACTIVE = `https://app.rippleugc.com/review/${TOKEN}`;
/** What the re-mint endpoint hands back for a lapsed row. */
const FRESH_TOKEN = "00f9e8d7c6b5a49382716050f4e3d2c1";
const URL_FRESH = `https://app.rippleugc.com/review/${FRESH_TOKEN}`;

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Campaign",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-1",
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: "A row with a video",
    scheduledAt: "2026-06-20T15:00:00.000Z",
    campaignId: "camp-1",
    video: { id: "vid-1", filename: "clip.mp4", thumbnailUrl: null },
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
    reviewLink: null,
    ...overrides,
  };
}

const fetchMock = vi.fn();
let posts: Array<Record<string, unknown>> = [];
/** Set false to make the re-mint endpoint refuse (409 / offline / kill switch). */
let mintAllowed = true;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  posts = [];
  mintAllowed = true;
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) {
      return { ok: true, json: async () => CAMPAIGNS } as Response;
    }
    // BEFORE the list: `/api/posts/<id>/review-link` is a prefix-sibling of
    // `/api/posts`, so matching the list first would answer the mint with an
    // array of posts.
    if (url.includes("/review-link")) {
      return mintAllowed
        ? ({
            ok: true,
            json: async () => ({
              reviewLink: {
                state: "ACTIVE",
                url: URL_FRESH,
                expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
              },
              outcome: "ROTATED",
            }),
          } as Response)
        : ({ ok: false, status: 409, json: async () => ({}) } as Response);
    }
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => posts } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable(onRowClick = vi.fn()) {
  render(<PostPlannerTable onRowClick={onRowClick} />);
  await waitFor(() => {
    expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
  });
  return onRowClick;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("the link is on the row", () => {
  it("shows the label AND a copy button for an ACTIVE link", async () => {
    posts = [
      makePost({
        reviewLink: {
          state: "ACTIVE",
          url: URL_ACTIVE,
          expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
        },
      }),
    ];
    await renderTable();

    // The label is present in the rendered output with no hover at all — this
    // is the creator-visible indicator, not a hover-revealed extra.
    expect(screen.getByTestId("review-link-url")).toHaveTextContent(
      "Review link",
    );
    expect(screen.getByLabelText("Copy brand review link")).toBeTruthy();
  });

  it("links to the FULL url in a new tab, so the creator can see what the brand sees", async () => {
    posts = [
      makePost({
        reviewLink: { state: "ACTIVE", url: URL_ACTIVE, expiresAt: null },
      }),
    ];
    await renderTable();

    const anchor = screen.getByTestId("review-link-url") as HTMLAnchorElement;
    expect(anchor.getAttribute("href")).toBe(URL_ACTIVE);
    expect(anchor.getAttribute("target")).toBe("_blank");
    expect(anchor.getAttribute("rel")).toContain("noopener");
  });

  it("renders nothing when the server said the row is ineligible", async () => {
    posts = [makePost({ reviewLink: null })];
    await renderTable();

    expect(screen.queryByTestId("review-link-share")).toBeNull();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
  });

  it("renders nothing on a payload with no reviewLink field at all", async () => {
    // Older cached responses, and the View-as path, both arrive without one.
    const post = makePost();
    delete (post as Record<string, unknown>).reviewLink;
    posts = [post];
    await renderTable();

    expect(screen.queryByTestId("review-link-share")).toBeNull();
  });

  it("offers the link on a row that has no token yet (NONE)", async () => {
    // The ruling is about ROWS, so a row the backfill never reached still gets
    // the affordance — the mint happens when the creator reaches for it.
    posts = [
      makePost({ reviewLink: { state: "NONE", url: null, expiresAt: null } }),
    ];
    await renderTable();

    expect(screen.getByTestId("review-link-label")).toHaveTextContent(
      "Review link",
    );
    expect(screen.getByTestId("review-link-copy")).toBeTruthy();
    // Nothing to click through to until one exists.
    expect(screen.queryByTestId("review-link-url")).toBeNull();
  });
});

describe("the affordance outlives the token", () => {
  it("EXPIRED still shows the link, because the ruling is about rows not tokens", async () => {
    // The old behaviour — a muted "Review link expired" with nothing to click —
    // made the whole feature a 7-day pulse: every backfilled row read that way
    // from day 8 and no actor in the product could mint another.
    posts = [
      makePost({ reviewLink: { state: "EXPIRED", url: null, expiresAt: null } }),
    ];
    const { container } = render(<PostPlannerTable onRowClick={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0);
    });

    expect(screen.queryByText(/Review link expired/i)).toBeNull();
    expect(screen.getByTestId("review-link-copy")).toBeTruthy();
    // A dead token is still not on the wire and still not clickable.
    expect(screen.queryByTestId("review-link-url")).toBeNull();
    expect(container.textContent).not.toContain(TOKEN);
  });

  it("copying an EXPIRED row mints a fresh link and copies THAT", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    posts = [
      makePost({ reviewLink: { state: "EXPIRED", url: null, expiresAt: null } }),
    ];
    await renderTable();

    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_FRESH));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/posts/p-1/review-link",
      expect.objectContaining({ method: "POST" }),
    );
    // The row arms itself: the label becomes the real, clickable URL.
    await waitFor(() => {
      const anchor = screen.getByTestId("review-link-url") as HTMLAnchorElement;
      expect(anchor.getAttribute("href")).toBe(URL_FRESH);
    });
  });

  it("says so instead of copying nothing when the mint is refused", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    mintAllowed = false;
    posts = [
      makePost({ reviewLink: { state: "EXPIRED", url: null, expiresAt: null } }),
    ];
    await renderTable();

    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() =>
      expect(screen.getByText(/Try again/i)).toBeTruthy(),
    );
    // Never a silent "Copied" over an empty clipboard.
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copying an ACTIVE row does NOT call the mint endpoint", async () => {
    // Re-minting a live link would kill the URL a brand may already be holding.
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    posts = [
      makePost({
        reviewLink: { state: "ACTIVE", url: URL_ACTIVE, expiresAt: null },
      }),
    ];
    await renderTable();

    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_ACTIVE));
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/review-link")),
    ).toBe(false);
  });
});

describe("a revoked link stays dead", () => {
  it("REVOKED reads as switched off, with nothing to copy and no way to re-mint", async () => {
    posts = [
      makePost({ reviewLink: { state: "REVOKED", url: null, expiresAt: null } }),
    ];
    await renderTable();

    expect(screen.getByText(/Review link revoked/i)).toBeTruthy();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
    expect(screen.queryByTestId("review-link-url")).toBeNull();
  });
});

describe("the row is still a row", () => {
  it("copying does NOT open the slide-out", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    posts = [
      makePost({
        reviewLink: { state: "ACTIVE", url: URL_ACTIVE, expiresAt: null },
      }),
    ];
    const onRowClick = await renderTable();

    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_ACTIVE));
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("opening the link does NOT open the slide-out either", async () => {
    posts = [
      makePost({
        reviewLink: { state: "ACTIVE", url: URL_ACTIVE, expiresAt: null },
      }),
    ];
    const onRowClick = await renderTable();

    // Swallow the DEFAULT action only. jsdom has no navigation, and an
    // un-prevented anchor activation schedules one on a timer that lands after
    // this file finishes — surfacing as a stray "Not implemented: navigation"
    // in whatever suite happens to be running next. `preventDefault` in the
    // capture phase leaves propagation untouched, so the component's own
    // `stopPropagation` (the thing under test) still has to do its job.
    const swallow = (e: Event) => e.preventDefault();
    document.addEventListener("click", swallow, true);
    try {
      fireEvent.click(screen.getByTestId("review-link-url"));
    } finally {
      document.removeEventListener("click", swallow, true);
    }

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicking the row body still opens the slide-out", async () => {
    // The guard above must be scoped to the affordance, not to the whole row.
    posts = [
      makePost({
        reviewLink: { state: "ACTIVE", url: URL_ACTIVE, expiresAt: null },
      }),
    ];
    const onRowClick = await renderTable();

    fireEvent.click(screen.getAllByTestId("planner-row")[0]);

    expect(onRowClick).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment jsdom
/**
 * PlannerSlideout — THE RESUBMIT GATE and THE LIVE STREAM, in BOTH branches.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY EVERY CASE IS FIXTURED TWICE. `isBlankDraftMode` is `targets.length === 0`
 * — NOT "is this a real post". A planner "+ Add" row that got a video and had
 * the approval toggle raised sits at PENDING_APPROVAL with a live review link
 * and ZERO targets; it can be denied, and it renders the COMPOSE form, not the
 * existing-post view. Three consecutive fixes (#1198, #1199, #1201) shipped
 * green against that broken screen because every fixture had targets. So each
 * behaviour below runs against `targets: [...]` AND `targets: []`.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * Two owner reports converge here (2026-07-31):
 *
 *   "right now I just hit resubmit without doing anything and it worked"
 *      → the button is DISABLED, with the reason on screen, until the video is
 *        actually replaced. Disabled and NOT hidden: an affordance that
 *        vanishes with no explanation reads as a bug.
 *
 *   "it updated but not instantly when the reviewer denied it"
 *      → a post AWAITING REVIEW must hold an open EventSource, or there is
 *        nothing listening at the moment the reviewer decides. PENDING_APPROVAL
 *        was not in the status set, so the stream was never opened for exactly
 *        the row a decision was about to land on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

/** Records every URL an EventSource was opened against. */
const openedStreams: string[] = [];

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    openedStreams.push(url);
  }
  close(): void {}
}

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const TARGET = {
  id: "t-1",
  status: "REJECTED",
  publishedAt: null,
  viewCount: null,
  platformPostId: null,
  connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" },
  metrics: null,
};

const VIDEO_ID = "vid-1";

/**
 * @param withTargets false ⇒ the TARGET-LESS shape that takes the compose
 *   branch — the shape the owner reported and every previous fixture missed.
 */
function makePost(
  withTargets: boolean,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "REJECTED",
    rejectionReason: "Cut the intro card",
    reviewFeedback: "Cut the intro card",
    reviewDecidedVia: "PUBLIC_LINK",
    reviewDecidedAt: "2026-06-09T13:00:00.000Z",
    // The DEFAULT is the owner's bug: the decision was about the video that is
    // still attached, so nothing has been changed.
    reviewDecidedVideoId: VIDEO_ID,
    videoId: VIDEO_ID,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: {
      id: VIDEO_ID,
      filename: "serum.mp4",
      sizeBytes: "1048576",
      mimeType: "video/mp4",
    },
    videoUrl: null,
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6", brandId: null },
    creatorRequireApproval: true,
    targets: withTargets ? [TARGET] : [],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...overrides,
  };
}

const fetchCalls: Array<{ url: string; method: string; body: string | null }> = [];

function stubFetch(post: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      fetchCalls.push({
        url,
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body ? String(init.body) : null,
      });
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  fetchCalls.length = 0;
  openedStreams.length = 0;
  vi.unstubAllGlobals();
});

/** Both render branches, by the ONE property that chooses between them. */
const BRANCHES: Array<[string, boolean]> = [
  ["with targets (existing-post view)", true],
  ["TARGET-LESS (compose branch — the owner's row)", false],
];

// ─────────────────────────────────────────────────────────────────────────────
// The resubmit gate, on screen
// ─────────────────────────────────────────────────────────────────────────────

describe.each(BRANCHES)(
  "resubmit is BLOCKED until the video changes — %s",
  (_label, withTargets) => {
    it("disables the button while the decided video is still attached", async () => {
      stubFetch(makePost(withTargets));
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      const button = await screen.findByTestId("review-outcome-resubmit");
      expect(button).toBeDisabled();
    });

    it("keeps the button VISIBLE and says why — never a silent disappearance", async () => {
      stubFetch(makePost(withTargets));
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      // The button must still be findable: hiding it would read as a bug, and
      // the creator would have no idea what to do next.
      expect(
        await screen.findByTestId("review-outcome-resubmit"),
      ).toBeInTheDocument();
      const blocked = await screen.findByTestId(
        "review-outcome-resubmit-blocked",
      );
      expect(blocked).toHaveTextContent(/replace the video/i);
    });

    it("sends NO request when the blocked button is clicked", async () => {
      stubFetch(makePost(withTargets));
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

      // Belt to the server's braces: a disabled button that still fires would
      // just move the 409 to the toast.
      await waitFor(() => {
        expect(fetchCalls.some((c) => c.method === "PATCH")).toBe(false);
      });
    });

    it("ENABLES the button once the video has been replaced", async () => {
      stubFetch(
        makePost(withTargets, {
          videoId: "vid-2",
          video: {
            id: "vid-2",
            filename: "serum-v2.mp4",
            sizeBytes: "1048576",
            mimeType: "video/mp4",
          },
        }),
      );
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      const button = await screen.findByTestId("review-outcome-resubmit");
      expect(button).toBeEnabled();
      expect(
        screen.queryByTestId("review-outcome-resubmit-blocked"),
      ).toBeNull();
    });

    it("ENABLES the button on a legacy row with no anchor recorded", async () => {
      // Rows decided before `reviewDecidedVideoId` existed. No anchor is not
      // evidence of sameness, and refusing here would strand them.
      stubFetch(makePost(withTargets, { reviewDecidedVideoId: null }));
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      expect(await screen.findByTestId("review-outcome-resubmit")).toBeEnabled();
    });

    it("PATCHes the explicit resubmit action — never a status move", async () => {
      stubFetch(
        makePost(withTargets, {
          videoId: "vid-2",
          video: {
            id: "vid-2",
            filename: "serum-v2.mp4",
            sizeBytes: "1048576",
            mimeType: "video/mp4",
          },
        }),
      );
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

      await waitFor(() => {
        const patch = fetchCalls.find(
          (c) => c.method === "PATCH" && c.url.includes("/api/posts/post-1"),
        );
        expect(patch).toBeDefined();
        const body = JSON.parse(patch!.body!);
        expect(body.resubmitForReview).toBe(true);
        // `REJECTED → SCHEDULED` is no longer a transition the user matrix
        // permits — sending it would now 409. The hold, and the exit column,
        // are the ROUTE's decision, so the client must send neither.
        expect("status" in body).toBe(false);
        expect("creatorRequireApproval" in body).toBe(false);
      });
    });
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// The live stream
// ─────────────────────────────────────────────────────────────────────────────

describe.each(BRANCHES)(
  "the live stream is open where a decision can land — %s",
  (_label, withTargets) => {
    it("opens the stream for a post AWAITING REVIEW", async () => {
      // THE BUG: PENDING_APPROVAL was not in the status set, so at the exact
      // moment the reviewer decided, this slide-out had no EventSource open and
      // could not have heard anything.
      stubFetch(
        makePost(withTargets, {
          status: "PENDING_APPROVAL",
          rejectionReason: null,
          reviewFeedback: null,
          reviewDecidedVia: null,
          reviewDecidedAt: null,
          reviewDecidedVideoId: null,
          targets: withTargets
            ? [{ ...TARGET, status: "PENDING_APPROVAL" }]
            : [],
        }),
      );
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      await waitFor(() => {
        expect(openedStreams).toContain("/api/posts/post-1/events");
      });
    });

    it("opens the stream for a DENIED post", async () => {
      stubFetch(makePost(withTargets));
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      await waitFor(() => {
        expect(openedStreams).toContain("/api/posts/post-1/events");
      });
    });
  },
);

describe("the stream still opens where it always did", () => {
  it.each(BRANCHES)("SCHEDULED — %s", async (_label, withTargets) => {
    stubFetch(
      makePost(withTargets, {
        status: "SCHEDULED",
        rejectionReason: null,
        reviewFeedback: null,
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        reviewDecidedVideoId: null,
        targets: withTargets ? [{ ...TARGET, status: "SCHEDULED" }] : [],
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await waitFor(() => {
      expect(openedStreams).toContain("/api/posts/post-1/events");
    });
  });

  it("does NOT open one for a terminal post — nothing more can arrive", async () => {
    stubFetch(
      makePost(true, {
        status: "PUBLISHED",
        rejectionReason: null,
        reviewFeedback: null,
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        reviewDecidedVideoId: null,
        targets: [{ ...TARGET, status: "PUBLISHED" }],
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // Anchor on the row being loaded before asserting the absence, or this
    // passes trivially against a still-mounting component.
    await screen.findByText("serum.mp4");
    expect(openedStreams).toEqual([]);
  });
});

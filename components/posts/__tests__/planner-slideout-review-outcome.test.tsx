// @vitest-environment jsdom
/**
 * PlannerSlideout — the DENIED / ACCEPTED review outcome, in BOTH render
 * branches.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY EVERY CASE IS FIXTURED TWICE.
 *
 * The slide-out has two entirely separate render paths, chosen by
 * `isBlankDraftMode`, which is `targets.length === 0` — NOT "is this a real
 * post". A planner "+ Add" row that got a video and had the approval toggle
 * raised sits at PENDING_APPROVAL with a live review link and ZERO targets; it
 * can be denied, and it renders the COMPOSE form, not the existing-post view.
 * The denial banner lived only in the existing-post view, so for exactly that
 * row the owner's question — "where does it show up on the post planner slide
 * out?" — had the answer "nowhere".
 *
 * Three consecutive fixes (#1198, #1199, #1201) shipped green against that
 * broken screen because every fixture had targets. So each behaviour below runs
 * against `targets: [...]` AND `targets: []`.
 * ────────────────────────────────────────────────────────────────────────────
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

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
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

/**
 * @param withTargets false ⇒ the TARGET-LESS shape that takes the compose
 *   branch. That is the shape the owner reported and the one every previous
 *   fixture missed.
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
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: {
      id: "vid-1",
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

/**
 * Wait for the row to be ON SCREEN before asserting an ABSENCE — the two
 * branches render different things, so there is no single anchor. The
 * existing-post view prints the video filename; the compose branch renders the
 * caption editor. Asserting a `queryBy` null without this would pass trivially
 * against a still-loading component.
 */
async function awaitLoaded(withTargets: boolean) {
  if (withTargets) await screen.findByText("serum.mp4");
  else await screen.findByTestId("caption-section");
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
  vi.unstubAllGlobals();
});

/** Both render branches, by the ONE property that chooses between them. */
const BRANCHES: Array<[string, boolean]> = [
  ["with targets (existing-post view)", true],
  ["TARGET-LESS (compose branch — the owner's row)", false],
];

describe.each(BRANCHES)("denied post — %s", (_label, withTargets) => {
  it("renders the denied status", async () => {
    stubFetch(makePost(withTargets));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    expect(await screen.findByTestId("review-outcome-denied")).toBeInTheDocument();
  });

  it("renders the reviewer's feedback", async () => {
    stubFetch(
      makePost(withTargets, {
        reviewFeedback: "Re-shoot in landscape please",
        rejectionReason: "Re-shoot in landscape please",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-06-09T13:00:00.000Z",
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const panel = await screen.findByTestId("review-outcome-feedback");
    expect(panel).toHaveTextContent("Re-shoot in landscape please");
  });

  it("shows the feedback in the app's WARNING (amber) tone, not the denial's red", async () => {
    stubFetch(
      makePost(withTargets, { reviewFeedback: "Tighten the intro" }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const panel = await screen.findByTestId("review-outcome-feedback");
    // The owner asked for "yellow or something". That tone is now
    // --color-warning rather than Tailwind's amber-500 (Ripple x Linear
    // redesign, docs/design/RIPPLE-LINEAR-SPEC.md) — same tone, one value per
    // theme instead of a hue the theme cannot reach. The negative assertion is
    // the load-bearing half and is unchanged in meaning: a denial's feedback
    // must never be painted in the DANGER tone.
    expect(panel.className).toContain("var(--color-warning)");
    expect(panel.className).not.toContain("var(--color-danger)");
  });

  it("says so explicitly when a denial carried NO feedback", async () => {
    stubFetch(makePost(withTargets));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId("review-outcome-denied");
    expect(screen.queryByTestId("review-outcome-feedback")).toBeNull();
    expect(
      screen.getByText("No feedback was left with this decision."),
    ).toBeInTheDocument();
  });

  it("offers the resubmit affordance", async () => {
    stubFetch(makePost(withTargets));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    expect(
      await screen.findByTestId("review-outcome-resubmit"),
    ).toBeInTheDocument();
  });

  it("resubmit PATCHes the explicit action, not a status move", async () => {
    stubFetch(makePost(withTargets));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

    await waitFor(() => {
      const patch = fetchCalls.find(
        (c) => c.method === "PATCH" && c.url.includes("/api/posts/post-1"),
      );
      expect(patch).toBeDefined();
      const body = JSON.parse(patch!.body!);
      // 2026-07-31. This used to send `{ status: "SCHEDULED",
      // creatorRequireApproval: true }` and lean on the SECOND field to make
      // the gate re-hold the post — an EMERGENT re-hold that any caller could
      // skip by omitting it, which is how a denied post could land straight
      // back on the schedule. `REJECTED -> SCHEDULED` has since left
      // USER_TRANSITIONS, and the route owns both the hold and the exit column.
      expect(body.resubmitForReview).toBe(true);
      expect("status" in body).toBe(false);
      expect("creatorRequireApproval" in body).toBe(false);
    });
  });
});

describe("a BRAND-gated denied post", () => {
  it("resubmit still sends no creatorRequireApproval — a creator can never touch a brand's gate", async () => {
    stubFetch(
      makePost(true, {
        campaign: {
          id: "camp-1",
          name: "Brand Campaign",
          color: "#3b82f6",
          brandId: "brand-1",
        },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

    await waitFor(() => {
      const patch = fetchCalls.find((c) => c.method === "PATCH");
      expect(patch).toBeDefined();
      const body = JSON.parse(patch!.body!);
      // Byte-identical to the own-campaign payload now: the client no longer
      // decides anything about the hold, so it cannot get the brand case wrong.
      // The ROUTE reads the campaign's raw gate columns and writes the creator
      // exit column only when no brand owns the gate.
      expect(body.resubmitForReview).toBe(true);
      expect("creatorRequireApproval" in body).toBe(false);
    });
  });
});

describe("the ACCEPTED tag is backed by a recorded decision (#1173)", () => {
  it.each(BRANCHES)(
    "does NOT render for a post that merely reached SCHEDULED — %s",
    async (_label, withTargets) => {
      stubFetch(
        makePost(withTargets, {
          status: "SCHEDULED",
          targets: withTargets
            ? [{ ...TARGET, status: "SCHEDULED" }]
            : [],
        }),
      );
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      await awaitLoaded(withTargets);
      expect(screen.queryByTestId("review-outcome-accepted")).toBeNull();
    },
  );

  it.each(BRANCHES)(
    "DOES render on a recorded PUBLIC_LINK approval — %s",
    async (_label, withTargets) => {
      stubFetch(
        makePost(withTargets, {
          status: "SCHEDULED",
          reviewDecidedVia: "PUBLIC_LINK",
          reviewDecidedAt: "2026-06-09T13:00:00.000Z",
          targets: withTargets ? [{ ...TARGET, status: "SCHEDULED" }] : [],
        }),
      );
      render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

      expect(
        await screen.findByTestId("review-outcome-accepted"),
      ).toBeInTheDocument();
    },
  );

  it("renders an approval's feedback alongside the accepted tag", async () => {
    stubFetch(
      makePost(true, {
        status: "SCHEDULED",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-06-09T13:00:00.000Z",
        reviewFeedback: "Great — punchier hook next time",
        targets: [{ ...TARGET, status: "SCHEDULED" }],
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId("review-outcome-accepted");
    expect(screen.getByTestId("review-outcome-feedback")).toHaveTextContent(
      "Great — punchier hook next time",
    );
    // An accepted post is going out; it must not offer to disturb that.
    expect(screen.queryByTestId("review-outcome-resubmit")).toBeNull();
  });

  it("renders NOTHING at all for an ordinary scheduled post with no decision and no note", async () => {
    stubFetch(
      makePost(true, {
        status: "SCHEDULED",
        targets: [{ ...TARGET, status: "SCHEDULED" }],
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await awaitLoaded(true);
    expect(screen.queryByTestId("review-outcome-panel")).toBeNull();
  });
});

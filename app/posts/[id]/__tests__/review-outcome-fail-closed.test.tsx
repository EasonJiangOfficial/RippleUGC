// @vitest-environment jsdom
/**
 * Post detail page — the REVIEW OUTCOME surface (owner scope addition,
 * 2026-07-30, with a screenshot).
 *
 * The owner sent a screenshot of a REJECTED post on this page with the
 * reviewer's feedback nowhere in sight, no way to re-upload the video, and no
 * way to send it back. The feedback WAS rendering — as a `BrandFeedbackCard`
 * ~700 lines down the page, beneath the metrics, the platform cards and the
 * view-tracking panel, i.e. below anything he would scroll to.
 *
 * So this suite pins the three things that were missing, on the REAL page
 * component:
 *   1. the denial and its feedback render at all;
 *   2. a denied post can REPLACE its video (`canEdit` is SCHEDULED-only, so the
 *      Replace control was absent exactly when it matters most);
 *   3. a denied post can be RESUBMITTED, with the same body the planner
 *      slide-out sends — and never in a way that touches a brand's gate.
 *
 * Both surfaces render the SAME `ReviewOutcomePanel`; see that component for
 * why this is deliberately not two implementations.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import PostDetailPage from "@/app/posts/[id]/page";

const { toastMock, routerMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
  routerMock: {
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "post-1" }),
  useRouter: () => routerMock,
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

// framer-motion → plain elements, passthroughs CACHED per tag (project
// memory: uncached Proxy mocks remount the subtree per render).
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

// Children with their own data fetching / heavy deps — out of scope here.
vi.mock("@/components/posts/PostCommentThread", () => ({
  PostCommentThread: () => null,
}));
vi.mock("@/components/posts/PostTranscriptCard", () => ({
  PostTranscriptCard: () => null,
}));
vi.mock("@/components/campaigns/UnlinkButton", () => ({
  UnlinkButton: () => null,
}));

function basePayload(over: Record<string, unknown>) {
  return {
    id: "post-1",
    description: "test caption",
    script: null,
    hashtags: null,
    firstComment: null,
    status: "REJECTED",
    rejectionReason: "Trim the intro",
    approvalDecision: null,
    scheduledAt: "2026-06-09T11:00:00.000Z",
    createdAt: "2026-06-08T11:00:00.000Z",
    video: null,
    campaign: null,
    targets: [],
    logs: [],
    engagementSessions: [],
    totalViews: 0,
    revenue: null,
    videoUrl: null,
    transcript: null,
    transcribedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

const fetchCalls: Array<{ url: string; method: string; body: string | null }> = [];

function stubFetch(payload: Record<string, unknown>) {
  fetchCalls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    fetchCalls.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body ? String(init.body) : null,
    });
    return { ok: true, status: 200, json: async () => payload };
  }) as unknown as typeof fetch;
}

describe("post detail page — ReviewOutcomePanel fail-closed attribution", () => {
  it("renders Ripple-team copy (never brand copy) when isBrandSponsored is absent from the payload", async () => {
    stubFetch(basePayload({})); // field omitted entirely

    render(<PostDetailPage />);

    expect(await screen.findByText("Denied by the Ripple team")).toBeTruthy();
    expect(screen.queryByText("Denied by the brand")).toBeNull();
  });

  it("renders Ripple-team copy when isBrandSponsored is explicitly null (stale/legacy row)", async () => {
    stubFetch(basePayload({ isBrandSponsored: null }));

    render(<PostDetailPage />);

    expect(await screen.findByText("Denied by the Ripple team")).toBeTruthy();
    expect(screen.queryByText("Denied by the brand")).toBeNull();
  });

  it("still renders Brand copy when isBrandSponsored is explicitly true (real brand campaigns unaffected)", async () => {
    stubFetch(basePayload({ isBrandSponsored: true }));

    render(<PostDetailPage />);

    expect(await screen.findByText("Denied by the brand")).toBeTruthy();
    expect(screen.queryByText("Denied by the Ripple team")).toBeNull();
  });
});

describe("post detail page — a denied post shows its feedback and a way forward", () => {
  it("renders the reviewer feedback in the warning (amber) tone", async () => {
    stubFetch(
      basePayload({
        reviewFeedback: "Re-shoot in landscape please",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-06-09T13:00:00.000Z",
      }),
    );

    render(<PostDetailPage />);

    const panel = await screen.findByTestId("review-outcome-feedback");
    expect(panel).toHaveTextContent("Re-shoot in landscape please");
    // Ripple x Linear redesign: the warning tone is --color-warning, not
    // Tailwind's amber-500. Same tone, one value per theme.
    expect(panel.className).toContain("var(--color-warning)");
    expect(panel.className).not.toContain("var(--color-danger)");
  });

  it("offers BOTH re-upload and resubmit on a denied post", async () => {
    stubFetch(basePayload({}));

    render(<PostDetailPage />);

    expect(await screen.findByTestId("review-outcome-replace")).toBeTruthy();
    expect(screen.getByTestId("review-outcome-resubmit")).toBeTruthy();
  });

  it("re-uploading is reachable — the Replace control renders on a REJECTED post", async () => {
    // `canEdit` is SCHEDULED-only, so this was absent exactly when the creator
    // most needs it. `canReplaceVideo` is the separate, narrower predicate.
    stubFetch(
      basePayload({
        video: {
          id: "vid-1",
          filename: "IMG_0110.MOV",
          storagePath: "p/IMG_0110.MOV",
          mimeType: "video/quicktime",
          sizeBytes: "48234496",
        },
      }),
    );

    render(<PostDetailPage />);

    expect(await screen.findByText("Replace Video")).toBeTruthy();
  });

  /**
   * A video the reviewer has NOT already decided on. `basePayload` has
   * `video: null`, and a videoless post can no longer be resubmitted at all
   * (there would be nothing for the reviewer to watch) — so a resubmit fixture
   * has to attach one, and it must differ from `reviewDecidedVideoId`.
   */
  const REPLACED_VIDEO = {
    video: {
      id: "vid-2",
      filename: "IMG_0111.MOV",
      storagePath: "p/IMG_0111.MOV",
      mimeType: "video/quicktime",
      sizeBytes: "48234496",
    },
    videoId: "vid-2",
    reviewDecidedVideoId: "vid-1",
  };

  it("resubmit PATCHes the explicit action, not a status move", async () => {
    stubFetch(basePayload(REPLACED_VIDEO));

    render(<PostDetailPage />);
    fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

    await waitFor(() => {
      const patch = fetchCalls.find((c) => c.method === "PATCH");
      expect(patch).toBeDefined();
      const body = JSON.parse(patch!.body!);
      // 2026-07-31: `REJECTED -> SCHEDULED` left USER_TRANSITIONS, so sending a
      // status here would 409. The route owns the hold AND the exit column
      // (`creatorRequireApproval`), which is what stops the two copies of this
      // control — here and in the planner slide-out — from drifting apart.
      expect(body.resubmitForReview).toBe(true);
      expect("status" in body).toBe(false);
      expect("creatorRequireApproval" in body).toBe(false);
    });
  });

  it("BLOCKS the resubmit while the decided video is still attached", async () => {
    // The owner's "I just hit resubmit without doing anything and it worked".
    stubFetch(
      basePayload({
        video: {
          id: "vid-1",
          filename: "IMG_0110.MOV",
          storagePath: "p/IMG_0110.MOV",
          mimeType: "video/quicktime",
          sizeBytes: "48234496",
        },
        videoId: "vid-1",
        reviewDecidedVideoId: "vid-1",
      }),
    );

    render(<PostDetailPage />);
    const button = await screen.findByTestId("review-outcome-resubmit");

    // Disabled, VISIBLE, and the reason on screen — a control that silently
    // vanishes reads as a bug.
    expect(button).toBeDisabled();
    expect(
      screen.getByTestId("review-outcome-resubmit-blocked"),
    ).toHaveTextContent(/replace the video/i);

    fireEvent.click(button);
    await waitFor(() => {
      expect(fetchCalls.some((c) => c.method === "PATCH")).toBe(false);
    });
  });

  it("still sends no creatorRequireApproval on a brand-gated post", async () => {
    stubFetch(
      basePayload({
        ...REPLACED_VIDEO,
        campaign: {
          id: "camp-1",
          name: "Brand Campaign",
          color: "#3b82f6",
          paymentPerVideo: null,
          viewBonuses: null,
          brandId: "brand-1",
        },
      }),
    );

    render(<PostDetailPage />);
    fireEvent.click(await screen.findByTestId("review-outcome-resubmit"));

    await waitFor(() => {
      const patch = fetchCalls.find((c) => c.method === "PATCH");
      expect(patch).toBeDefined();
      const body = JSON.parse(patch!.body!);
      expect("creatorRequireApproval" in body).toBe(false);
    });
  });
});

describe("post detail page — the ACCEPTED tag needs a recorded decision (#1173)", () => {
  it("does NOT render for a post that merely reached SCHEDULED", async () => {
    stubFetch(basePayload({ status: "SCHEDULED", rejectionReason: null }));

    render(<PostDetailPage />);

    await screen.findByText("test caption");
    expect(screen.queryByTestId("review-outcome-accepted")).toBeNull();
    expect(screen.queryByTestId("review-outcome-panel")).toBeNull();
  });

  it("DOES render on a recorded PUBLIC_LINK approval", async () => {
    stubFetch(
      basePayload({
        status: "SCHEDULED",
        rejectionReason: null,
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-06-09T13:00:00.000Z",
      }),
    );

    render(<PostDetailPage />);

    expect(await screen.findByTestId("review-outcome-accepted")).toBeTruthy();
    // An accepted post is on its way out; it must not offer to disturb that.
    expect(screen.queryByTestId("review-outcome-resubmit")).toBeNull();
  });
});

 describe("pending approval recovery", () => {
  it("links a ready self-held post to its actual planner review without another approval mutation", async () => {
   stubFetch(basePayload({status:"PENDING_APPROVAL", rejectionReason:null, creatorRequireApproval:true, approvalReady:true}));
   render(<PostDetailPage />);
   expect(await screen.findByText("Your final video is ready for review. Open it in the planner to approve and schedule it.")).toBeTruthy();
   expect(screen.getByRole("link",{name:"Open in planner"}).getAttribute("href")).toBe("/posts/create?tab=planner&post=post-1");
   expect(fetchCalls.every(c=>c.method==="GET")).toBe(true);
  });
  it.each([false, undefined])("never offers approval when final footage is not confirmed: %s", async ready => {
   stubFetch(basePayload({status:"PENDING_APPROVAL", rejectionReason:null, creatorRequireApproval:true, approvalReady:ready}));
   render(<PostDetailPage />);
   expect(await screen.findByText("Approval is waiting for the final video. Open the planner to check the footage and editing status.")).toBeTruthy();
   expect(screen.queryByRole("button", {name:/approve/i})).toBeNull();
   expect(screen.queryByText(/final video is ready/i)).toBeNull();
   expect(fetchCalls.every(c=>c.method==="GET")).toBe(true);
  });
  it("explains a brand-held review without claiming the creator can release it", async () => {
   stubFetch(basePayload({status:"PENDING_APPROVAL", rejectionReason:null, creatorRequireApproval:true, approvalReady:true, campaign:{id:"c",name:"Brand deal",brandId:"b"}}));
   render(<PostDetailPage />);
   expect(await screen.findByText("This video is waiting for your brand’s review. Open the planner to see its review status.")).toBeTruthy();
   expect(screen.queryByText(/approve and schedule it/i)).toBeNull();
  });
 });

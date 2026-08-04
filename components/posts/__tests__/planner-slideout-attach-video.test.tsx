// @vitest-environment jsdom
/**
 * PlannerSlideout — the ATTACH path for a post that has no video.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS.
 *
 * Owner 2026-08-02 asked for the row's "+ Attach video" link to be removed.
 * Removing it alone would have STRANDED a real production state. A SCHEDULED
 * post with targets and no video renders through `renderExistingPost()`
 * (`isBlankDraftMode` is `targets.length === 0`, so the compose form's uploader
 * is unreachable for it), and every video control in that branch was gated on
 * `existingPost.video`:
 *
 *   · the "Replace" button lives INSIDE the video-preview card, and
 *   · `showReplace` was otherwise only ever set by ReviewOutcomePanel, which
 *     returns null unless the post was denied / accepted / has feedback.
 *
 * So the slide-out offered NO way to attach, and the deleted row link was the
 * only one. These tests pin the replacement path down in both directions: the
 * card must be there when there is no video, and must NOT appear when there
 * already is one (that stays "Replace").
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { ATTACH_VIDEO_LABEL, MANUAL_FILL_HINT } from "@/lib/planner/drive-fill";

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

const TARGET = {
  id: "t-1",
  status: "SCHEDULED",
  publishedAt: null,
  viewCount: null,
  platformPostId: null,
  connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" },
  metrics: null,
};

/**
 * The production shape this whole file is about: a real SCHEDULED post that
 * HAS a publish target (so it takes the existing-post branch, not the compose
 * form) and NO video.
 */
function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: false,
    targets: [TARGET],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
    ...overrides,
  };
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
    existingPostId: "post-1",
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function stubFetch(post: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("a videoless SCHEDULED post is NOT a dead end", () => {
  it("offers an attach affordance in the slide-out", async () => {
    stubFetch(makePost());
    render(<PlannerSlideout {...slideoutProps()} />);

    const card = await screen.findByTestId("attach-video-empty-state");
    expect(card).toHaveTextContent("No video attached yet");
    expect(card).toHaveTextContent(MANUAL_FILL_HINT);
    expect(
      screen.getByRole("button", { name: new RegExp(ATTACH_VIDEO_LABEL, "i") }),
    ).toBeInTheDocument();
  });

  it("opens the real upload + Drive panel when that affordance is used", async () => {
    stubFetch(makePost());
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByTestId("attach-video-empty-state");
    // The panel is NOT open until asked for.
    expect(screen.queryByText("Click to select video")).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(ATTACH_VIDEO_LABEL, "i") }),
    );

    // The SAME panel the replace flow uses — file upload and Google Drive,
    // both of which PATCH videoId. No second uploader was introduced.
    await waitFor(() => {
      expect(screen.getByText("Click to select video")).toBeInTheDocument();
    });
    expect(screen.getByText("Google Drive")).toBeInTheDocument();
  });

  it('labels the Drive submit "Attach", not "Replace", when nothing is attached', async () => {
    stubFetch(makePost());
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByTestId("attach-video-empty-state");
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(ATTACH_VIDEO_LABEL, "i") }),
    );
    await waitFor(() => {
      expect(screen.getByText("Google Drive")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("Google Drive"));

    expect(screen.getByRole("button", { name: "Attach" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Replace" }),
    ).not.toBeInTheDocument();
  });
});

describe("the attach card is scoped to the state that needs it", () => {
  it("does not appear once a video IS attached — that stays Replace", async () => {
    stubFetch(
      makePost({
        video: {
          id: "vid-1",
          filename: "serum.mp4",
          sizeBytes: "1048576",
          mimeType: "video/mp4",
        },
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("serum.mp4");
    expect(
      screen.queryByTestId("attach-video-empty-state"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Replace")).toBeInTheDocument();
  });

  it("does not appear on a post the creator may not edit", async () => {
    // PUBLISHED is outside `canReplaceVideo` (SCHEDULED | self-held |
    // REJECTED). Offering "attach a video" on a published post would be a
    // control that cannot succeed server-side.
    stubFetch(makePost({ status: "PUBLISHED" }));
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("Personal Brand");
    await waitFor(() => {
      expect(
        screen.queryByTestId("attach-video-empty-state"),
      ).not.toBeInTheDocument();
    });
  });
});

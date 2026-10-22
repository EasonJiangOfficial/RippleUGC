// @vitest-environment jsdom
/**
 * PlannerSlideout — the HELD-POST view (R4).
 *
 * Before this change a PENDING_APPROVAL post in the slideout was a dead end: it
 * rendered a grey "default" badge (`STATUS_BADGE_VARIANT` had no key for the
 * status), `canEdit` was `status === "SCHEDULED"` so nothing could be edited,
 * and there was no release control anywhere in the file. That was survivable
 * only because no creator-owned post could reach PENDING_APPROVAL. The creator
 * approval toggle makes it the normal state of a freshly composed post, so the
 * release control is the feature, not a polish item.
 *
 * A brand-held post must NOT get the creator release button — `/self-approve`
 * would 404 on it, and offering an action that cannot succeed is worse than
 * offering none.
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

/**
 * A HELD post with a real target — targets must be non-empty or the component
 * enters blank-draft mode and renders the create form instead of this view.
 */
function makeHeldPost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "PENDING_APPROVAL",
    rejectionReason: null,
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
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6" },
    creatorRequireApproval: true,
    approvalReady: true,
    targets: [
      {
        id: "t-1",
        status: "PENDING_APPROVAL",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: {
          id: "acc-ig-1",
          platform: "INSTAGRAM",
          username: "iggy",
        },
        metrics: null,
      },
    ],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...overrides,
  };
}

const fetchCalls: Array<{ url: string; method: string }> = [];

function stubFetch(post: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      fetchCalls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
      if (url.includes("/self-approve")) {
        return { ok: true, json: async () => ({ ok: true }) };
      }
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post };
      }
      return { ok: false, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  fetchCalls.length = 0;
  vi.unstubAllGlobals();
});

describe("PlannerSlideout — a SELF-held post can be released", () => {
  it.each([
    { video: null, videoId: null },
    { videoId: "vid-1", creativePhase: "EDITING" },
    { videoId: "vid-1", editedVideoId: "final-2" },
  ])("does not offer approval before the final video is ready: %j", async (unfinished) => {
    stubFetch(makeHeldPost({ ...unfinished, approvalReady: false }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByText("Personal Brand");
    expect(screen.queryByTestId("self-approve-button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("self-held-banner")).not.toBeInTheDocument();
  });

  it("shows the waiting-for-approval banner and the release button", async () => {
    stubFetch(makeHeldPost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByTestId("self-held-banner");
    expect(screen.getByTestId("self-approve-button")).toBeInTheDocument();
    expect(screen.getByTestId("self-held-banner").textContent).not.toMatch(/spends/i);
  });

  // Spec change 2026-10-21: credits are for editing only, so even an old
  // boosted self-held post no longer says approving spends credits.
  it("an old boosted self-held post says nothing about credits", async () => {
    stubFetch(makeHeldPost({ premiumRail: true }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    const banner = await screen.findByTestId("self-held-banner");
    expect(banner.textContent).not.toMatch(/spends/i);
    expect(banner.textContent).not.toMatch(/credit/i);
  });

  it("the release button POSTs to /self-approve", async () => {
    stubFetch(makeHeldPost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId("self-approve-button"));

    await waitFor(() =>
      expect(
        fetchCalls.some(
          (c) => c.url.includes("/api/posts/post-1/self-approve") && c.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("renders a WARNING badge, not the old grey default", async () => {
    stubFetch(makeHeldPost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // `statusLabel` humanises the underscore. Both the post badge and the
    // per-target badge read from STATUS_BADGE_VARIANT, so both must be amber —
    // assert on every one of them rather than picking one.
    const badges = await screen.findAllByText("PENDING APPROVAL");
    expect(badges.length).toBeGreaterThan(0);
    // The Badge component's "warning" variant now paints the --color-warning
    // TOKEN (it was a hand-paired amber literal until components/ui/Badge.tsx
    // moved onto the semantic tokens). Still asserted on the painted class
    // rather than the variant name, so a silent fallback to `default` fails
    // here — which is the whole point of this test.
    for (const badge of badges) {
      expect(badge.className).toContain("--color-warning");
      // …and explicitly NOT the neutral default it used to fall back to.
      expect(badge.className).not.toContain("--surface-hover");
    }
  });
});

describe("PlannerSlideout — a BRAND-held post gets NO creator release control", () => {
  it("no banner and no button when creatorRequireApproval is absent", async () => {
    stubFetch(makeHeldPost({ creatorRequireApproval: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // The badge still renders (the status is real); the release affordance
    // must not.
    await screen.findAllByText("PENDING APPROVAL");
    expect(screen.queryByTestId("self-held-banner")).toBeNull();
    expect(screen.queryByTestId("self-approve-button")).toBeNull();
  });

  it("no release control on a post that is not held at all", async () => {
    stubFetch(makeHeldPost({ status: "SCHEDULED" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findAllByText("SCHEDULED");
    expect(screen.queryByTestId("self-held-banner")).toBeNull();
  });
});

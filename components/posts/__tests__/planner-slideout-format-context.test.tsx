// @vitest-environment jsdom
/**
 * Ultra viral-script P3 — format-context section in PlannerSlideout.
 *
 * Covers both render paths the slideout uses for an existing post:
 *   - the blank-draft path (renderCreateForm — a fresh script-drop row with
 *     no video/targets attached yet, the common state before filming), and
 *   - the full existing-post path (renderExistingPost — video attached).
 *
 * Negative cases: no trendingFormatId -> no section at all; trendingFormatId
 * set but the server didn't join a format (deleted/unpublished) -> no
 * section either.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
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

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Hot hook from inspiration",
    script: "This changed my routine in 7 days.",
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...overrides,
  };
}

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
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
      return { ok: false, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("PlannerSlideout — format context (P3)", () => {
  it("blank-draft path (no video/targets): renders format name + why-line", async () => {
    stubFetch(
      makePost({
        trendingFormatId: "fmt-1",
        trendingFormat: { name: "POV Hook", description: "Grabs attention fast." },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const section = await screen.findByTestId("format-context-section");
    expect(section.textContent).toContain("POV Hook");
    expect(section.textContent).toContain("Grabs attention fast.");
  });

  it("full existing-post path (video + targets): renders format name + why-line", async () => {
    stubFetch(
      makePost({
        video: { id: "v1", filename: "clip.mp4", sizeBytes: "1000", mimeType: "video/mp4" },
        // A target exits blank-draft mode (create form) into existing-post view.
        targets: [
          {
            id: "tgt-1",
            status: "SCHEDULED",
            publishedAt: null,
            viewCount: null,
            platformPostId: null,
            connectedAccount: { id: "acc-1", platform: "TIKTOK", username: "creator1" },
            metrics: null,
            tiktokPrivacyLevel: null,
            tiktokAllowComment: false,
            tiktokAllowDuet: false,
            tiktokAllowStitch: false,
            tiktokIsBrandOrganic: false,
            tiktokIsBrandedContent: false,
            igTrialReelType: null,
          },
        ],
        trendingFormatId: "fmt-2",
        trendingFormat: { name: "Transformation", description: "Before/after builds anticipation." },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const section = await screen.findByTestId("format-context-section");
    expect(section.textContent).toContain("Transformation");
    expect(section.textContent).toContain("Before/after builds anticipation.");
  });

  it("falls back to the extracted script hook when the format's description is empty", async () => {
    stubFetch(
      makePost({
        script: "This changed my routine in 7 days. More below.",
        trendingFormatId: "fmt-3",
        trendingFormat: { name: "Transformation", description: "" },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const section = await screen.findByTestId("format-context-section");
    expect(section.textContent).toContain("Transformation");
    expect(section.textContent).toContain("This changed my routine in 7 days.");
  });

  it("renders NO section for a post with no trendingFormatId", async () => {
    stubFetch(makePost({ trendingFormatId: null, trendingFormat: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // Caption is a single-line <input> (owner request 2026-07-22,
    // presentation-only) — query its value, not text-node content.
    await screen.findByDisplayValue("Hot hook from inspiration");
    expect(screen.queryByTestId("format-context-section")).toBeNull();
  });

  it("renders NO section when trendingFormatId is set but the server didn't join a format", async () => {
    stubFetch(makePost({ trendingFormatId: "fmt-deleted", trendingFormat: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // Caption is a single-line <input> (owner request 2026-07-22,
    // presentation-only) — query its value, not text-node content.
    await screen.findByDisplayValue("Hot hook from inspiration");
    expect(screen.queryByTestId("format-context-section")).toBeNull();
  });

  it("create mode (no existingPostId at all): renders no section", () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    expect(screen.queryByTestId("format-context-section")).toBeNull();
  });
});

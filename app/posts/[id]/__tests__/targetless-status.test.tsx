// @vitest-environment jsdom
/**
 * Task #129 — post detail page: a SCHEDULED post with zero targets must not
 * read as scheduled (a promise the publish path will never keep — the
 * worker's `targets.length > 0` precondition skips it outright). It must
 * read as an actionable "Incomplete" pill, unless it's genuinely
 * mid-pipeline (videoless + an active-production marker) per
 * lib/posts/recover-scheduled.ts's shared predicate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import PostDetailPage from "@/app/posts/[id]/page";
import { TARGETLESS_INCOMPLETE_LABEL } from "@/lib/posts/targetless-status";

const { toastMock, routerMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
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

vi.mock("@/components/posts/PostCommentThread", () => ({ PostCommentThread: () => null }));
vi.mock("@/components/posts/PostTranscriptCard", () => ({ PostTranscriptCard: () => null }));
vi.mock("@/components/campaigns/UnlinkButton", () => ({ UnlinkButton: () => null }));

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "test caption",
    script: null,
    hashtags: null,
    firstComment: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2099-06-09T11:00:00.000Z",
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
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function stubFetch(payload: unknown) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/api/posts/post-1")) {
      return { ok: true, status: 200, json: async () => payload } as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

describe("post detail page — targetless-incomplete display", () => {
  it("does NOT show the raw SCHEDULED text for a finished video with zero targets", async () => {
    stubFetch(
      makePayload({
        video: {
          id: "v1",
          filename: "clip.mp4",
          storagePath: "path/clip.mp4",
          mimeType: "video/mp4",
          sizeBytes: "12345",
        },
      }),
    );
    render(<PostDetailPage />);
    await screen.findByText(TARGETLESS_INCOMPLETE_LABEL);
    expect(screen.queryByText("Scheduled")).toBeNull();
    // The raw enum is gone from this page entirely (publishing-14), so assert
    // its absence too rather than leaving this case quietly vacuous.
    expect(screen.queryByText("SCHEDULED")).toBeNull();
  });

  it("shows an actionable reason in the pill's title", async () => {
    stubFetch(
      makePayload({
        video: {
          id: "v1",
          filename: "clip.mp4",
          storagePath: "path/clip.mp4",
          mimeType: "video/mp4",
          sizeBytes: "12345",
        },
      }),
    );
    render(<PostDetailPage />);
    const pill = await screen.findByText(TARGETLESS_INCOMPLETE_LABEL);
    expect(pill.closest("span")?.getAttribute("title")?.toLowerCase()).toContain(
      "account",
    );
  });

  it("does NOT mislabel a genuinely mid-pipeline row (videoless + a live campaign) as incomplete", async () => {
    stubFetch(
      makePayload({
        campaignId: "camp-1",
        campaign: { id: "camp-1", name: "Main", color: "#3366ff", paymentPerVideo: null, viewBonuses: null },
      }),
    );
    render(<PostDetailPage />);
    await screen.findByText("Scheduled");
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
  });

  it("flips back to the normal SCHEDULED badge once a target is attached", async () => {
    stubFetch(
      makePayload({
        video: {
          id: "v1",
          filename: "clip.mp4",
          storagePath: "path/clip.mp4",
          mimeType: "video/mp4",
          sizeBytes: "12345",
        },
        targets: [
          {
            id: "t1",
            platformPostId: null,
            status: "SCHEDULED",
            publishedAt: null,
            viewCount: null,
            connectedAccount: { platform: "TIKTOK", username: "creator" },
            metrics: null,
          },
        ],
      }),
    );
    render(<PostDetailPage />);
    // Two legitimate "Scheduled" texts once a target exists: the header
    // post-status badge AND the per-target status badge.
    //
    // ⚠️ WAS "SCHEDULED". publishing-14: this page printed the Prisma enum at
    // creators — on the very page the "post partially published" e-mail links
    // them to — so both badges now render a label. The ruling moved; the
    // assertion moved with it. The behaviour under test (the badge comes back
    // once a target exists) is unchanged.
    await screen.findAllByText("Scheduled");
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
  });
});

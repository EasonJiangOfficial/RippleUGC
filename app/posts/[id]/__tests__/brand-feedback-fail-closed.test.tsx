// @vitest-environment jsdom
/**
 * Post detail page — BrandFeedbackCard's isBrandSponsored wiring must fail
 * CLOSED, not open.
 *
 * post.isBrandSponsored is only present on payloads that actually resolved a
 * brand relationship (task #31, panel-flagged after #774: brand-null Ultra
 * own-content campaigns now mint editor tasks). A missing/stale field must
 * never default to brand copy — that would misattribute a Ripple-team
 * decision to "the brand", which is what `?? true` used to do. This test
 * pins the fail-closed default end-to-end through the real page component,
 * matching isBrandSponsoredCampaign's fail-closed convention
 * (lib/posts/warmup-gate.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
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

describe("post detail page — BrandFeedbackCard fail-closed default", () => {
  it("renders Ripple-team copy (never brand copy) when isBrandSponsored is absent from the payload", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => basePayload({}), // field omitted entirely
    })) as unknown as typeof fetch;

    render(<PostDetailPage />);

    expect(await screen.findByText("Ripple team feedback")).toBeTruthy();
    expect(screen.queryByText("Brand feedback")).toBeNull();
  });

  it("renders Ripple-team copy when isBrandSponsored is explicitly null (stale/legacy row)", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => basePayload({ isBrandSponsored: null }),
    })) as unknown as typeof fetch;

    render(<PostDetailPage />);

    expect(await screen.findByText("Ripple team feedback")).toBeTruthy();
    expect(screen.queryByText("Brand feedback")).toBeNull();
  });

  it("still renders Brand copy when isBrandSponsored is explicitly true (real brand campaigns unaffected)", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => basePayload({ isBrandSponsored: true }),
    })) as unknown as typeof fetch;

    render(<PostDetailPage />);

    expect(await screen.findByText("Brand feedback")).toBeTruthy();
    expect(screen.queryByText("Ripple team feedback")).toBeNull();
  });
});

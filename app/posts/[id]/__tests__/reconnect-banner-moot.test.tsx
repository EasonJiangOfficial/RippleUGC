// @vitest-environment jsdom
/**
 * Post detail page — the account-reconnect banner must reflect CURRENT
 * state, not log history.
 *
 * Follow-on to the merged fix in #1168 (stopped a transient Page-permission
 * error from LATCHING `needsReauthAt`), but left the *banner* keyed purely on
 * whether an ERROR log had ever been written — no success/current-status
 * exit. Production scenario: Facebook fails once (an advisory, transient
 * Page-permission error), a retry succeeds, the post reaches PUBLISHED — the
 * stale ERROR log must stop making the page tell the creator to reconnect.
 *
 * lib/posts/session-invalidated.ts#isReconnectNoticeMootForPostStatus is the
 * CURRENT-status exit; this test pins that the post-detail page actually
 * gates AccountReconnectBanner on it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import PostDetailPage from "@/app/posts/[id]/page";

const { routerMock } = vi.hoisted(() => ({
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
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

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

// Real ERROR log the classifier keys on — a genuine session-invalidated shape.
const STALE_RECONNECT_LOG = {
  id: "log-1",
  level: "ERROR",
  message:
    "Recovered stuck FACEBOOK @creator — PFM reports failure: Error validating access token: The session has been invalidated",
  createdAt: "2026-06-09T10:00:00.000Z",
};

function basePayload(overrides: Record<string, unknown>) {
  return {
    id: "post-1",
    description: "test caption",
    script: null,
    hashtags: null,
    firstComment: null,
    rejectionReason: null,
    scheduledAt: "2026-06-09T11:00:00.000Z",
    createdAt: "2026-06-08T11:00:00.000Z",
    video: null,
    campaign: null,
    targets: [
      {
        id: "t-fb",
        platformPostId: "fbpost1",
        status: "PUBLISHED",
        publishedAt: "2026-06-09T12:00:00.000Z",
        viewCount: 10,
        connectedAccount: { platform: "FACEBOOK", username: "creator" },
        metrics: null,
      },
    ],
    logs: [STALE_RECONNECT_LOG],
    engagementSessions: [],
    totalViews: 10,
    revenue: null,
    videoUrl: null,
    transcript: null,
    transcribedAt: null,
    ...overrides,
  };
}

function mockFetchOnce(payload: unknown) {
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("post detail page — reconnect banner reflects CURRENT state", () => {
  it("does NOT render the reconnect banner once the post is fully PUBLISHED, even with a stale ERROR log", async () => {
    mockFetchOnce(basePayload({ status: "PUBLISHED" }));
    render(<PostDetailPage />);

    // Wait for the page to finish its initial render/fetch.
    await screen.findByText("test caption");

    expect(screen.queryByText(/Reconnect Facebook to publish/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /Go to Accounts/i })).toBeNull();
  });

  it("still renders the reconnect banner while the post is genuinely unresolved (FAILED)", async () => {
    mockFetchOnce(
      basePayload({
        status: "FAILED",
        targets: [
          {
            id: "t-fb",
            platformPostId: null,
            status: "FAILED",
            publishedAt: null,
            viewCount: null,
            connectedAccount: { platform: "FACEBOOK", username: "creator" },
            metrics: null,
          },
        ],
      }),
    );
    render(<PostDetailPage />);
    await screen.findByText("test caption");

    expect(screen.getByText(/Reconnect Facebook to publish/i)).toBeInTheDocument();
  });
});

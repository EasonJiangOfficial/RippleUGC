// @vitest-environment jsdom
/**
 * Post detail page — platform target cards click through to the live post.
 *
 * The per-platform rows must REUSE lib/platform-display's getPlatformPostUrl
 * (IG reel / TikTok video / YouTube short link / FB reel) — the real helper
 * is NOT mocked here, so these assertions pin the exact URL shapes:
 *
 *   - a PUBLISHED target with a platformPostId renders an external
 *     <a target="_blank" rel="noopener noreferrer"> per platform;
 *   - a FAILED target renders plain text (no anchor);
 *   - a PUBLISHED target WITHOUT a platformPostId (legacy row) stays plain.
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

// ─── Fixture payload ─────────────────────────────────────────────────────────

function target(over: {
  id: string;
  platform: string;
  username: string;
  status: string;
  platformPostId: string | null;
}) {
  return {
    id: over.id,
    platformPostId: over.platformPostId,
    status: over.status,
    publishedAt: over.status === "PUBLISHED" ? "2026-06-09T12:00:00.000Z" : null,
    viewCount: 100,
    connectedAccount: { platform: over.platform, username: over.username },
    metrics: null,
  };
}

const POST_PAYLOAD = {
  id: "post-1",
  description: "test caption",
  script: null,
  hashtags: null,
  firstComment: null,
  // PARTIALLY_PUBLISHED is terminal (no polling) and does NOT mount the
  // Instagram Insights section — keeps this test to one GET.
  status: "PARTIALLY_PUBLISHED",
  rejectionReason: null,
  scheduledAt: "2026-06-09T11:00:00.000Z",
  createdAt: "2026-06-08T11:00:00.000Z",
  video: null,
  campaign: null,
  targets: [
    target({
      id: "t-ig",
      platform: "INSTAGRAM",
      username: "iggy",
      status: "PUBLISHED",
      platformPostId: "IGREEL1",
    }),
    target({
      id: "t-tt",
      platform: "TIKTOK",
      username: "tokky",
      status: "PUBLISHED",
      platformPostId: "7421000",
    }),
    target({
      id: "t-yt",
      platform: "YOUTUBE",
      username: "tubey",
      status: "PUBLISHED",
      platformPostId: "ytvid1",
    }),
    target({
      id: "t-fb",
      platform: "FACEBOOK",
      username: "facey",
      status: "PUBLISHED",
      platformPostId: "fbreel9",
    }),
    target({
      id: "t-failed",
      platform: "TIKTOK",
      username: "faily",
      status: "FAILED",
      platformPostId: null,
    }),
    target({
      id: "t-legacy",
      platform: "INSTAGRAM",
      username: "legacy",
      status: "PUBLISHED",
      platformPostId: null,
    }),
  ],
  logs: [],
  engagementSessions: [],
  totalViews: 500,
  revenue: null,
  videoUrl: null,
  transcript: null,
  transcribedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => POST_PAYLOAD,
  })) as unknown as typeof fetch;
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("post detail page — platform card click-through", () => {
  it.each(["verified", "missing", "cancelled"])("Swello %s receipt never uses the native-ID fallback", async mode => {
    const payload = { ...POST_PAYLOAD, publishTransport: "SWELLO", targets: [{ ...POST_PAYLOAD.targets[0], status: mode === "cancelled" ? "CANCELLED" : "PUBLISHED", platformPostId: "instagram_provider_id", providerStatus: mode === "verified" ? "posted" : null, providerPermalink: mode === "verified" ? "https://www.instagram.com/reel/verified/" : null, remoteScheduledFor: "2026-06-09T11:17:00.000Z" }] };
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => payload })) as unknown as typeof fetch;
    render(<PostDetailPage />);
    await screen.findByText("@iggy");
    const link = screen.queryByRole("link", { name: /@iggy/ });
    if (mode === "verified") {
      expect(link).toHaveAttribute("href", "https://www.instagram.com/reel/verified/");
      expect(screen.getByLabelText(/INSTAGRAM.*@iggy.*posted/)).toBeInTheDocument();
    } else expect(link).toBeNull();
  });
  it("links each PUBLISHED target to its live post via the shared URL builder", async () => {
    render(<PostDetailPage />);

    const igLink = await screen.findByRole("link", { name: /@iggy/ });
    expect(igLink).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/IGREEL1/",
    );

    const ttLink = screen.getByRole("link", { name: /@tokky/ });
    expect(ttLink).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@tokky/video/7421000",
    );

    const ytLink = screen.getByRole("link", { name: /@tubey/ });
    expect(ytLink).toHaveAttribute("href", "https://youtu.be/ytvid1");

    const fbLink = screen.getByRole("link", { name: /@facey/ });
    expect(fbLink).toHaveAttribute(
      "href",
      "https://www.facebook.com/reel/fbreel9",
    );

    // External-link affordances: new tab + no opener leakage.
    for (const link of [igLink, ttLink, ytLink, fbLink]) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("does NOT link a FAILED target", async () => {
    render(<PostDetailPage />);
    const failed = await screen.findByText("@faily");
    expect(failed.closest("a")).toBeNull();
    expect(screen.queryByRole("link", { name: /@faily/ })).toBeNull();
  });

  it("shows Retry on a FAILED target and POSTs to the retry endpoint", async () => {
    render(<PostDetailPage />);
    await screen.findByText("@faily");

    const retry = screen.getByRole("button", { name: /retry/i });
    fireEvent.click(retry);

    await waitFor(() => {
      const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls;
      const posted = calls.find(
        (c) =>
          String(c[0]) === "/api/posts/post-1/retry-target" &&
          c[1]?.method === "POST",
      );
      expect(posted).toBeTruthy();
      expect(JSON.parse(String(posted![1]!.body))).toEqual({
        targetId: "t-failed",
      });
    });
    // No Retry on the published rows: exactly one button existed.
    expect(screen.getAllByRole("button", { name: /retry/i })).toHaveLength(1);
  });

  it("does NOT link a PUBLISHED target that has no platformPostId", async () => {
    render(<PostDetailPage />);
    const legacy = await screen.findByText("@legacy");
    expect(legacy.closest("a")).toBeNull();
  });
});

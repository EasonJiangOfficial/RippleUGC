// @vitest-environment jsdom
/**
 * Post detail page — "Platform Performance" must not fabricate a measured zero.
 *
 * MONEY PATH. `PlatformPost.viewCount` is `Int @default(0)` with no null
 * state, so a target that never received a provider reading is stored as 0.
 * Printing that 0 tells a creator their video got zero views on a platform
 * nobody ever measured — and the drill-down at
 * app/finances/video/[campaignId]/[videoId] already renders `—` for the very
 * same row, so the two surfaces used to disagree one navigation apart.
 *
 * The single agreed definition is `formatViewCount` in lib/format-views.ts.
 * This test pins that the per-target view cell routes through it, and that
 * the ADJACENT numbers do not: likes/comments keep their own formatter (a
 * zero there is not a money input) and the header total is an AGGREGATE,
 * where a dash would hide data rather than reveal its absence.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import PostDetailPage from "@/app/posts/[id]/page";
import { NO_VIEW_READING } from "@/lib/format-views";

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

const POST_PAYLOAD = {
  id: "post-1",
  description: "test caption",
  script: null,
  hashtags: null,
  firstComment: null,
  status: "PARTIALLY_PUBLISHED",
  rejectionReason: null,
  scheduledAt: "2026-06-09T11:00:00.000Z",
  createdAt: "2026-06-08T11:00:00.000Z",
  video: null,
  campaign: null,
  targets: [
    {
      // Never measured: viewCount 0, no metrics row at all.
      id: "t-unmeasured",
      platformPostId: "IGREEL1",
      status: "PUBLISHED",
      publishedAt: "2026-06-09T12:00:00.000Z",
      viewCount: 0,
      connectedAccount: { platform: "INSTAGRAM", username: "zeroguy" },
      metrics: null,
    },
    {
      // Genuinely measured — must still print a compact number.
      id: "t-measured",
      platformPostId: "7421000",
      status: "PUBLISHED",
      publishedAt: "2026-06-09T12:00:00.000Z",
      viewCount: 0,
      connectedAccount: { platform: "TIKTOK", username: "tokky" },
      metrics: { viewCount: 1_200, likeCount: 0, commentCount: 0 },
    },
  ],
  logs: [],
  engagementSessions: [],
  totalViews: 1_200,
  revenue: null,
  videoUrl: null,
  transcript: null,
  transcribedAt: null,
};

/** The Platform Performance card element. */
function platformCard(container: HTMLElement): HTMLElement {
  const heading = Array.from(container.querySelectorAll("h3")).find(
    (h) => h.textContent === "Platform Performance",
  );
  expect(heading, "Platform Performance card not rendered").toBeTruthy();
  return heading!.parentElement as HTMLElement;
}

/** Text of every per-target view cell in that card, in DOM order. */
function perTargetViewCells(container: HTMLElement): string[] {
  return Array.from(platformCard(container).querySelectorAll(".lucide-eye")).map(
    (icon) => (icon.parentElement?.textContent ?? "").trim(),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => POST_PAYLOAD,
  })) as unknown as typeof fetch;
});

describe("post detail — per-target view count", () => {
  it("renders a dash, never the digit 0, for a target that was never measured", async () => {
    const { container } = render(<PostDetailPage />);
    await screen.findByText("@zeroguy");

    const cells = perTargetViewCells(container);
    expect(cells).toEqual([NO_VIEW_READING, "1.2K"]);
    // The literal defect: a fabricated, measured-looking zero.
    expect(cells[0]).not.toBe("0");
    expect(cells[0]).not.toMatch(/\d/);
  });

  it("leaves likes and comments on their own formatter", async () => {
    const { container } = render(<PostDetailPage />);
    await screen.findByText("@zeroguy");
    // Both targets report 0 likes and 0 comments: four literal zeros remain
    // inside the card, untouched by the view-count rule.
    const zeros = Array.from(
      platformCard(container).querySelectorAll("span"),
    ).filter((s) => s.textContent === "0");
    expect(zeros).toHaveLength(4);
  });

  /**
   * `PostTarget.viewCount` is write-dead — PR #1553 deleted its only writer,
   * which was a creator-writable PATCH that fed pay. This cell used to read it
   * as `target.metrics?.viewCount ?? target.viewCount ?? 0`, so the dead
   * column could still put a number on screen (and, through the same
   * expression in the route's `bestPlatformViews`, into a revenue figure).
   */
  it("ignores the write-dead PostTarget.viewCount entirely", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ...POST_PAYLOAD,
        targets: [
          {
            ...POST_PAYLOAD.targets[0],
            // The dead column, non-zero. No metrics row: no reading landed.
            viewCount: 4242,
            metrics: null,
          },
        ],
        totalViews: 0,
      }),
    })) as unknown as typeof fetch;

    const { container } = render(<PostDetailPage />);
    await screen.findByText("@zeroguy");

    const cells = perTargetViewCells(container);
    expect(cells).toEqual([NO_VIEW_READING]);
    expect(cells[0]).not.toContain("4242");
  });

  it("leaves the AGGREGATE total views alone", async () => {
    const { container } = render(<PostDetailPage />);
    await screen.findByText("@zeroguy");
    // Header stat card: a sum across targets stays a number.
    const total = Array.from(container.querySelectorAll("p")).find(
      (p) => p.textContent === "1.2K",
    );
    expect(total).toBeTruthy();
  });
});

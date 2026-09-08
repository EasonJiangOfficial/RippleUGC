// @vitest-environment jsdom
/**
 * Post detail page — platform target row: mobile overflow + icon/label
 * platform agreement.
 *
 * Owner report: on a phone the row (icon + handle + FAILED badge + Retry +
 * view/like metrics) overflowed the card — Retry got clipped at its right
 * edge and the view/like counts spilled off the card entirely. A second
 * defect in the same screenshot: the platform ICON rendered TikTok's glyph
 * while the adjacent label read "Facebook".
 *
 * Root cause of the icon/label mismatch (see app/posts/[id]/page.tsx's local
 * `PlatformIcon` helper): both the icon and the label are derived from the
 * SAME source, target.connectedAccount.platform — there is no independent
 * "target platform" field in PostTarget (confirmed against prisma/schema.prisma
 * and the GET /api/posts/[id] route, which only ever joins
 * `connectedAccount.platform`). The bug was that `PlatformIcon`'s
 * instagram/youtube/else branching had no FACEBOOK case, so FACEBOOK targets
 * silently fell into the "else" bucket and rendered the TikTok glyph — the
 * label (which reads connectedAccount.platform directly, no branching) was
 * always correct. Tests below assert the icon now agrees with the label for
 * both FACEBOOK and TIKTOK targets.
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

const LONG_HANDLE = "a".repeat(40);
const FUTURE_ISO = new Date(Date.now() + 60 * 60 * 1000).toISOString();

function target(over: {
  id: string;
  platform: string;
  username: string;
  status: string;
  platformPostId: string | null;
  autoRetryAt?: string | null;
}) {
  return {
    id: over.id,
    platformPostId: over.platformPostId,
    status: over.status,
    publishedAt: over.status === "PUBLISHED" ? "2026-06-09T12:00:00.000Z" : null,
    viewCount: 100,
    autoRetryAt: over.autoRetryAt ?? null,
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
  // PARTIALLY_PUBLISHED is terminal (no polling) and there's no INSTAGRAM
  // target, so no Instagram Insights section mounts — keeps this to one GET.
  status: "PARTIALLY_PUBLISHED",
  rejectionReason: null,
  scheduledAt: "2026-06-09T11:00:00.000Z",
  createdAt: "2026-06-08T11:00:00.000Z",
  video: null,
  campaign: null,
  targets: [
    // Long handle + FAILED + manual Retry: exercises truncation, min-w-0,
    // shrink-0, and flex-wrap all on the same row.
    target({
      id: "t-fb-failed",
      platform: "FACEBOOK",
      username: LONG_HANDLE,
      status: "FAILED",
      platformPostId: null,
    }),
    target({
      id: "t-tt",
      platform: "TIKTOK",
      username: "tikster",
      status: "PUBLISHED",
      platformPostId: "vid1",
    }),
    // FAILED + autoRetryAt in the future: manual Retry must STILL be reachable
    // (2026-08-15 — this row used to show only a date and no control at all).
    target({
      id: "t-fb-autoretry",
      platform: "FACEBOOK",
      username: "autoretryfb",
      status: "FAILED",
      platformPostId: null,
      autoRetryAt: FUTURE_ISO,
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

function rowFor(node: Element): Element {
  const row = node.closest(".surface-secondary.flex-wrap");
  if (!row) throw new Error("target row container not found");
  return row;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("post detail page — platform target row (mobile overflow)", () => {
  it("keeps partial cancellation error while refreshing the post", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => ({ ok: init?.method !== "DELETE", status: init?.method === "DELETE" ? 409 : 200, json: async () => init?.method === "DELETE" ? { error: "One target remains posted", refreshRequired: true, cancelled: false } : { ...POST_PAYLOAD, publishTransport: "SWELLO" } }));
    global.fetch = fetcher as unknown as typeof fetch;
    render(<PostDetailPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("One target remains posted"));
    await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method !== "DELETE").length).toBeGreaterThan(1));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("history will be kept"));
    expect(routerMock.replace).not.toHaveBeenCalled(); expect(toastMock.success).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
  it("confirmed cancellation is not labelled a permanent deletion", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => ({ ok: true, status: 200, json: async () => init?.method === "DELETE" ? { success: true, cancelled: true } : { ...POST_PAYLOAD, publishTransport: "SWELLO" } })) as unknown as typeof fetch;
    render(<PostDetailPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Post cancelled"));
    expect(toastMock.success).not.toHaveBeenCalledWith("Post deleted");
    confirm.mockRestore();
  });
  it("truncates a long handle and carries a min-w-0 flex ancestor so it can actually shrink", async () => {
    render(<PostDetailPage />);
    const handle = await screen.findByText(`@${LONG_HANDLE}`);

    expect(handle.className).toMatch(/\btruncate\b/);

    let node: Element | null = handle.parentElement;
    let foundMinW0 = false;
    for (let i = 0; i < 6 && node; i++) {
      if (/\bmin-w-0\b/.test(node.className)) {
        foundMinW0 = true;
        break;
      }
      node = node.parentElement;
    }
    expect(foundMinW0).toBe(true);
  });

  it("keeps Retry non-shrinking (shrink-0) so it reflows instead of getting clipped", async () => {
    render(<PostDetailPage />);
    await screen.findByText(`@${LONG_HANDLE}`);
    const retryButtons = screen.getAllByRole("button", { name: /^retry$/i });
    expect(retryButtons.length).toBeGreaterThan(0);
    for (const btn of retryButtons) {
      expect(btn.className).toMatch(/\bshrink-0\b/);
    }
  });

  it("marks the row container with flex-wrap so content reflows onto a second line instead of overflowing", async () => {
    render(<PostDetailPage />);
    const handle = await screen.findByText(`@${LONG_HANDLE}`);
    const row = rowFor(handle);
    expect(row.className).toMatch(/\bflex-wrap\b/);
  });

  it("renders the Facebook icon — NOT TikTok's — for a FACEBOOK target (regression for icon/label mismatch)", async () => {
    render(<PostDetailPage />);
    const handle = await screen.findByText(`@${LONG_HANDLE}`);
    const row = rowFor(handle);

    expect(row.querySelector("svg.lucide-facebook")).not.toBeNull();
    // The custom TikTok glyph is a bespoke <svg viewBox="0 0 448 512">, not a
    // lucide icon — assert it is absent from this row.
    expect(row.querySelector('svg[viewBox="0 0 448 512"]')).toBeNull();
    expect(row.textContent).toMatch(/facebook/i);
  });

  it("renders the TikTok icon — NOT Facebook's — for a TIKTOK target (negative twin)", async () => {
    render(<PostDetailPage />);
    const handle = await screen.findByText("@tikster");
    const row = rowFor(handle);

    expect(row.querySelector('svg[viewBox="0 0 448 512"]')).not.toBeNull();
    expect(row.querySelector("svg.lucide-facebook")).toBeNull();
    expect(row.textContent).toMatch(/tiktok/i);
  });

  it("still fires the retry-target POST when Retry is clicked despite the layout change", async () => {
    render(<PostDetailPage />);
    await screen.findByText(`@${LONG_HANDLE}`);

    const retry = screen.getAllByRole("button", { name: /^retry$/i })[0];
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
        targetId: "t-fb-failed",
      });
    });
  });

  /**
   * Owner report (2026-08-15): a TikTok target had been failing for three days
   * and its row offered NOTHING but "Auto-retry Aug 15, 11:10 PM" — no retry
   * control anywhere on the surface where the failure is visible. The old rule
   * ("hide Retry while a cap auto-retry is pending, a manual retry can't
   * succeed inside the window") rested on a wrong model of the cap: it is an
   * APP-WIDE distinct-creator quota whose slots free up continuously, so a
   * manual retry has the same real chance as the scheduled one.
   *
   * So: the affordance is present on EVERY FAILED target, and the pending
   * auto-retry is shown ALONGSIDE it together with a plain statement that the
   * block is on the platform's side and retrying may not get through.
   */
  it("keeps the manual Retry reachable on a FAILED target with a future autoRetryAt, next to the scheduled time", async () => {
    render(<PostDetailPage />);
    const autoHandle = await screen.findByText("@autoretryfb");
    const row = rowFor(autoHandle);

    const retry = Array.from(row.querySelectorAll("button")).find((b) =>
      /^retry$/i.test(b.textContent?.trim() ?? ""),
    );
    expect(retry).toBeTruthy();
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    expect(row.textContent).toMatch(/Auto-retry/);
  });

  it("states plainly that the block is the platform's, so a manual retry may not get through", async () => {
    render(<PostDetailPage />);
    const autoHandle = await screen.findByText("@autoretryfb");
    const row = rowFor(autoHandle);

    expect(row.textContent).toMatch(/retrying this automatically/i);
    expect(row.textContent).toMatch(/may\s+not\s+get\s+through/i);
    // Never re-introduce the false reset promise.
    expect(row.textContent).not.toMatch(/resets/i);
  });

  it("fires the retry-target POST for a capped target too (the affordance actually works)", async () => {
    render(<PostDetailPage />);
    const autoHandle = await screen.findByText("@autoretryfb");
    const row = rowFor(autoHandle);
    const retry = Array.from(row.querySelectorAll("button")).find((b) =>
      /^retry$/i.test(b.textContent?.trim() ?? ""),
    )!;

    fireEvent.click(retry);

    await waitFor(() => {
      const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls;
      const posted = calls.find(
        (c) =>
          String(c[0]) === "/api/posts/post-1/retry-target" &&
          c[1]?.method === "POST" &&
          String(c[1]?.body).includes("t-fb-autoretry"),
      );
      expect(posted).toBeTruthy();
    });
  });
});

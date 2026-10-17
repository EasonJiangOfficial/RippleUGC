// @vitest-environment jsdom
/**
 * PlannerSlideout — the creator "Require approval before publishing" toggle on
 * an EXISTING post.
 *
 * The owner's bug: #1198 rendered the toggle ONLY in the compose form. The
 * existing-post branch (`if (!existingPost) return null`) rendered no toggle at
 * all, so a creator could not change approval on a post that already existed —
 * they flipped it on, and the post's review page still said "No approval
 * needed" because nothing had ever been sent.
 *
 * The status set the toggle is offered on is EXACTLY `canEdit`
 * (`status === "SCHEDULED" || selfHeld`), reused rather than re-derived:
 *   - SCHEDULED           — holdable; the PATCH trigger fires and clears the job.
 *   - self-held PENDING    — releasable; the PATCH trigger fires and re-enqueues.
 *   - PUBLISHED/PUBLISHING/CANCELLED — nothing to hold, and the route 409s.
 *   - FAILED/REJECTED      — deliberately excluded: the route's hold trigger is
 *                            gated on SCHEDULED, so a toggle there would be a
 *                            control with no visible effect. Their re-queue path
 *                            already re-derives the hold from the persisted row.
 *   - brand-managed campaign — hidden, same rule as the compose form: the brand's
 *                            setting decides and the flag is never read.
 *
 * The seeded value must come from the PERSISTED row, never from the compose
 * form's default-ON state — that confusion is what made the bug hard to see.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
const messages = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), credits: vi.fn() }));
vi.mock("@/components/credits/credits-changed", async original => ({ ...(await original<typeof import("@/components/credits/credits-changed")>()), notifyCreditsChanged: messages.credits }));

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
    success: messages.success,
    error: messages.error,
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

const TOGGLE = "existing-creator-require-approval-toggle";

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
 * A SCHEDULED post with a real target — targets must be non-empty or the
 * component enters blank-draft mode and renders the create form instead.
 */
function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    approvalReady: true,
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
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
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: null,
    targets: [
      {
        id: "t-1",
        status: "SCHEDULED",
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

const fetchCalls: Array<{ url: string; method: string; body: unknown }> = [];

/**
 * `post` is re-read on every GET, so a PATCH handler that mutates it models the
 * refetch the component performs after saving.
 */
function stubFetch(post: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(init.body as string) : null;
      fetchCalls.push({ url, method, body });
      if (url.includes("/api/posts/post-1")) {
        if (method === "PATCH" && body && "creatorRequireApproval" in body) {
          post.creatorRequireApproval = body.creatorRequireApproval;
        }
        return { ok: true, json: async () => post };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fetchCalls.length = 0;
  vi.unstubAllGlobals();
});

describe("Swello cancellation is not deletion", () => {
  it.each([null, "https://www.instagram.com/reel/verified/"])("never builds a native permalink from Swello IDs, verified URL=%s", async providerPermalink => {
    const post = makePost({ publishTransport: "SWELLO", status: "PUBLISHED", targets: [{ ...makePost().targets[0], status: "PUBLISHED", platformPostId: "instagram_123", providerStatus: "posted", providerPermalink }] });
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByText("@iggy");
    const link = screen.queryByRole("link", { name: /iggy/ });
    if (providerPermalink) {
      expect(link).toHaveAttribute("href", providerPermalink);
      // The anchor must fit its flex column; truncate the handle, not the icon.
      expect(link).toHaveClass("flex", "min-w-0", "max-w-full");
      expect(link?.querySelector("span")).toHaveClass("min-w-0", "truncate");
      expect(link?.querySelector("svg")).toHaveClass("shrink-0");
    }
    else expect(link).toBeNull();
  });
  it.each([true, false])("refreshes authoritative state after cancellation outcome success=%s", async success => {
    const post = makePost({ publishTransport: "SWELLO" });
    stubFetch(post);
    const original = global.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") return { ok: success, json: async () => success ? { cancelled: true, refreshRequired: true } : { error: "One target is locked", refreshRequired: true } } as Response;
      return original(input, init);
    }));
    const confirm = vi.fn(() => true); vi.stubGlobal("confirm", confirm);
    const refresh = vi.fn();
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1", onPostUpdated: refresh })} />);
    const button = await screen.findByRole("button", { name: "Cancel post" });
    const initialReads = fetchCalls.length;
    fireEvent.click(button);
    await waitFor(() => expect(messages.credits).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledWith("Cancel this post's scheduled targets? Your video will be kept.");
    if (success) expect(messages.success).toHaveBeenCalledWith("Post cancelled");
    else {
      await waitFor(() => expect(refresh).toHaveBeenCalled());
      expect(fetchCalls.length).toBeGreaterThan(initialReads);
      expect(messages.error).toHaveBeenCalledWith("One target is locked");
      expect(messages.success).not.toHaveBeenCalled();
    }
  });
});

describe("PlannerSlideout — the toggle is RENDERED on an existing post", () => {
  it("shows on a SCHEDULED post", async () => {
    stubFetch(makePost());
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    expect(await screen.findByTestId(TOGGLE)).toBeInTheDocument();
  });

  it("shows on a SELF-HELD post, alongside the release control", async () => {
    stubFetch(
      makePost({ status: "PENDING_APPROVAL", creatorRequireApproval: true }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    expect(await screen.findByTestId(TOGGLE)).toBeInTheDocument();
    // Both ways out of the hold are present: release-and-schedule, or drop the
    // requirement entirely.
    expect(screen.getByTestId("self-approve-button")).toBeInTheDocument();
  });
});

describe("PlannerSlideout — the toggle reflects PERSISTED state, not the compose default", () => {
  it("renders OFF when the row's flag is null", async () => {
    stubFetch(makePost({ creatorRequireApproval: null }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(TOGGLE);
    // The compose form defaults this ON. An existing post must NOT inherit that
    // — this assertion is the regression the owner actually hit.
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("renders ON when the row's flag is true", async () => {
    stubFetch(
      makePost({ status: "PENDING_APPROVAL", creatorRequireApproval: true }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("renders OFF when the row's flag is explicitly false", async () => {
    stubFetch(makePost({ creatorRequireApproval: false }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});

describe("PlannerSlideout — flipping it PATCHes the post", () => {
  it("sends creatorRequireApproval:true and re-reads the persisted value", async () => {
    const post = makePost();
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId(TOGGLE));

    await waitFor(() =>
      expect(
        fetchCalls.some(
          (c) =>
            c.method === "PATCH" &&
            c.url.includes("/api/posts/post-1") &&
            (c.body as { creatorRequireApproval?: boolean })
              ?.creatorRequireApproval === true,
        ),
      ).toBe(true),
    );
    // The refetch carried the server's value back into the control.
    await waitFor(() =>
      expect(
        screen.getByTestId(TOGGLE).getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("sends creatorRequireApproval:false from a held post", async () => {
    const post = makePost({
      status: "PENDING_APPROVAL",
      creatorRequireApproval: true,
    });
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    fireEvent.click(await screen.findByTestId(TOGGLE));

    await waitFor(() =>
      expect(
        fetchCalls.some(
          (c) =>
            c.method === "PATCH" &&
            (c.body as { creatorRequireApproval?: boolean })
              ?.creatorRequireApproval === false,
        ),
      ).toBe(true),
    );
  });
});

describe("PlannerSlideout — the toggle is HIDDEN where it cannot work", () => {
  it("not on a PUBLISHED post", async () => {
    stubFetch(makePost({ status: "PUBLISHED" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findAllByText("PUBLISHED");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("not on a PUBLISHING post", async () => {
    stubFetch(makePost({ status: "PUBLISHING" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // `statusLabel` renders PUBLISHING as "Finalizing" — assert on what the
    // creator actually reads, so this waits for the real rendered view rather
    // than passing on an empty tree.
    await screen.findAllByText("Finalizing");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("not on a CANCELLED post", async () => {
    stubFetch(makePost({ status: "CANCELLED" }));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findAllByText("CANCELLED");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("not on a BRAND-held post (creator flag absent) — the brand owns the gate", async () => {
    stubFetch(
      makePost({
        status: "PENDING_APPROVAL",
        creatorRequireApproval: null,
        campaign: {
          id: "camp-1",
          name: "Acme",
          color: "#3b82f6",
          brandId: "brand-1",
        },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findAllByText("PENDING APPROVAL");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("not on a SCHEDULED post in a BRAND campaign — the flag is inert there", async () => {
    stubFetch(
      makePost({
        campaign: {
          id: "camp-1",
          name: "Acme",
          color: "#3b82f6",
          brandId: "brand-1",
        },
      }),
    );
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findAllByText("SCHEDULED");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });
});

/**
 * Owner, 2026-10-17, on a scheduled post with the toggle ON and live: "this
 * should be greyed out if the vid is already schedueld becuase part that point
 * it's already approved". The lock is the PATCH route's own predicate
 * (`approvalToggleOffLockReason`: a stamped `reviewDecidedVideoId`), so the UI
 * never offers what the route 409s and never locks what it allows.
 */
describe("the toggle locks once the post was approved", () => {
  it("approved + scheduled: ON, disabled, with the approved line", async () => {
    const post = makePost({ creatorRequireApproval: true, reviewDecidedVideoId: "vid-1" });
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toBeDisabled();
    expect(screen.getByText("Approved. This post is scheduled to go out.")).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(fetchCalls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("never required approval + scheduled: OFF and usable, no helper line", async () => {
    const post = makePost({ creatorRequireApproval: false, reviewDecidedVideoId: null });
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByText(/Approved\. This post/)).toBeNull();
  });

  it("held (PENDING_APPROVAL, nobody decided): ON and usable", async () => {
    const post = makePost({
      status: "PENDING_APPROVAL",
      creatorRequireApproval: true,
      reviewDecidedVideoId: null,
      targets: [{ ...makePost().targets[0], status: "PENDING_APPROVAL" }],
    });
    stubFetch(post);
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByText(/Approved\. This post/)).toBeNull();
  });
});

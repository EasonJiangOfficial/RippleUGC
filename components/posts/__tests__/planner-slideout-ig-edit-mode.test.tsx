// @vitest-environment jsdom
/**
 * Edit-mode Instagram Trial Reel editor in PlannerSlideout.
 *
 * The PATCH /api/posts/[id] settings-only path already persists
 * `instagramSettings` on an existing post's INSTAGRAM targets; this covers
 * the UI side that drives it (mirroring the TikTok edit block):
 *
 *   - Seeding: the editor hydrates from the loaded post's targets'
 *     `igTrialReelType` (a set value → toggle ON + that strategy selected;
 *     null → toggle OFF, i.e. a normal reel).
 *   - Save payload: Save sends PATCH { instagramSettings: { [accountId]:
 *     { trialReel, trialReelType } } } — including the explicit
 *     trialReel=false "clear back to a normal reel" case.
 *   - Gating: the Edit affordance only renders for a SCHEDULED post
 *     (client-side mirror of the route's 409 on PUBLISHING/PUBLISHED), and
 *     targets that already started publishing are not surfaced at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

// ─── Mock surface (mirrors planner-slideout-ig-settings-reset.test.tsx) ──────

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

// next/dynamic components (InspirationPickerPanel) never open in this test —
// stub the loader so no lazy import fires in jsdom.
vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

// InspirationSection fetches creator videos on mount — irrelevant here.
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

function makeIgTarget(over: Record<string, unknown> = {}) {
  return {
    id: "target-1",
    status: "SCHEDULED",
    publishedAt: null,
    viewCount: null,
    connectedAccount: {
      id: "acc-ig-1",
      platform: "INSTAGRAM",
      username: "iggy",
    },
    metrics: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
    ...over,
  };
}

function makeExistingPost(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "A caption",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [makeIgTarget()],
    totalViews: 0,
    revenue: null,
    logs: [],
    ...over,
  };
}

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    prefillDate: "2026-06-09",
    existingPostId: "post-1",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

/**
 * Stub global fetch: GET /api/posts/post-1 returns the given post, PATCH
 * records its parsed JSON body (returned for assertions), everything else
 * (e.g. /api/user/plan) is a harmless non-ok response.
 */
function setupFetch(post: Record<string, unknown>) {
  const patchBodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/posts/post-1")) {
        if (init?.method === "PATCH") {
          patchBodies.push(JSON.parse(String(init.body)));
          return { ok: true, json: async () => ({}) };
        }
        return { ok: true, json: async () => post };
      }
      return { ok: false, json: async () => ({}) };
    }),
  );
  return patchBodies;
}

const TOGGLE_TESTID = "instagram-trial-reel-acc-ig-1";

/** jsdom has no EventSource — the slideout opens one for SCHEDULED/PUBLISHING
 *  posts (real-time status updates). An inert stand-in is all the tests need. */
class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal("EventSource", FakeEventSource);
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("PlannerSlideout — edit-mode Instagram Trial Reel editor", () => {
  it("seeds the editor from the target's saved igTrialReelType (performance)", async () => {
    setupFetch(
      makeExistingPost({
        targets: [makeIgTarget({ igTrialReelType: "performance" })],
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    // Collapsed summary reflects the stored value…
    await screen.findByText("Instagram settings");
    expect(
      screen.getByText(/publishes to everyone after ~24h/),
    ).toBeInTheDocument();

    // …and opening the editor hydrates the card: trial ON + performance.
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-edit"));
    });
    expect(screen.getByTestId(TOGGLE_TESTID)).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      screen.getByTestId("instagram-trial-performance-acc-ig-1"),
    ).toBeChecked();
  });

  it("seeds the toggle OFF for a null igTrialReelType (normal reel)", async () => {
    setupFetch(makeExistingPost());
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("Instagram settings");
    expect(screen.getByText(/Normal reel/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-edit"));
    });
    expect(screen.getByTestId(TOGGLE_TESTID)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("saves the edited strategy via PATCH { instagramSettings } keyed by accountId", async () => {
    const patchBodies = setupFetch(
      makeExistingPost({
        targets: [makeIgTarget({ igTrialReelType: "performance" })],
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("Instagram settings");
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-edit"));
    });
    // performance → manual
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-trial-manual-acc-ig-1"));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-save"));
    });

    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({
      instagramSettings: {
        "acc-ig-1": { trialReel: true, trialReelType: "manual" },
      },
    });
  });

  it("toggling OFF sends an explicit trialReel=false (clears to a normal reel)", async () => {
    const patchBodies = setupFetch(
      makeExistingPost({
        targets: [makeIgTarget({ igTrialReelType: "manual" })],
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("Instagram settings");
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-edit"));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId(TOGGLE_TESTID));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("instagram-settings-save"));
    });

    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({
      instagramSettings: {
        "acc-ig-1": { trialReel: false, trialReelType: "manual" },
      },
    });
  });

  it("offers no Edit affordance for a non-SCHEDULED post (route would 409)", async () => {
    setupFetch(
      makeExistingPost({
        status: "FAILED",
        targets: [
          makeIgTarget({ status: "FAILED", igTrialReelType: "manual" }),
        ],
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    // The read-only summary still renders…
    await screen.findByText("Instagram settings");
    expect(
      screen.getByText(/you graduate it in the Instagram app/),
    ).toBeInTheDocument();
    // …but there is no way into the editor.
    expect(
      screen.queryByTestId("instagram-settings-edit"),
    ).not.toBeInTheDocument();
  });

  it("hides the section entirely once every IG target started publishing", async () => {
    setupFetch(
      makeExistingPost({
        status: "PUBLISHING",
        targets: [
          makeIgTarget({ status: "PUBLISHING", igTrialReelType: "manual" }),
        ],
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);

    // Wait for the loaded post to render (the status badge reads
    // "Finalizing" — it may appear on both the post and the target)…
    await screen.findAllByText(/Finalizing/);
    // …and confirm the trial editor is gone (server skips these targets).
    expect(screen.queryByText("Instagram settings")).not.toBeInTheDocument();
  });
});

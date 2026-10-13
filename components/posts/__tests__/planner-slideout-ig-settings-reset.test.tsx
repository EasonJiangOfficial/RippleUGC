// @vitest-environment jsdom
/**
 * Regression test (Codex review, PR #275): stale Instagram Trial Reel
 * settings must NOT leak across composer sessions in the same
 * PlannerSlideout instance.
 *
 * The bug: the open-effect's draft-restore path only SET
 * `instagramSettingsByAccount` when the draft carried
 * `instagramSettingsByAccountJson`; nothing ever CLEARED the map on
 * open/reset. So: open slot A → toggle Trial Reel ON → close → open slot B
 * (different contextKey, no draft) → the IG card still showed trial ON and
 * submit would have persisted igTrialReelType for a post the user never
 * opted in. TikTok edit state had the same guard (`setEditTiktokByAccount({})`)
 * — IG settings now get the same reset before the draft restore runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import {
  PLANNER_DRAFT_KEY_PREFIX,
  buildContextKey,
} from "@/lib/hooks/usePlannerDraft";

// ─── Mock surface ────────────────────────────────────────────────────────────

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

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const TOGGLE_TESTID = "instagram-trial-reel-acc-ig-1";

beforeEach(() => {
  localStorage.clear();
  // /api/user/plan (isPro check) is the only fetch a fresh new-post open
  // makes — a non-ok response keeps isPro=false, which doesn't gate the
  // Instagram settings card.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  );
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("PlannerSlideout — Instagram settings reset across composer sessions", () => {
  it("a Trial Reel toggled ON in one session does NOT leak into a fresh open for another slot", async () => {
    const { rerender } = render(<PlannerSlideout {...slideoutProps()} />);

    // Session 1 (slot 2026-06-09): the IG card renders with trial OFF…
    const toggle = await screen.findByTestId(TOGGLE_TESTID);
    expect(toggle).toHaveAttribute("aria-checked", "false");

    // …and the user turns it ON.
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(screen.getByTestId(TOGGLE_TESTID)).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Close the slideout (component instance stays mounted — exactly how the
    // planner page keeps one slideout and flips `open`).
    await act(async () => {
      rerender(<PlannerSlideout {...slideoutProps({ open: false })} />);
    });

    // Session 2: a different slot → different draft contextKey, no draft to
    // restore. The IG card must come back with trial OFF, not the stale ON.
    await act(async () => {
      rerender(
        <PlannerSlideout
          {...slideoutProps({ open: true, prefillDate: "2026-06-10" })}
        />,
      );
    });

    const freshToggle = await screen.findByTestId(TOGGLE_TESTID);
    expect(freshToggle).toHaveAttribute("aria-checked", "false");
  });

  it("a draft WITH saved instagram settings still restores them after the reset", async () => {
    // Pre-seed a draft for the exact contextKey of this open
    // (new:<campaignId>:<prefillDate>:<slotIndex>) carrying trial ON.
    const contextKey = buildContextKey({
      mode: "new",
      campaignId: "camp-1",
      prefillDate: "2026-06-09",
      slotIndex: 0,
    });
    const draftKey = `${PLANNER_DRAFT_KEY_PREFIX}:user-1:${contextKey}`;
    localStorage.setItem(
      draftKey,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        caption: "draft caption",
        hashtags: "",
        scheduledAt: null,
        selectedAccountIds: ["acc-ig-1"],
        campaignId: "camp-1",
        videoUploadedPath: null,
        videoFilename: null,
        inspirationVideoId: null,
        instagramSettingsByAccountJson: JSON.stringify({
          "acc-ig-1": { trialReel: true, trialReelType: "performance" },
        }),
      }),
    );

    render(<PlannerSlideout {...slideoutProps()} />);

    // The reset runs BEFORE the restore, so the saved settings still win.
    const toggle = await screen.findByTestId(TOGGLE_TESTID);
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });
});

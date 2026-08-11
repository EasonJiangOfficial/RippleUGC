// @vitest-environment jsdom
/**
 * Platform selection is opt-OUT, not opt-in (owner, 2026-08-10, verbatim):
 * *"when it gets to choosing the posting platform, all of them should be
 * selected by default... opt-out instead of opt-in."*
 *
 * Pinned here, across the two guided-composer flows AND the planner slideout:
 *   1. POST flow — fresh arrival pre-selects every eligible account.
 *   2. PLAN flow — same.
 *   3. An ineligible account (expired token) is never pre-selected. ⚠️ It is
 *      also never SHOWN: `availableAccounts`/`validAccounts` already exclude
 *      an expired-token account from the roster entirely, in every one of
 *      these surfaces, before this change and after it. There is no
 *      "excluded, but visible with a reason" treatment anywhere in THIS
 *      picker to preserve — that's a real gap against the brief's assumption,
 *      not something this change papers over. See the report for the
 *      surfaces that DO explain a reason (the Accounts page), which this
 *      picker does not reuse.
 *   4. Returning to a post with a saved selection (PlannerSlideout's
 *      localStorage draft) restores THAT selection, not all-on. This is
 *      PRE-EXISTING correct behavior (`selectedAccounts` init effect,
 *      PlannerSlideout.tsx) — pinned here as a regression guard, not as new
 *      behavior this change introduces.
 *   5. Deselecting every account still blocks continuing, with the existing
 *      "Pick at least one account." message.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));

vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => <div data-testid="datetime-picker" />,
}));
// Neither platform used below (Instagram) needs per-account settings — these
// are stubbed purely so an accidentally-selected TikTok/YouTube account can't
// make a test hang on a real fetch.
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => <div data-testid="tiktok-settings" />,
  TikTokDisclaimer: () => <div data-testid="tiktok-disclaimer" />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
  shouldShowInstagramSettings: (platform: string) =>
    platform.toUpperCase() === "INSTAGRAM",
}));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

/** One eligible (live) account, one ineligible (expired token) account. */
const CAMPAIGN: ComposerCampaign = {
  id: "camp-1",
  name: "Glow Skincare",
  defaultHashtags: null,
  connectedAccounts: [
    {
      id: "acc-live",
      platform: "INSTAGRAM",
      username: "glow.skin",
      tokenExpiresAt: null,
    },
    {
      id: "acc-expired",
      platform: "TIKTOK",
      username: "stale.tok",
      // Well in the past — ineligible.
      tokenExpiresAt: "2020-01-01T00:00:00.000Z",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: "draft-1" }),
      text: async () => JSON.stringify({ id: "draft-1" }),
    })),
  );
});

function renderComposer() {
  return render(
    <NewVideoComposer
      campaigns={[CAMPAIGN]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

const stepHeading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();
const continueButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/** Derived walk, not a fixed click count — the flow's length is data-dependent. */
async function advanceTo(
  user: ReturnType<typeof userEvent.setup>,
  heading: string,
  maxSteps = 8,
) {
  for (let i = 0; i < maxSteps; i++) {
    if (stepHeading() === heading) return;
    const btn = continueButton();
    if (btn.hasAttribute("disabled")) break;
    await user.click(btn);
  }
  expect(stepHeading()).toBe(heading);
}

describe("NewVideoComposer — platform selection defaults to opt-out", () => {
  it("⛳ POST flow: arriving fresh at the account step pre-selects every eligible account", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(
      input,
      new File(["x"], "clip.mp4", { type: "video/mp4" }),
    );
    await advanceTo(user, "Where should it post?");

    expect(
      screen.getByRole("button", { name: /@glow\.skin/ }),
    ).toHaveAttribute("aria-pressed", "true");
    // Continue works with NO click on the account — that's the whole point.
    expect(continueButton()).toBeEnabled();
  });

  it("⛳ PLAN flow: arriving fresh at the account step pre-selects every eligible account", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Where should it post?");

    expect(
      screen.getByRole("button", { name: /@glow\.skin/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(continueButton()).toBeEnabled();
  });

  it("⛳ an expired-token account is never pre-selected — because it is never offered at all", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Where should it post?");

    // The eligibility filter this change reuses (not re-derives) already
    // dropped it from the roster before "pre-selected" could even apply.
    expect(
      screen.queryByRole("button", { name: /@stale\.tok/ }),
    ).toBeNull();
    // The eligible sibling is unaffected by its ineligible campaign-mate.
    expect(
      screen.getByRole("button", { name: /@glow\.skin/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("⛳ deselecting the only account still blocks continuing, with the existing message", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Where should it post?");
    expect(continueButton()).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /@glow\.skin/ }));

    expect(screen.getByText("Pick at least one account.")).toBeTruthy();
    expect(continueButton()).toBeDisabled();
    await user.click(continueButton());
    expect(stepHeading()).toBe("Where should it post?");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// PlannerSlideout — a saved selection wins over the opt-out default.
// ═══════════════════════════════════════════════════════════════════════════

import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import {
  PLANNER_DRAFT_KEY_PREFIX,
  buildContextKey,
} from "@/lib/hooks/usePlannerDraft";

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

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

const SLIDEOUT_ACCOUNTS = [
  {
    id: "acc-ig",
    platform: "INSTAGRAM",
    username: "iggy",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-tok",
    platform: "TIKTOK",
    username: "tok.tok",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
];

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-slide-1",
    campaignName: "Slideout Campaign",
    campaignColor: "#3b82f6",
    campaignAccounts: SLIDEOUT_ACCOUNTS,
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const checkbox = (accountId: string): HTMLInputElement =>
  screen
    .getByTestId(`account-checkbox-${accountId}`)
    .querySelector('input[type="checkbox"]') as HTMLInputElement;

describe("PlannerSlideout — a saved selection is not clobbered by the opt-out default", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
  });

  it("⛳ a fresh open (no draft) pre-selects every valid account — the regression baseline", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByTestId("account-checkbox-acc-ig");
    expect(checkbox("acc-ig").checked).toBe(true);
    expect(checkbox("acc-tok").checked).toBe(true);
  });

  it("⛳ a draft with ONE saved account restores exactly that, not all-on", async () => {
    const contextKey = buildContextKey({
      mode: "new",
      campaignId: "camp-slide-1",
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
        // Only the Instagram account was ever picked in the saved session —
        // the TikTok one must stay OFF, not get swept up by the default.
        selectedAccountIds: ["acc-ig"],
        campaignId: "camp-slide-1",
        videoUploadedPath: null,
        videoFilename: null,
        inspirationVideoId: null,
      }),
    );

    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByTestId("account-checkbox-acc-ig");
    expect(checkbox("acc-ig").checked).toBe(true);
    expect(checkbox("acc-tok").checked).toBe(false);
  });
});

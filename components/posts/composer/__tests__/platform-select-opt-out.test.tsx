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
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
      boostedFacebookCrosspost: null, tokenExpiresAt: null,
    },
    {
      id: "acc-expired",
      platform: "TIKTOK",
      username: "stale.tok",
      // Well in the past — ineligible.
      boostedFacebookCrosspost: null, tokenExpiresAt: "2020-01-01T00:00:00.000Z",
    },
  ],
};

/**
 * A SECOND campaign, so the campaign step actually renders. With exactly one
 * campaign the composer auto-selects it and drops the step entirely, which is
 * why the re-click bug below is invisible to the single-campaign fixture.
 */
const CAMPAIGN_TWO: ComposerCampaign = {
  id: "camp-2",
  name: "Peak Supplements",
  defaultHashtags: null,
  connectedAccounts: [
    { id: "acc-two-a", platform: "INSTAGRAM", username: "peak.ig", boostedFacebookCrosspost: null, tokenExpiresAt: null },
    { id: "acc-two-b", platform: "INSTAGRAM", username: "peak.two", boostedFacebookCrosspost: null, tokenExpiresAt: null },
  ],
};

/** Campaign one, but with TWO live accounts so one can be opted out of. */
const CAMPAIGN_MULTI: ComposerCampaign = {
  ...CAMPAIGN,
  connectedAccounts: [
    ...CAMPAIGN.connectedAccounts,
    // Instagram, not YouTube: YouTube pulls in a settings-validity module this
    // file does not mock, and these cases are about selection persistence.
    { id: "acc-live-2", platform: "INSTAGRAM", username: "glow.two", boostedFacebookCrosspost: null, tokenExpiresAt: null },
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
afterEach(() => window.history.replaceState({}, "", "/"));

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
  it.each(["camp-2", "inaccessible"])("validates campaign deep link %s against an async roster", async (requested) => {
    window.history.replaceState({}, "", `/?campaignId=${requested}`);
    const user = userEvent.setup();
    const props = { onCreated: vi.fn(), onConnectAccounts: vi.fn() };
    const view = render(<NewVideoComposer {...props} campaigns={[]} />);
    view.rerender(<NewVideoComposer {...props} campaigns={[CAMPAIGN_MULTI, CAMPAIGN_TWO]} />);
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    expect(screen.getByRole("radio", { name: /Peak Supplements/ })).toHaveAttribute("aria-checked", requested === "camp-2" ? "true" : "false");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    view.rerender(<NewVideoComposer {...props} campaigns={[{ ...CAMPAIGN_MULTI }, { ...CAMPAIGN_TWO }]} />);
    expect(screen.getByRole("radio", { name: /Glow Skincare/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /Peak Supplements/ })).toHaveAttribute("aria-checked", "false");
  });
  it("⛳ POST flow: arriving fresh at the account step pre-selects every eligible account", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    // ⚠️ THE UPLOADER IS NO LONGER THE POST PATH'S FIRST SCREEN. Production
    // put the reference step in front of it on BOTH paths (owner: *"the
    // rerfernce video attachment should be in both posting flows"*), so the
    // walk has to reach the uploader before there is a file input to fill.
    await advanceTo(user, "Add your video");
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

    expect(continueButton()).toBeDisabled();
    expectRefusalAnnouncedNotShown(continueButton(), "Pick at least one account.");
    await user.click(continueButton());
    expect(stepHeading()).toBe("Where should it post?");
  });

  /** Two campaigns, so the campaign step renders instead of auto-resolving. */
  const renderTwoCampaigns = () =>
    render(
      <NewVideoComposer
        campaigns={[CAMPAIGN_MULTI, CAMPAIGN_TWO]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );

  const backToCampaignStep = async (
    user: ReturnType<typeof userEvent.setup>,
  ) => {
    for (let i = 0; i < 8 && stepHeading() !== "Which UGC deal is this for?"; i++) {
      await user.click(screen.getByRole("button", { name: /^Back$/ }));
    }
    expect(stepHeading()).toBe("Which UGC deal is this for?");
  };

  it("⛳ re-clicking the campaign you already chose does NOT re-tick what you opted out of", async () => {
    // ═══ THE BUG (Codex review, 2026-08-10) ════════════════════════════════
    // `CampaignStep` fires `onCampaignChange` on every CLICK, including a
    // click on the already-selected campaign, and Back leads into that step.
    // The handler re-seeded "every eligible account" unconditionally, so:
    //
    //   pick a campaign -> untick the second account -> Back -> click the SAME campaign
    //   -> it is ticked again, silently -> the post publishes there anyway.
    //
    // Opting a platform out and having it come back on its own is invisible
    // until the post is already live. That is what makes it worth a guard.
    const user = userEvent.setup();
    renderTwoCampaigns();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Where should it post?");

    // Opt out of one platform — the whole point of an opt-out default.
    await user.click(screen.getByRole("button", { name: /@glow\.two/ }));
    expect(screen.getByRole("button", { name: /@glow\.two/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await backToCampaignStep(user);
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Where should it post?");

    expect(
      screen.getByRole("button", { name: /@glow\.two/ }),
      "re-clicking the already-selected campaign wiped the opt-out",
    ).toHaveAttribute("aria-pressed", "false");
    // The account never touched is still on — the guard is not "freeze it all".
    expect(screen.getByRole("button", { name: /@glow\.skin/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("⛳ but switching to a DIFFERENT campaign still re-seeds its own roster", async () => {
    // The guard must not become "never re-seed": accounts belong to a
    // campaign, so a real switch has to drop the old ids (which may not exist
    // on the new campaign at all) and arrive fully selected.
    const user = userEvent.setup();
    renderTwoCampaigns();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Where should it post?");
    await user.click(screen.getByRole("button", { name: /@glow\.two/ }));

    await backToCampaignStep(user);
    await user.click(screen.getByRole("radio", { name: /Peak Supplements/ }));
    await advanceTo(user, "Where should it post?");

    for (const handle of [/@peak\.ig/, /@peak\.two/]) {
      expect(screen.getByRole("button", { name: handle })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    // No trace of the previous campaign's roster.
    expect(screen.queryByRole("button", { name: /@glow\./ })).toBeNull();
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
    boostedFacebookCrosspost: null, tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-tok",
    platform: "TIKTOK",
    username: "tok.tok",
    boostedFacebookCrosspost: null, tokenExpiresAt: null,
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

/**
 * ⛔ 2026-08-31 — THE CONTINUE REFUSAL IS OFF SCREEN, NOT GONE.
 * Owner screenshotted "Upload a video to continue." captioned *"remove this
 * subtext"*, and the whole family of six went with it (lib/planner/
 * composer-steps.ts `blockedReason`). The sentence is still in the DOM as
 * `sr-only`, wired to Continue with `aria-describedby` plus `title` — the
 * original objection (a greyed control with only a tooltip is dead on touch
 * and unread by a screen reader) is still true.
 *
 * Asserted, not merely un-asserted: the words must be PRESENT, HIDDEN, and
 * REFERENCED by the disabled button. That fails both ways — if the visible
 * line comes back, and if someone "cleans up" the hidden span.
 */
function expectRefusalAnnouncedNotShown(button: HTMLElement, text: string) {
  const node = screen.getByTestId("composer-blocked-reason");
  expect(node.textContent).toBe(text);
  expect(node.className).toContain("sr-only");
  expect(button.getAttribute("aria-describedby")).toBe(node.id);
  expect(button.getAttribute("title")).toBe(text);
}

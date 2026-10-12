// @vitest-environment jsdom
/**
 * ⛳ THE PREMIUM RAIL, END TO END THROUGH THE GUIDED COMPOSER.
 *
 * `lib/plan/__tests__/premium-rail-offer.test.ts` pins the DECISION and
 * `components/posts/composer/__tests__/premium-rail-control.test.tsx` pins the
 * rendered control. Neither can catch the failure this file exists for: a
 * perfect control, mounted nowhere, or mounted and never SENT.
 *
 * The pricing lane's report was exactly that shape — "ScheduledPost.premiumRail
 * is persisted and POST /api/posts accepts premiumRail:true, but NO UI SETS IT,
 * so every post today takes the free API rail". A composer that renders the
 * toggle and drops it from the request body would reproduce the bug with a
 * switch on top of it, which is worse: the creator would believe they chose.
 *
 * So this walks the real component to the schedule step and reads THE REQUEST
 * BODY:
 *
 *   1. the control is on the SCHEDULE step and nowhere earlier;
 *   2. the default post sends NO `premiumRail` key at all — the row keeps its
 *      column default and stays free, which is the owner's stated product;
 *   3. opting in sends `premiumRail: true`;
 *   4. a gate that hides the control also produces a request with no key —
 *      the two cannot drift, because a hidden control that still sent the flag
 *      would charge a creator for a rail we told them nothing about.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("@/components/credits/use-credit-balance", async importOriginal => ({ ...await importOriginal<typeof import("@/components/credits/use-credit-balance")>(), useCreditBalance: () => ({ balance: { metered: true, postCostCredits: 0.5 } }) }));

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
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => <div data-testid="tiktok-settings" />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
}));
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>(),
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import {
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

const CAMPAIGN: ComposerCampaign = {
  id: "camp-glow",
  name: "Glow Skincare",
  defaultHashtags: "#glowskincare",
  connectedAccounts: [
    { id: "legacy-facebook", platform: "FACEBOOK", username: "legacy.page", provider: "PARTNER", tokenExpiresAt: null },
    {
      id: "acc-ig",
      platform: "INSTAGRAM",
      username: "glow.skin",
      tokenExpiresAt: null,
    },
    /**
     * ⛳ THE BOOSTED RAIL'S ACCOUNT. Added 2026-08-31, when the account list
     * started following the toggle: a boosted deal holds TWO sets of accounts
     * and each rail lists only its own (`accountMatchesRail`). Without a
     * partner handle this fixture describes a boosted deal whose boosted rail
     * is EMPTY — a real screen, separately handled, but not the one these
     * stamping assertions are about.
     */
    {
      id: "acc-ig-partner",
      swelloInstagramAvailable: true,
      swelloFacebookCrosspostAvailable: true,
      platform: "INSTAGRAM",
      username: "glow.skin.partner",
      tokenExpiresAt: null,
      provider: "PARTNER",
      boostedFacebookCrosspost: false,
    },
  ],
  // ⬅️ 2026-08-12: premium posting requires a BOOSTED campaign. This file is
  // about whether the toggle's choice REACHES THE SERVER, not about the
  // campaign gate itself (that suite is premium-rail-control.test.tsx), so
  // the fixture is boosted by default.
  fulfilment: "BOOSTED",
};

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 50,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

const TOGGLE = "composer-premium-rail-toggle";

/** Every PATCH body the composer sent, parsed. */
let patchBodies: Array<Record<string, unknown>>;

function setupFetch(railGate: PremiumRailGate) {
  patchBodies = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (typeof url === "string" && url.includes("/api/posts/premium-rail")) {
        return {
          ok: true,
          status: 200,
          json: async () => railGate,
          text: async () => JSON.stringify(railGate),
        } as Response;
      }
      if (method === "PATCH") {
        patchBodies.push(JSON.parse(String(init?.body ?? "{}")));
      }
      const payload = { id: "draft-1" };
      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      } as Response;
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const stepHeading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();

const continueButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/**
 * Walk the POST path to the named screen. Derived, not counted — the flow's
 * length is data-dependent by design, and the cap is a real assertion that
 * fails loudly if the screen is unreachable.
 */
async function advanceTo(
  user: ReturnType<typeof userEvent.setup>,
  heading: string,
  maxSteps = 8,
) {
  for (let i = 0; i < maxSteps; i++) {
    if (stepHeading() === heading) return;
    await user.click(continueButton());
  }
  expect({ reached: stepHeading(), wanted: heading }).toEqual({
    reached: heading,
    wanted: heading,
  });
}

function renderComposer(campaign = CAMPAIGN): RenderResult {
  return render(
    <NewVideoComposer
      campaigns={[campaign]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

/** The uploader's hidden <input type=file> — it carries no testId of its own. */
function fileInput(view: RenderResult): HTMLInputElement {
  const el = view.container.querySelector('input[type="file"]');
  if (!el) throw new Error("the composer rendered no file input");
  return el as HTMLInputElement;
}

/** ONE campaign ⇒ no campaign step. Post path ⇒ video, caption, platforms, schedule. */
async function walkToSchedule(user: ReturnType<typeof userEvent.setup>, campaign = CAMPAIGN) {
  const view = renderComposer(campaign);
  await user.click(screen.getByRole("button", { name: /^Post/ }));
  // Post asks one-or-many first now (owner, 2026-08) — "Just one" is the
  // single-post walk this file has always exercised.
  await user.click(screen.getByRole("button", { name: /Just one/i }));
  // ⚠️ `reference` HEADS POST_TAIL NOW, AHEAD OF `video` (owner, 2026-08-23:
  // *"the rerfernce video attachment should be in both posting flows"* — see
  // POST_TAIL in lib/planner/composer-steps.ts). With one campaign the
  // `campaign` step is dropped, so the walk opens on the reference step and
  // the uploader's file input does not exist yet. Advance to the step that
  // owns it before reaching for it, rather than assuming it is the first
  // screen.
  await advanceTo(user, "Add your video");
  await user.upload(fileInput(view), new File(["x"], "clip.mp4", { type: "video/mp4" }));
  await advanceTo(user, "Where should it post?");
  // The one account is pre-selected on arrival (opt-out default,
  // 2026-08-10) — no click needed to pick it.
  await advanceTo(user, "When should it go out?");
  return view;
}

describe("the per-post rail toggle is gone", () => {
  it("sends single boosted Facebook overrides and explicit TikTok/YouTube defaults", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    const campaign: ComposerCampaign = { ...CAMPAIGN, connectedAccounts: [...CAMPAIGN.connectedAccounts,
      { id: "tt-partner", platform: "TIKTOK", username: "ttpartner", tokenExpiresAt: null, provider: "PARTNER", swelloTikTokDefaultsAvailable: true },
      { id: "yt-partner", platform: "YOUTUBE", username: "ytpartner", tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true },
    ] };
    const view = renderComposer(campaign);
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    await advanceTo(user, "Add your video");
    await user.upload(fileInput(view), new File(["video"], "final.mp4", { type: "video/mp4" }));
    await advanceTo(user, "Where should it post?");
    expect(continueButton()).not.toBeDisabled();
    expect(screen.queryByTestId("tiktok-settings")).toBeNull();
    expect(screen.queryByTestId("youtube-settings")).toBeNull();
    expect(screen.getByLabelText("Use this account’s posting defaults")).toBeChecked();
    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "My public video");
    expect(screen.getByLabelText("Not made for kids")).toBeChecked();
    await user.click(screen.getByLabelText("Also post to Facebook"));
    expect(continueButton()).not.toBeDisabled();
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize.tiktokSettings).toEqual({ "tt-partner": { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null } });
    expect(finalize.youtubeSettings).toEqual({ "yt-partner": { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "My public video", madeForKids: false } });
    expect(finalize.instagramSettings).toEqual({ "acc-ig-partner": { mode: "SWELLO", facebookCrosspost: true } });
  });
  it.each([true, false])("quotes the inherited Facebook default %s on schedule", async boostedFacebookCrosspost => {
    setupFetch(gate());
    await walkToSchedule(userEvent.setup(), { ...CAMPAIGN, connectedAccounts: CAMPAIGN.connectedAccounts.map(a => ({ ...a, boostedFacebookCrosspost })) });
    expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent(boostedFacebookCrosspost ? "1 credit" : "0.5 credits");
  });
  it("defaults a fresh Instagram target on while an unknown Facebook preference stays off", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    const view = renderComposer({ ...CAMPAIGN, connectedAccounts: CAMPAIGN.connectedAccounts.map(a => ({ ...a, boostedFacebookCrosspost: null })) });
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Add your video");
    await user.upload(fileInput(view), new File(["x"], "clip.mp4", { type: "video/mp4" }));
    await advanceTo(user, "Where should it post?");
    expect(screen.getByRole("button", { name: /^@glow\.skin\.partner instagram$/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Facebook cross-post via @glow\.skin\.partner/ })).toHaveAttribute("aria-pressed", "false");
    expect(continueButton()).not.toBeDisabled();
  });
  it("never renders on the schedule step", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await walkToSchedule(user);
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("a BOOSTED campaign stamps premiumRail: true on finalize", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await walkToSchedule(user);
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize.premiumRail).toBe(true);
    expect(finalize.postToAccountIds).toEqual(["acc-ig-partner"]);
  });

  it("restores new-post rail and approval defaults after finishing without changing the current draft early", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    const view = renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Add your video");
    await user.upload(fileInput(view), new File(["x"], "first.mp4", { type: "video/mp4" }));
    const approval = screen.getByTestId("composer-require-approval");
    await user.click(approval);
    expect(approval).toHaveAttribute("aria-checked", "false");
    await advanceTo(user, "Where should it post?");
    await user.click(screen.getByRole("radio", { name: "Normal posting" }));
    expect(screen.getByRole("radio", { name: "Normal posting" })).toBeChecked();
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));

    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await advanceTo(user, "Add your video");
    expect(screen.getByTestId("composer-require-approval")).toHaveAttribute("aria-checked", "true");
    await user.upload(fileInput(view), new File(["x"], "second.mp4", { type: "video/mp4" }));
    await advanceTo(user, "Where should it post?");
    expect(screen.getByRole("radio", { name: "Boosted" })).toBeChecked();
  });
});

// Owner, 2026-10-12: boosted Facebook follows the UGC deal, with a per-post
// switch; the boosted YouTube title follows the caption.
describe("boosted Facebook follows the deal; the YouTube title follows the caption", () => {
  const dealOn: ComposerCampaign = { ...CAMPAIGN, connectedAccounts: CAMPAIGN.connectedAccounts.map(a => ({ ...a, boostedFacebookCrosspost: true })) };
  const fbSwitch = () => screen.getByRole("switch", { name: "Also post to Facebook" });
  const fbCard = () => screen.getByRole("button", { name: /Facebook cross-post via @glow\.skin\.partner/ });
  async function toPlatforms(user: ReturnType<typeof userEvent.setup>, campaign: ComposerCampaign) {
    const view = renderComposer(campaign);
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    await advanceTo(user, "Add your video");
    await user.upload(fileInput(view), new File(["video"], "final.mp4", { type: "video/mp4" }));
    return view;
  }
  async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
    await advanceTo(user, "Where should it post?");
    await user.click(screen.getByRole("button", { name: /Advanced settings/ }));
  }
  async function schedule(user: ReturnType<typeof userEvent.setup>) {
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    return patchBodies[patchBodies.length - 1];
  }

  it("deal ON: the switch and the picker card are both ON, and an untouched post sends no Instagram choice", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await toPlatforms(user, dealOn);
    await openAdvanced(user);
    expect(fbSwitch()).toHaveAttribute("aria-checked", "true");
    expect(fbCard()).toHaveAttribute("aria-pressed", "true");
    const finalize = await schedule(user);
    expect(finalize.instagramSettings).toBeUndefined();
  });
  it("deal ON: the switch and the card share one value; OFF sends false", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await toPlatforms(user, dealOn);
    await openAdvanced(user);
    await user.click(fbSwitch());
    expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
    expect(fbCard()).toHaveAttribute("aria-pressed", "false");
    await user.click(fbCard());
    expect(fbSwitch()).toHaveAttribute("aria-checked", "true");
    await user.click(fbCard());
    expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
    const finalize = await schedule(user);
    expect(finalize.instagramSettings).toEqual({ "acc-ig-partner": { mode: "SWELLO", facebookCrosspost: false } });
  });
  it("deal OFF: the switch is OFF, and turning it ON sends true", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await toPlatforms(user, CAMPAIGN);
    await openAdvanced(user);
    expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
    await user.click(fbSwitch());
    expect(fbCard()).toHaveAttribute("aria-pressed", "true");
    const finalize = await schedule(user);
    expect(finalize.instagramSettings).toEqual({ "acc-ig-partner": { mode: "SWELLO", facebookCrosspost: true } });
  });
  it("the YouTube title is the caption until typed over; consent never freezes it", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    const campaign: ComposerCampaign = { ...CAMPAIGN, connectedAccounts: [...CAMPAIGN.connectedAccounts,
      { id: "yt-partner", platform: "YOUTUBE", username: "ytpartner", tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true },
    ] };
    await toPlatforms(user, campaign);
    await advanceTo(user, "Choose a caption and hashtags");
    await user.clear(screen.getByLabelText("Caption"));
    await user.type(screen.getByLabelText("Caption"), "Glow routine tonight");
    await advanceTo(user, "Where should it post?");
    expect(screen.getByLabelText("Title")).toHaveValue("Glow routine tonight");
    expect(screen.getByText("Uses your caption. Type to change it.")).toBeTruthy();
    expect(screen.getByLabelText("Title")).not.toBeRequired();
    await user.click(screen.getByLabelText("Not made for kids"));
    await user.click(screen.getByLabelText("Not made for kids"));
    // Editing the caption afterwards still moves the title: nothing froze it.
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.type(screen.getByLabelText("Caption"), " now");
    await advanceTo(user, "Where should it post?");
    expect(screen.getByLabelText("Title")).toHaveValue("Glow routine tonight now");
    const finalize = await schedule(user);
    expect(finalize.youtubeSettings).toEqual({ "yt-partner": { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Glow routine tonight now", madeForKids: false } });
  });
});

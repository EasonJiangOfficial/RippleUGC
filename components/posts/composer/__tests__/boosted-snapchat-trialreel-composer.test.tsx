// @vitest-environment jsdom
/** Boosted Snapchat (0.5 credits like every platform, opt-in, warned) and Instagram trial reels, through the real composer. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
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

import { NewVideoComposer, type ComposerCampaign } from "@/components/posts/composer/NewVideoComposer";
import { SNAPCHAT_WARNING } from "@/components/posts/snapchat-warning";

const IG = { id: "ig-partner", platform: "INSTAGRAM", username: "kentinvests", tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, boostedFacebookCrosspost: false };
const SNAP = { id: "sc-partner", platform: "SNAPCHAT", username: "kenthustles", tokenExpiresAt: null, provider: "PARTNER" };
const campaign = (ig: Record<string, unknown> = {}): ComposerCampaign => ({ id: "camp-kent", name: "Kent", fulfilment: "BOOSTED", connectedAccounts: [{ ...IG, ...ig }, SNAP] as ComposerCampaign["connectedAccounts"] });

let patchBodies: Array<Record<string, unknown>>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  patchBodies = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "PATCH") patchBodies.push(JSON.parse(String(init?.body ?? "{}")));
    const payload = typeof url === "string" && url.includes("/api/posts/premium-rail")
      ? { plan: "MAX", planEligible: true, railAvailable: true, creditMetered: true, balanceCredits: 50, requiredCredits: 0.5, accountStatus: "ACTIVE" }
      : { id: "draft-1" };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) } as Response;
  }));
});

const heading = () => screen.getByRole("heading", { level: 2 }).textContent?.trim();
const next = () => screen.getByRole("button", { name: /Continue|Schedule it/ });
async function advanceTo(user: ReturnType<typeof userEvent.setup>, wanted: string) {
  for (let i = 0; i < 8 && heading() !== wanted; i++) await user.click(next());
  expect(heading()).toBe(wanted);
}
async function toPlatforms(c: ComposerCampaign) {
  const user = userEvent.setup();
  const view = render(<NewVideoComposer campaigns={[c]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Post/ }));
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
  await advanceTo(user, "Add your video");
  await user.upload(view.container.querySelector('input[type="file"]') as HTMLInputElement, new File(["v"], "clip.mp4", { type: "video/mp4" }));
  await advanceTo(user, "Where should it post?");
  return user;
}
const snapRow = () => screen.getByRole("button", { name: /@kenthustles snapchat/i });

describe("Boosted Snapchat in the composer", () => {
  it("is offered with no Free badge, never preselected, and warns once picked", async () => {
    const user = await toPlatforms(campaign());
    expect(snapRow()).toHaveAttribute("aria-pressed", "false");
    expect(within(snapRow()).queryByText("Free")).toBeNull();
    expect(screen.queryByTestId("composer-free-badge")).toBeNull();
    expect(screen.queryByText(SNAPCHAT_WARNING)).toBeNull();
    await user.click(snapRow());
    expect(snapRow()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("composer-snapchat-warning")).toHaveTextContent(SNAPCHAT_WARNING);
  });
  it("is priced at 0.5 (IG + Snapchat = 1 credit) and sent with no settings", async () => {
    const user = await toPlatforms(campaign());
    await user.click(snapRow());
    await advanceTo(user, "When should it go out?");
    expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("1 credit");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize.postToAccountIds).toEqual(expect.arrayContaining(["ig-partner", "sc-partner"]));
    expect(JSON.stringify(finalize)).not.toContain('"sc-partner":');
  });
  it("a Snapchat-only post is priced as one platform, 0.5 credits, never free", async () => {
    const user = await toPlatforms(campaign());
    await user.click(screen.getByRole("button", { name: /@kentinvests instagram/i }));
    await user.click(snapRow());
    await advanceTo(user, "When should it go out?");
    expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5 credits");
    expect(screen.getByTestId("schedule-post-cost-label")).not.toHaveTextContent("Free");
    expect(screen.getByTestId("premium-post-cost-note")).not.toHaveTextContent(/no credits|free/i);
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    expect(patchBodies[patchBodies.length - 1].postToAccountIds).toEqual(["sc-partner"]);
  });
});

describe("Boosted Instagram trial reel in the composer", () => {
  it("has no trial reel control for an account Swello has not made eligible", async () => {
    await toPlatforms(campaign());
    expect(screen.queryByLabelText("Boosted trial reel")).toBeNull();
  });
  it("sends trialReel with the explicit Facebook value shown", async () => {
    const user = await toPlatforms(campaign({ swelloTrialReelAvailable: true }));
    await user.click(screen.getByLabelText("Boosted trial reel"));
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    expect(patchBodies[patchBodies.length - 1].instagramSettings).toEqual({ "ig-partner": { mode: "SWELLO", facebookCrosspost: false, trialReel: true } });
  });
});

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
vi.mock("@/components/posts/InstagramPostSettings", () => ({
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
    {
      id: "acc-ig",
      platform: "INSTAGRAM",
      username: "glow.skin",
      tokenExpiresAt: null,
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

function renderComposer(): RenderResult {
  return render(
    <NewVideoComposer
      campaigns={[CAMPAIGN]}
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
async function walkToSchedule(user: ReturnType<typeof userEvent.setup>) {
  const view = renderComposer();
  await user.click(screen.getByRole("button", { name: /^Post/ }));
  // Post asks one-or-many first now (owner, 2026-08) — "Just one" is the
  // single-post walk this file has always exercised.
  await user.click(screen.getByRole("button", { name: /Just one/i }));
  await user.upload(fileInput(view), new File(["x"], "clip.mp4", { type: "video/mp4" }));
  await advanceTo(user, "Where should it post?");
  // The one account is pre-selected on arrival (opt-out default,
  // 2026-08-10) — no click needed to pick it.
  await advanceTo(user, "When should it go out?");
  return view;
}

describe("the control lives on the SCHEDULE step", () => {
  it("is not on any earlier screen, and IS on the last one", async () => {
    // The point of decision, one control above "Schedule it" — not four screens
    // earlier where the cost would be forgotten.
    setupFetch(gate());
    const user = userEvent.setup();
    const view = renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    expect(screen.queryByTestId(TOGGLE)).toBeNull();

    await user.upload(fileInput(view), new File(["x"], "clip.mp4", { type: "video/mp4" }));
    await advanceTo(user, "Where should it post?");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();

    // Already selected on arrival — no click needed.
    await advanceTo(user, "When should it go out?");
    expect(await screen.findByTestId(TOGGLE)).toBeTruthy();
  });

  // ⛳ POLARITY FLIPPED 2026-08-15 (owner: "for boosted campaigns boosted
  // posting should be selected on default and should allow the user to switch
  // to normal posting if they wanted"). This file's fixture campaign is
  // BOOSTED — premium posting requires one — so ON is the correct opening
  // state here. The unconditional "stays free unless asked" guarantee is
  // unchanged for a NORMAL campaign, where the control is blocked outright,
  // and for anyone who cannot afford it (see the affordability case below).
  it("starts ON on a BOOSTED campaign, and quotes the rate table's price", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await walkToSchedule(user);
    const toggle = await screen.findByTestId(TOGGLE);
    // Applied once the gate lands, so wait rather than assert on first paint.
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByTestId(`${TOGGLE}-cost`).textContent).toContain(
      String(PREMIUM_RAIL_CREDIT_COST),
    );
  });
});

describe("⛳ WHAT ACTUALLY REACHES THE SERVER", () => {
  it("switching to normal sends NO premiumRail key — byte-identical to a free post", async () => {
    // "Every existing client omits the field and therefore keeps posting free,
    // which is exactly right" (app/api/posts/route.ts). Switching the rail off
    // must produce EXACTLY that request — not `premiumRail: false`, which is a
    // different thing on the wire.
    setupFetch(gate());
    const user = userEvent.setup();
    await walkToSchedule(user);
    const toggle = await screen.findByTestId(TOGGLE);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));

    expect(patchBodies.length).toBeGreaterThan(0);
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize).not.toHaveProperty("premiumRail");
  });

  it("⛔ a creator who cannot AFFORD it is NOT defaulted on", async () => {
    // The hole a naive "boosted ⇒ on" default opens: `PremiumRailControl` only
    // locks a blocked toggle while it is OFF, so a defaulted-ON creator who is
    // short would be unlockable and would eat a 402 at submit.
    setupFetch(gate({ balanceCredits: 0 }));
    const user = userEvent.setup();
    await walkToSchedule(user);
    const toggle = await screen.findByTestId(TOGGLE);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize).not.toHaveProperty("premiumRail");
  });

  it("the boosted default sends premiumRail: true", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    await walkToSchedule(user);
    const toggle = await screen.findByTestId(TOGGLE);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));

    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize.premiumRail).toBe(true);
  });

  it("a HIDDEN control cannot send the flag — the unconfigured-partner case", async () => {
    // True in every environment today. The creator is never shown the choice,
    // so the request must not carry it either.
    setupFetch(gate({ railAvailable: false }));
    const user = userEvent.setup();
    await walkToSchedule(user);
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));

    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize).not.toHaveProperty("premiumRail");
  });

  it("an INELIGIBLE tier never sees it either", async () => {
    setupFetch(gate({ plan: "LITE", planEligible: false, creditMetered: false }));
    const user = userEvent.setup();
    await walkToSchedule(user);
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
  });

  it("a creator BELOW the price cannot opt in — the pre-check, in the real flow", async () => {
    // The failure this lane was opened to prevent: opt in, walk the flow, eat a
    // 402 at submit.
    setupFetch(gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST - 1 }));
    const user = userEvent.setup();
    await walkToSchedule(user);
    const toggle = (await screen.findByTestId(TOGGLE)) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize).not.toHaveProperty("premiumRail");
  });

  it("⛳ a NON-boosted campaign shows the toggle BLOCKED and cannot opt in (owner, 2026-08-12)", async () => {
    setupFetch(gate());
    const user = userEvent.setup();
    render(
      <NewVideoComposer
        campaigns={[{ ...CAMPAIGN, fulfilment: "NORMAL" }]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    const fileEl = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileEl, new File(["x"], "clip.mp4", { type: "video/mp4" }));
    await advanceTo(user, "Where should it post?");
    await advanceTo(user, "When should it go out?");

    const toggle = (await screen.findByTestId(TOGGLE)) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    toggle.click();
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const finalize = patchBodies[patchBodies.length - 1];
    expect(finalize).not.toHaveProperty("premiumRail");
  });
});

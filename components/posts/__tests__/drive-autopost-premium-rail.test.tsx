// @vitest-environment jsdom
/**
 * ⛳ THE DRIVE FOLDER'S RAIL CHOICE, THROUGH THE REAL PANEL.
 *
 * Owner, 2026-08-14: *"For Google Drive I should be able to choose whether post
 * should be posted normally or boosted depending on the campaign status,
 * boosted or normal"*, with boosted the default on a boosted campaign.
 *
 * `lib/plan/__tests__/premium-rail-offer.test.ts` pins the DECISION and
 * `components/posts/composer/__tests__/premium-rail-control.test.tsx` pins the
 * rendered control. Neither can catch the failure this file exists for — the
 * same one the composer lane hit: a perfect control, mounted nowhere, or
 * mounted and never SENT. A panel that renders the toggle and drops it from the
 * PATCH body reproduces the bug with a switch on top of it, which is worse,
 * because the creator would believe they chose.
 *
 * So this walks the real `DriveAutoPostSettings` and reads THE REQUEST BODY:
 *
 *   1. on a BOOSTED campaign the control is offered and reads ON by default —
 *      `premiumRail` is NULL on a fresh folder, and null means "follow the
 *      campaign", so showing OFF would misdescribe what the next import does;
 *   2. saving without touching it sends `premiumRail: null` — still "never
 *      chose", NOT a fabricated `false`;
 *   3. turning it OFF sends `premiumRail: false` — the actual feature, and the
 *      one state a boolean-with-default column could not have expressed;
 *   4. a NORMAL campaign gets the control GREYED with a reason, never hidden
 *      (the owner's hide-vs-disable line: boosting a campaign is fixable from
 *      here, an ineligible plan and an unconfigured Sheet are not);
 *   5. an ineligible plan renders NOTHING — no switch that appears to buy
 *      something and does not.
 *
 * HONEST LIMIT: jsdom does no layout, so this proves the MECHANISM (what is in
 * the DOM, what reaches the request body), not the pixels.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial, animate, exit, transition, whileTap, whileHover,
            variants, layout, layoutId, ...rest
          } = props;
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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => null,
  DEFAULT_TIKTOK_SETTINGS: {
    privacyLevel: "PUBLIC_TO_EVERYONE", privacyLevelOptions: [], allowComment: true,
    allowDuet: false, allowStitch: false, disclosureEnabled: false,
    isBrandOrganic: false, isBrandedContent: false,
  },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => null,
  DEFAULT_YOUTUBE_SETTINGS: { title: "", privacy: "public", categoryId: "22", madeForKids: null },
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => null,
  DEFAULT_INSTAGRAM_SETTINGS: { trialReel: false, trialReelType: "manual" },
}));
vi.mock("@/components/posts/DriveUploaderInstructions", () => ({
  DriveUploaderInstructions: () => null,
}));
vi.mock("@/components/posts/DriveReadyFolderField", () => ({
  DriveReadyFolderField: () => null,
}));

const CAMPAIGN_ID = "camp-1";

function watchConfig(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    campaignId: CAMPAIGN_ID,
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: null,
    isActive: true,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: "Europe/London",
    autoApprove: true,
    // A fresh folder: the creator has never chosen a rail.
    premiumRail: null,
    postToAccountIds: ["acct-tiktok"],
    driveConnected: true,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    igTrialReelType: null,
    ...overrides,
  };
}

function campaigns(fulfilment: "NORMAL" | "BOOSTED") {
  return [
    {
      id: CAMPAIGN_ID,
      name: "Mohammed Studies",
      color: null,
      dailyVideos: 1,
      fulfilment,
      connectedAccounts: [
        {
          id: "acct-tiktok",
          platform: "TIKTOK",
          username: "mohammedstudies",
          tokenExpiresAt: null,
          provider: null,
        },
      ],
      brandId: null,
      brand: null,
    },
  ];
}

/** An eligible, funded PRO creator on a provisioned deployment. */
const GATE_OK = {
  plan: "PRO",
  planEligible: true,
  railAvailable: true,
  creditMetered: true,
  balanceCredits: 100,
  requiredCredits: 0.5,
  accountStatus: "ACTIVE" as const,
};

let patchBodies: Record<string, unknown>[] = [];

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function wireFetch(opts: {
  fulfilment: "NORMAL" | "BOOSTED";
  gate?: typeof GATE_OK;
  config?: ReturnType<typeof watchConfig>;
}) {
  const config = opts.config ?? watchConfig();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/user/plan") {
      return jsonRes(200, {
        isPro: true, isUltra: false, trial: { isTrialing: false },
        proFeaturesAvailable: true,
        // 2026-08-15: DriveAutoPostSettings' interactive/read-only split now
        // reads `softwareFeaturesAvailable` (owner: LITE gets every software
        // feature, Drive import included). Without it `isPro` resolves false
        // and the whole panel renders read-only, hiding the campaign picker,
        // Save Settings, and the rail toggle this suite exercises.
        softwareFeaturesAvailable: true,
      });
    }
    if (url === "/api/campaigns") return jsonRes(200, campaigns(opts.fulfilment));
    if (url === "/api/posts/premium-rail") {
      return jsonRes(200, opts.gate ?? GATE_OK);
    }
    if (url.endsWith("/drive-watch") && method === "GET") return jsonRes(200, config);
    if (url.endsWith("/drive-watch") && method === "PATCH") {
      patchBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return jsonRes(200, config);
    }
    return jsonRes(404, { error: `unrouted ${method} ${url}` });
  }) as unknown as typeof fetch;
}

async function openPanel(opts: Parameters<typeof wireFetch>[0]) {
  wireFetch(opts);
  render(<DriveAutoPostSettings />);
  await screen.findByRole("option", { name: "Mohammed Studies" });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: CAMPAIGN_ID },
  });
  await screen.findByRole("button", { name: /Save Settings/ });
}

const toggle = () => screen.queryByTestId("drive-premium-rail-toggle");
const block = () => screen.queryByTestId("drive-premium-rail-toggle-block");
/**
 * The Drive-only scope note. The shared control's copy is written for ONE post
 * ("Post this one...", "N credits total"), which is misleading on a FOLDER
 * default that applies to every import and is charged for each one — so the
 * note has to be there whenever the control is, and absent whenever it is not.
 */
const scopeNote = () =>
  screen.queryByText(/default for every video this folder auto-posts/i);

async function save() {
  fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
  await waitFor(() => expect(patchBodies.length).toBeGreaterThan(0));
  return patchBodies[patchBodies.length - 1];
}

beforeEach(() => {
  vi.clearAllMocks();
  patchBodies = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("Drive auto-post — the folder's rail control", () => {
  it("offers it on a BOOSTED campaign, reading ON because null follows the campaign", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    await waitFor(() => expect(block()).not.toBeNull());
    expect(toggle()).toBeChecked();
    // The price on the shared control reads as a one-off; this says otherwise.
    expect(scopeNote()).not.toBeNull();
  });

  it("sends premiumRail: null when the creator never touched it", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    await waitFor(() => expect(block()).not.toBeNull());
    const body = await save();
    expect(Object.hasOwn(body, "premiumRail")).toBe(true);
    expect(body.premiumRail).toBeNull();
  });

  it("sends premiumRail: false when the creator turns it OFF — the actual feature", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    await waitFor(() => expect(block()).not.toBeNull());
    fireEvent.click(toggle()!);
    await waitFor(() => expect(toggle()).not.toBeChecked());
    expect((await save()).premiumRail).toBe(false);
  });

  it("greys it out on a NORMAL campaign rather than hiding it", async () => {
    await openPanel({ fulfilment: "NORMAL" });
    await waitFor(() => expect(block()).not.toBeNull());
    // Visible (so the creator learns boosting exists) but not switchable ON.
    expect(toggle()).toBeDisabled();
    expect(toggle()).not.toBeChecked();
  });

  it("renders NOTHING on a plan that cannot reach the partner at all", async () => {
    await openPanel({
      fulfilment: "BOOSTED",
      gate: { ...GATE_OK, plan: "LITE", planEligible: false },
    });
    await screen.findByRole("button", { name: /Save Settings/ });
    expect(block()).toBeNull();
    // ...and the note must go with it, or the panel advertises a rail we are
    // deliberately not offering.
    expect(scopeNote()).toBeNull();
  });

  it("renders NOTHING when this deployment's handoff Sheet is unconfigured", async () => {
    await openPanel({
      fulfilment: "BOOSTED",
      gate: { ...GATE_OK, railAvailable: false },
    });
    await screen.findByRole("button", { name: /Save Settings/ });
    expect(block()).toBeNull();
    expect(scopeNote()).toBeNull();
  });
});

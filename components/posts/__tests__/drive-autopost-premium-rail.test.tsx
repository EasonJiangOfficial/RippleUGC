// @vitest-environment jsdom
/**
 * ⛳ THE DRIVE FOLDER'S RAIL CHOICE, THROUGH THE REAL PANEL.
 *
 * ═══ THE RULING THIS FILE NOW ENCODES (owner, 2026-08-31) ═════════════════
 * *"For every campaign, for Boosted campaigns on the Google Drive thing, the
 * user should be able to select if they want it normally posted or Boosted and
 * also the hour time frames every day. Obviously make sure that it allows for
 * the 3-hour rule for Boosted posting and then make sure that the count
 * selection for Boosted versus normal is correct on there too."*
 *
 * ⚠️ SUPERSEDES the 2026-08-15 "campaign owns the rail, that switch is dead"
 * ruling, which these test BODIES had been rewritten to assert (control GONE on
 * every campaign) while this docblock still described the 2026-08-14 ask. Both
 * halves now say the same thing, and its route-side twin
 * (app/api/campaigns/[id]/drive-watch/__tests__/route-premium-rail.test.ts)
 * carries the same record.
 *
 * `lib/plan/__tests__/premium-rail-offer.test.ts` pins the DECISION and
 * `components/posts/composer/__tests__/premium-rail-control.test.tsx` pins the
 * rendered control. Neither can catch the failure this file exists for: a
 * perfect control, mounted nowhere, or mounted and never SENT. A panel that
 * renders the toggle and drops it from the PATCH body reproduces the bug with a
 * switch on top of it, which is worse, because the creator would believe they
 * chose.
 *
 * So this walks the real `DriveAutoPostSettings` and reads THE REQUEST BODY:
 *
 *   1. on a BOOSTED campaign the control is offered and reads ON by default —
 *      `premiumRail` is NULL on a fresh folder, and null means "follow the
 *      campaign", so showing OFF would misdescribe what the next import does;
 *   2. turning it OFF sends `premiumRail: false` — the actual feature, and the
 *      one state a boolean-with-a-default column could not have expressed;
 *   3. a NORMAL campaign gets NO toggle. The boosted rail is not merely
 *      unselected there, it is unreachable, and *"normal campaigns can only
 *      post normally"*;
 *   4. THE ACCOUNT LIST FOLLOWS THE TOGGLE, because a boosted deal's two rails
 *      hold genuinely different handles — and picking the wrong ones is a MONEY
 *      bug, not a cosmetic one (`PREMIUM_POST_CREDITS * targetCount`);
 *   5. the daily posting window is on screen and reaches the request body.
 *
 * HONEST LIMIT: jsdom does no layout, so this proves the MECHANISM (what is in
 * the DOM, what reaches the request body), not the pixels.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import { scheduleLeadTime } from "@/lib/scheduling/lead-time";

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
    postWindowStartHour: null,
    postWindowEndHour: null,
    postToAccountIds: ["acct-tiktok", "acct-partner"],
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
      // ⛳ THE DEAL HAS DEFAULT HASHTAGS. Since 2026-09-02 the panel refuses to
      // connect or re-save a folder whose deal has none (owner: *"if that's not
      // set it should just force you to set them"*), so a fixture without them
      // would be exercising the refusal rather than the behaviour under test.
      // The gate itself is covered by drive-default-hashtags-required.test.tsx.
      defaultHashtags: "#ugc",
      color: null,
      dailyVideos: 1,
      fulfilment,
      // ⛳ BOTH RAILS ON ONE DEAL, which is the shape the whole feature exists
      // for: `provider: "PARTNER"` is the boosted handle (a token-less row the
      // partner posts by hand), everything else is the creator's own API
      // account. `/api/campaigns` returns them in ONE undifferentiated list.
      connectedAccounts: [
        {
          id: "acct-tiktok",
          platform: "TIKTOK",
          username: "mohammedstudies",
          tokenExpiresAt: null,
          provider: null,
        },
        {
          id: "acct-partner",
          platform: "INSTAGRAM",
          username: "ripplepartner",
          tokenExpiresAt: null,
          provider: "PARTNER",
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
  extraAccounts?: Array<{ id: string; platform: string; username: string; provider: string; tokenExpiresAt: null }>;
  gate?: typeof GATE_OK;
  config?: ReturnType<typeof watchConfig>;
  campaignExtra?: Record<string, unknown>;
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
    if (url === "/api/campaigns") return jsonRes(200, campaigns(opts.fulfilment).map(campaign => ({ ...campaign, ...opts.campaignExtra, connectedAccounts: [...campaign.connectedAccounts, ...(opts.extraAccounts ?? [])] })));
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

/**
 * ⛳ RE-EXPRESSED 2026-09-02, NOT WEAKENED. Owner: *"the selector shouldnt be a
 * default selector, use the same selector components as the posting flow ...
 * it should have the icon of the ugc deal, name, color stripe, boosted
 * status"*. The deal picker was a native `<select>`, so these helpers drove it
 * with `fireEvent.change`. It is a Radix `Select` mounting `DealOptionRow` now
 * — the trigger is a `button role="combobox"` and the options only exist once
 * it is open. The fact asserted is unchanged (this panel is showing THIS
 * deal); only the way the control is operated has changed, because the control
 * changed. Driven exactly as the batch composer's own deal dropdown is
 * (components/posts/composer/__tests__/batch-entry-and-organiser.test.tsx).
 */
async function openPanel(opts: Parameters<typeof wireFetch>[0]) {
  wireFetch(opts);
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select"));
  fireEvent.click(await screen.findByRole("option", { name: /Mohammed Studies/ }));
  await screen.findByRole("button", { name: /Save Settings/ });
}

const toggle = () => screen.queryByTestId("drive-premium-rail-toggle");
/**
 * ⛳ A SEGMENTED RADIO GROUP SINCE 2026-08-31. Owner, verbatim: *"This is not
 * the type of toggle I want... It should just be like both of them are there
 * and then you switch between them"*. `toggle()` is now the GROUP; each rail
 * is its own radio under it, so "turn boosted off" is "pick the Normal posting
 * segment" and "reads ON by default" is "the Boosted radio is checked".
 */
const railRadio = (rail: "BOOSTED" | "NORMAL") =>
  screen.getByTestId(`drive-premium-rail-toggle-${rail}`) as HTMLInputElement;
const chooseRail = (rail: "BOOSTED" | "NORMAL") =>
  fireEvent.click(railRadio(rail));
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
  // The panel parks a pre-consent rail/caption choice in sessionStorage (see
  // the "where the rail control is mounted" block). It is per-tab and real, so
  // one test's parked choice would otherwise be the next test's starting state.
  try {
    sessionStorage.clear();
  } catch {
    /* storage disabled in this environment */
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("Drive auto-post — the folder's rail control", () => {
  it("is OFFERED on a BOOSTED campaign and reads ON by default", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    const t = toggle();
    expect(t).not.toBeNull();
    // NULL means "follow the campaign", and a boosted campaign's default IS the
    // boosted rail — showing OFF would misdescribe what the next import does.
    expect(railRadio("BOOSTED").checked).toBe(true);
    expect(railRadio("NORMAL").checked).toBe(false);
    // The shared control's copy is per-POST; this is a folder default charged
    // for every import, so the scope has to be stated or the price reads wrong.
    expect(scopeNote()).not.toBeNull();
  });

  it("sends premiumRail: false when the creator turns boosted OFF", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    chooseRail("NORMAL");
    const body = await save();
    expect(body.premiumRail).toBe(false);
  });

  it("sends the untouched default as null — 'never chose', not a fabricated false", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    const body = await save();
    expect(Object.hasOwn(body, "premiumRail")).toBe(true);
    expect(body.premiumRail).toBeNull();
  });

  it("is GONE on a NORMAL campaign — normal campaigns can only post normally", async () => {
    await openPanel({ fulfilment: "NORMAL" });
    await screen.findByRole("button", { name: /Save Settings/ });
    expect(toggle()).toBeNull();
    expect(scopeNote()).toBeNull();
  });

  it("does not invent a rail for a NORMAL campaign's request body", async () => {
    // A normal deal is never offered the choice, so writing a value for it would
    // be the panel deciding something the creator was never asked.
    await openPanel({ fulfilment: "NORMAL" });
    const body = await save();
    expect(body).not.toHaveProperty("premiumRail");
  });
});

/**
 * ⛳ THE ACCOUNT LIST FOLLOWS THE TOGGLE (owner, 2026-08-31: *"make sure that
 * the count selection for Boosted versus normal is correct on there too"*).
 *
 * This is the MONEY half. `/api/campaigns` returns the partner's handles and
 * the creator's own API accounts in one list and the panel auto-selected ALL of
 * them, so a boosted folder carried the creator's own accounts as boosted
 * targets — billed at `PREMIUM_POST_CREDITS` per platform for destinations the
 * partner cannot post to. The rails are disjoint, so a flip cannot carry picks
 * across; it replaces them.
 */
describe("Drive auto-post — the account list follows the rail", () => {
  const legacyFacebook = { id: "legacy-fb", platform: "FACEBOOK", username: "legacy.page", provider: "PARTNER", tokenExpiresAt: null };
  it("blocks a retained legacy Facebook target until the user removes it", async () => {
    await openPanel({ fulfilment: "BOOSTED", extraAccounts: [legacyFacebook], config: watchConfig({ postToAccountIds: ["acct-partner", "legacy-fb"] }) });
    expect(await screen.findByText(/Legacy Facebook target @legacy.page/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
    expect(patchBodies).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Remove legacy Facebook selection" }));
    expect((await save()).postToAccountIds).toEqual(["acct-partner"]);
  });
  it("does not auto-select legacy Facebook after a rail round trip", async () => {
    await openPanel({ fulfilment: "BOOSTED", extraAccounts: [legacyFacebook], config: watchConfig({ postToAccountIds: ["acct-partner"] }) });
    expect(screen.queryByText(/legacy.page/)).toBeNull();
    chooseRail("NORMAL");
    chooseRail("BOOSTED");
    expect((await save()).postToAccountIds).toEqual(["acct-partner"]);
  });
  it("shows only the partner's handles while boosted is ON", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    expect(screen.queryByText(/ripplepartner/)).not.toBeNull();
    expect(screen.queryByText(/mohammedstudies/)).toBeNull();
  });

  it("shows only the creator's own accounts once boosted is OFF", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    chooseRail("NORMAL");
    await waitFor(() =>
      expect(screen.queryByText(/mohammedstudies/)).not.toBeNull(),
    );
    expect(screen.queryByText(/ripplepartner/)).toBeNull();
  });

  it("never sends the other rail's accounts after a flip", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    chooseRail("NORMAL");
    const body = await save();
    expect(body.premiumRail).toBe(false);
    expect(body.postToAccountIds).toEqual(["acct-tiktok"]);
  });

  it("a NORMAL campaign never shows a partner handle", async () => {
    await openPanel({ fulfilment: "NORMAL" });
    await screen.findByRole("button", { name: /Save Settings/ });
    expect(screen.queryByText(/ripplepartner/)).toBeNull();
    expect(screen.queryByText(/mohammedstudies/)).not.toBeNull();
  });
});

/** ⛳ THE DAILY POSTING WINDOW — *"and also the hour time frames every day"*. */
describe("Drive auto-post — the daily posting window", () => {
  it("defaults to the historic 09:00-21:00 on a legacy folder and sends it", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    expect(
      (screen.getByTestId("drive-window-start-hour") as HTMLSelectElement).value,
    ).toBe("9");
    expect(
      (screen.getByTestId("drive-window-end-hour") as HTMLSelectElement).value,
    ).toBe("21");
    const body = await save();
    expect(body.postWindowStartHour).toBe(9);
    expect(body.postWindowEndHour).toBe(21);
  });

  it("sends the hours the creator picked", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    fireEvent.change(screen.getByTestId("drive-window-start-hour"), {
      target: { value: "11" },
    });
    fireEvent.change(screen.getByTestId("drive-window-end-hour"), {
      target: { value: "17" },
    });
    const body = await save();
    expect(body.postWindowStartHour).toBe(11);
    expect(body.postWindowEndHour).toBe(17);
  });

  it("pre-fills a stored window", async () => {
    await openPanel({
      fulfilment: "BOOSTED",
      config: watchConfig({ postWindowStartHour: 8, postWindowEndHour: 12 }),
    });
    expect(
      (screen.getByTestId("drive-window-start-hour") as HTMLSelectElement).value,
    ).toBe("8");
    expect(
      (screen.getByTestId("drive-window-end-hour") as HTMLSelectElement).value,
    ).toBe("12");
  });

  it("refuses to send an inverted window", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    fireEvent.change(screen.getByTestId("drive-window-start-hour"), {
      target: { value: "20" },
    });
    fireEvent.change(screen.getByTestId("drive-window-end-hour"), {
      target: { value: "8" },
    });
    expect(screen.queryByTestId("drive-window-error")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(screen.queryByTestId("drive-window-error")).not.toBeNull());
    expect(patchBodies.length).toBe(0);
  });
});

/**
 * ⛳ THE RAIL CONTROL IS VISIBLE WITHOUT SCROLLING PAST THE CONSENT.
 *
 * Owner, 2026-09-02: *"And if it's a boosted campaign, there should be a
 * setting to either post normally or with boosted"* — asked for a control that
 * already existed. It was mounted ~300 lines down inside the
 * `driveWatch?.driveConnected` block, so a creator who had not finished the
 * Google consent could not see it at all, which reads exactly like it was never
 * built. It now sits beside the caption card at the top of the section.
 *
 * `stampPremiumRail`'s contract is untouched by the move: the campaign GATES,
 * the folder CHOOSES, null follows the campaign, and a NORMAL deal is never
 * boosted whatever is stored.
 */
describe("Drive auto-post — where the rail control is mounted", () => {
  function wireUnconnected(fulfilment: "NORMAL" | "BOOSTED") {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/user/plan") {
        return jsonRes(200, {
          isPro: true,
          isUltra: false,
          trial: { isTrialing: false },
          proFeaturesAvailable: true,
          softwareFeaturesAvailable: true,
        });
      }
      if (url === "/api/campaigns") return jsonRes(200, campaigns(fulfilment));
      if (url === "/api/posts/premium-rail") return jsonRes(200, GATE_OK);
      if (url.endsWith("/drive-watch") && method === "GET") {
        return jsonRes(404, { error: "no watch folder" });
      }
      return jsonRes(404, { error: `unrouted ${method} ${url}` });
    }) as unknown as typeof fetch;
  }

  async function openUnconnected(fulfilment: "NORMAL" | "BOOSTED") {
    wireUnconnected(fulfilment);
    render(<DriveAutoPostSettings />);
    fireEvent.click(await screen.findByTestId("drive-campaign-select"));
    fireEvent.click(await screen.findByRole("option", { name: /Mohammed Studies/ }));
    await screen.findByTestId("drive-caption-settings");
  }

  beforeEach(() => {
    try {
      sessionStorage.clear();
    } catch {
      /* storage disabled in this environment */
    }
  });

  it("a BOOSTED deal shows the choice BEFORE Drive is connected", async () => {
    await openUnconnected("BOOSTED");
    expect(screen.queryByTestId("drive-premium-rail-block")).not.toBeNull();
    expect(toggle()).not.toBeNull();
    expect(railRadio("BOOSTED").checked).toBe(true);
  });

  it("a NORMAL deal shows no rail card at all, advice included", async () => {
    await openUnconnected("NORMAL");
    expect(screen.queryByTestId("drive-premium-rail-block")).toBeNull();
    expect(toggle()).toBeNull();
    expect(scopeNote()).toBeNull();
  });

  it("a NORMAL deal still has no rail card once connected", async () => {
    await openPanel({ fulfilment: "NORMAL" });
    expect(screen.queryByTestId("drive-premium-rail-block")).toBeNull();
  });

  it("carries a pre-consent rail choice through the redirect", async () => {
    await openUnconnected("BOOSTED");
    chooseRail("NORMAL");
    cleanup();
    // The OAuth stub row comes back with premiumRail null: never chosen.
    await openPanel({ fulfilment: "BOOSTED" });
    expect(railRadio("NORMAL").checked).toBe(true);
  });
});

/**
 * ⛳ ONE SCHEDULER, ONE RULE DIFFERENCE (owner ruling, 2026-09-02: *"time
 * scheduling should work differently with boosted versus normal. Actually I'm
 * not really sure about this. Maybe they can function the same"*).
 *
 * They function the same. Every scheduling control is shared; the only
 * difference is the lead time, and that is already ONE predicate —
 * `scheduleLeadTime` — which `lib/drive/schedule-time.ts` calls for the
 * folder's resolved rail. The panel therefore READS the label off that same
 * function rather than writing "3 hours" out a second time, so the number the
 * creator sees cannot drift from the number the scheduler enforces.
 */
describe("Drive auto-post — the boosted lead time is stated, not duplicated", () => {
  it("uses the label scheduleLeadTime returns, not a literal", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    const note = screen.getByTestId("drive-rail-scope-note");
    expect(note.textContent).toContain(scheduleLeadTime({ boosted: true }).label);
  });

  // Ruling 2026-10-17: a held Boosted import needs 4 hours (lead-time.ts), and
  // a brand gate holds every import, so the note states that rule instead.
  it("a brand-gated deal states the 4-hour approval rule, never the partner's name", async () => {
    await openPanel({ fulfilment: "BOOSTED", campaignExtra: { brandId: "brand-1", brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" }, requireApproval: true, approvalMode: "ON_SITE" } });
    const note = screen.getByTestId("drive-rail-scope-note");
    expect(note.textContent).toMatch(/needs approval, and approval closes 3 hours before a boosted post goes out, so its posts are scheduled at least 4 hours ahead\./);
    expect(note.textContent).not.toMatch(/swello/i);
    expect(note.textContent).not.toContain("3 hours ahead");
  });

  it("reacts to the toggle: the boosted-only line goes when Normal is picked", async () => {
    await openPanel({ fulfilment: "BOOSTED" });
    expect(screen.queryByTestId("drive-rail-scope-note")).not.toBeNull();
    chooseRail("NORMAL");
    await waitFor(() =>
      expect(screen.queryByTestId("drive-rail-scope-note")).toBeNull(),
    );
    chooseRail("BOOSTED");
    await waitFor(() =>
      expect(screen.queryByTestId("drive-rail-scope-note")).not.toBeNull(),
    );
  });
});

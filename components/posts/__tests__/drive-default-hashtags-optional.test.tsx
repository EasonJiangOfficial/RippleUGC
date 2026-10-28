// @vitest-environment jsdom
/**
 * ⛳ HASHTAGS ARE OPTIONAL FOR THE GOOGLE DRIVE POSTER.
 *
 * Owner, 2026-09-02: *"Also for the Google Drive poster the hashtags are
 * optional not required"*.
 *
 * That reverses the gate this file used to pin, added the same day in
 * 07d51c5f8 on the strength of an earlier reading (*"...or if that's not set it
 * should just force you to set them"*). The owner has since said plainly that
 * hashtags are OPTIONAL, so the file is rewritten rather than deleted: it now
 * guards the opposite fact, and a future reader can see which way the decision
 * went and when.
 *
 * WHAT IS PINNED NOW. A folder whose deal has NO `defaultHashtags` must be able
 * to connect, save, and post. There is no disabled Connect button, no refused
 * save, and no "Required before this folder can post" badge. Posts simply go
 * out with no hashtags — `resolveFillHashtags` (lib/drive/slot-fill.ts) and
 * `resolvePublishHashtags` (lib/posts/final-caption.ts) both return null for an
 * empty deal default, `buildFinalCaption` then emits the description alone, and
 * the EXTERNAL_HANDOFF sheet writer writes `post.hashtags ?? ""`. Nothing on
 * the path requires a value.
 *
 * WHAT IS KEPT. The `SetDefaultHashtagsPrompt` editor stays mounted — the owner
 * still wants to be able to SET the campaign default from this panel. Only the
 * compulsion is gone.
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

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => null,
  DEFAULT_TIKTOK_SETTINGS: {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    privacyLevelOptions: [],
    allowComment: true,
    allowDuet: false,
    allowStitch: false,
    disclosureEnabled: false,
    isBrandOrganic: false,
    isBrandedContent: false,
  },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => null,
  DEFAULT_YOUTUBE_SETTINGS: {
    title: "",
    privacy: "public",
    categoryId: "24",
    madeForKids: false,
  },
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
    scheduleInterval: 180,
    scheduleStartTime: "09:00",
    customTimes: null,
    timezone: "Europe/London",
    autoApprove: true,
    postToAccountIds: ["acct-ig"],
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
    captionMode: "filename",
    customCaption: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}


function campaigns(opts: {
  defaultHashtags?: string | null;
  brandOwned?: boolean;
}) {
  return [
    {
      id: CAMPAIGN_ID,
      name: "Mohammed Studies",
      color: null,
      dailyVideos: 1,
      defaultHashtags: opts.defaultHashtags ?? null,
      connectedAccounts: [
        {
          id: "acct-ig",
          platform: "INSTAGRAM",
          username: "mohammedstudies",
          tokenExpiresAt: null,
          provider: null,
        },
      ],
      brandId: opts.brandOwned ? "brand-1" : null,
      brand: opts.brandOwned
        ? { id: "brand-1", brandName: "Acme", orgType: "BRAND" }
        : null,
    },
  ];
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let lastSaveBody: Record<string, unknown> | null = null;

function wireFetch(
  config: ReturnType<typeof watchConfig> | null,
  deals: ReturnType<typeof campaigns>,
) {
  lastSaveBody = null;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/user/plan") {
      return jsonRes(200, {
        isPro: true,
        softwareFeaturesAvailable: true,
        trial: { isTrialing: false },
      });
    }
    if (url === "/api/campaigns") return jsonRes(200, deals);
    if (url.endsWith("/drive-watch") && method === "GET") {
      return config
        ? jsonRes(200, config)
        : jsonRes(404, { error: "no watch folder" });
    }
    if (url.endsWith("/drive-watch") && (method === "PATCH" || method === "POST")) {
      lastSaveBody = JSON.parse(String(init?.body ?? "{}"));
      return jsonRes(200, { ...(config ?? {}), ...lastSaveBody });
    }
    if (url.startsWith("/api/drive/folders")) {
      return jsonRes(200, { folders: [] });
    }
    return jsonRes(404, { error: `unrouted ${method} ${url}` });
  }) as unknown as typeof fetch;
}

/** Mount and pick the deal in the Radix picker. */
async function openPanel(
  config: ReturnType<typeof watchConfig> | null,
  deals: ReturnType<typeof campaigns>,
) {
  wireFetch(config, deals);
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select"));
  fireEvent.click(await screen.findByRole("option", { name: /Mohammed Studies/ }));
  await screen.findByTestId("drive-folder-section");
}

beforeEach(() => {
  vi.clearAllMocks();
  lastSaveBody = null;
});
afterEach(() => cleanup());

describe("Drive auto-post — the deal's default hashtags are OPTIONAL", () => {
  it("leaves Connect enabled, and prints no requirement, when the deal has none", async () => {
    await openPanel(null, campaigns({ defaultHashtags: null }));

    // The gate's two markers are gone for good.
    expect(screen.queryByTestId("drive-hashtags-required")).toBeNull();
    expect(screen.queryByTestId("drive-connect-blocked-hashtags")).toBeNull();
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
  });

  it("says the empty state plainly, in a neutral tone, not as a warning", async () => {
    await openPanel(null, campaigns({ defaultHashtags: null }));
    const hint = screen.getByTestId("drive-hashtags-optional");
    expect(hint).toBeInTheDocument();
    expect(hint.textContent).toMatch(/optional/i);
    // Not styled as a warning — an empty value is a supported state.
    expect(hint.className).not.toMatch(/warning|danger/);
  });

  it("still offers the editor, so the default CAN be set from this panel", async () => {
    await openPanel(null, campaigns({ defaultHashtags: null }));
    expect(screen.getByTestId("drive-default-hashtags")).toBeInTheDocument();
  });

  it("whitespace is not a value, and still does not block anything", async () => {
    await openPanel(null, campaigns({ defaultHashtags: "   " }));
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
    expect(screen.getByTestId("drive-hashtags-optional")).toBeInTheDocument();
  });

  it("connects fine once the deal DOES have hashtags", async () => {
    await openPanel(null, campaigns({ defaultHashtags: "#ugc #coffee" }));

    expect(screen.queryByTestId("drive-hashtags-optional")).toBeNull();
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
  });

  /** ⛳ THE EMPTY-HASHTAG HAPPY PATH — the whole point of the reversal. */
  it("SAVES an existing folder whose deal has no hashtags, with no refusal", async () => {
    await openPanel(watchConfig(), campaigns({ defaultHashtags: null }));

    fireEvent.click(await screen.findByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(lastSaveBody).not.toBeNull());
    expect(toastError).not.toHaveBeenCalled();
  });

  it("saves normally once the deal has hashtags", async () => {
    await openPanel(watchConfig(), campaigns({ defaultHashtags: "#ugc" }));

    fireEvent.click(await screen.findByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(lastSaveBody).not.toBeNull());
  });

  it("a BRAND-OWNED deal is unaffected — it never showed a requirement either", async () => {
    await openPanel(
      null,
      campaigns({ defaultHashtags: null, brandOwned: true }),
    );

    expect(screen.queryByTestId("drive-hashtags-required")).toBeNull();
    expect(screen.queryByTestId("drive-hashtags-optional")).toBeNull();
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
  });
});


it.each([false, true])("Drive selection follows server tokenExpired:%s for an expired direct access token", async (tokenExpired) => {
  const deals = campaigns({});
  Object.assign(deals[0].connectedAccounts[0], { platform: "YOUTUBE", username: "refreshable-channel", provider: "YOUTUBE_DIRECT", tokenExpiresAt: "2020-01-01T00:00:00.000Z", tokenExpired });
  await openPanel(watchConfig(), deals);
  const choice = screen.queryByText("@refreshable-channel");
  if (tokenExpired) expect(choice).toBeNull();
  else {
    expect(choice).toBeInTheDocument();
    expect(choice!.closest("label")!.querySelector("input")).not.toBeDisabled();
  }
});

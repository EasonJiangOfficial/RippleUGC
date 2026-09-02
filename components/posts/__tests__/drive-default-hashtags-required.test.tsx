// @vitest-environment jsdom
/**
 * ⛳ "FORCE YOU TO SET THEM" — the Drive panel refuses to CONNECT or RE-SAVE a
 * watch folder while the UGC Deal it posts for has no `defaultHashtags`.
 *
 * Owner, 2026-09-02: *"You shouldn't be overwriting the hashtags for Google
 * Drive posting. It should just use the default hashtags in the campaign or if
 * that's not set it should just force you to set them"*.
 *
 * WHICH DOOR, AND WHY. The block sits on the two doors that CREATE or CHANGE a
 * folder, not on scheduling. Letting the connection through and refusing to
 * schedule afterwards manufactures the worst state this feature has: a folder
 * that reads "Watching" and quietly posts nothing for a week before anyone
 * notices. An already-connected folder therefore keeps running while its deal
 * is fixed; nothing is switched off underneath a creator.
 *
 * NEVER FOR A BRAND-OWNED DEAL. `PATCH /api/campaigns/[id]` strips
 * `defaultHashtags` for brand-sponsored replicas, so a creator on one has no
 * control that could satisfy the block — gating them would be a dead end.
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

describe("Drive auto-post — the deal's default hashtags are required", () => {
  it("blocks the Connect button, and says why, when the deal has none", async () => {
    await openPanel(null, campaigns({ defaultHashtags: null }));

    expect(screen.getByTestId("drive-hashtags-required")).toBeInTheDocument();
    const connect = screen.getByTestId("drive-connect-button");
    expect(connect).toBeDisabled();
    expect(
      screen.getByTestId("drive-connect-blocked-hashtags"),
    ).toBeInTheDocument();
  });

  it("lets the connection through once the deal has hashtags", async () => {
    await openPanel(null, campaigns({ defaultHashtags: "#ugc #coffee" }));

    expect(screen.queryByTestId("drive-hashtags-required")).toBeNull();
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
    expect(screen.queryByTestId("drive-connect-blocked-hashtags")).toBeNull();
  });

  it("whitespace is not a value — a blank string still blocks", async () => {
    await openPanel(null, campaigns({ defaultHashtags: "   " }));
    expect(screen.getByTestId("drive-connect-button")).toBeDisabled();
  });

  it("refuses to re-save an existing folder while the deal has none", async () => {
    await openPanel(watchConfig(), campaigns({ defaultHashtags: null }));

    fireEvent.click(await screen.findByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(lastSaveBody).toBeNull();
  });

  it("saves normally once the deal has hashtags", async () => {
    await openPanel(watchConfig(), campaigns({ defaultHashtags: "#ugc" }));

    fireEvent.click(await screen.findByRole("button", { name: /Save Settings/ }));
    await waitFor(() => expect(lastSaveBody).not.toBeNull());
  });

  it("never blocks a BRAND-OWNED deal — the creator cannot set them there", async () => {
    await openPanel(
      null,
      campaigns({ defaultHashtags: null, brandOwned: true }),
    );

    expect(screen.queryByTestId("drive-hashtags-required")).toBeNull();
    expect(screen.getByTestId("drive-connect-button")).not.toBeDisabled();
  });
});

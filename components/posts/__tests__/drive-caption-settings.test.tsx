// @vitest-environment jsdom
/**
 * Drive auto-poster caption setting: two clear choices, custom field only
 * when that mode is selected, empty custom refused before save.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import {
  DRIVE_CAPTION_CUSTOM_EMPTY_ERROR,
  DRIVE_CAPTION_CUSTOM_LABEL,
  DRIVE_CAPTION_FILENAME_LABEL,
} from "@/lib/drive/auto-caption";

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

const CAMPAIGNS = [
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
    connectedAccounts: [
      {
        id: "acct-ig",
        platform: "INSTAGRAM",
        username: "mohammedstudies",
        tokenExpiresAt: null,
        provider: null,
      },
    ],
    brandId: null,
    brand: null,
  },
];

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let lastSaveBody: Record<string, unknown> | null = null;

function wireFetch(config: ReturnType<typeof watchConfig>) {
  lastSaveBody = null;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/user/plan") {
      // ⛳ `softwareFeaturesAvailable` IS THE FIELD THE PANEL READS. It moved
      // off `isPro || trial.isTrialing`, then off `proFeaturesAvailable`
      // (2026-08-15, when Drive import became a feature of every SOLD tier).
      // A stub that answers only `isPro` leaves the component's `isPro` false,
      // which renders the READ-ONLY trial view — every reconfiguration control
      // this file is about is withheld there, so the panel never appears.
      return jsonRes(200, {
        isPro: true,
        softwareFeaturesAvailable: true,
        trial: { isTrialing: false },
      });
    }
    if (url === "/api/campaigns") return jsonRes(200, CAMPAIGNS);
    if (url.endsWith("/drive-watch") && method === "GET") {
      return jsonRes(200, config);
    }
    if (url.endsWith("/drive-watch") && (method === "PATCH" || method === "POST")) {
      lastSaveBody = JSON.parse(String(init?.body ?? "{}"));
      return jsonRes(200, { ...config, ...lastSaveBody });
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
async function openPanel(config: ReturnType<typeof watchConfig>) {
  wireFetch(config);
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select"));
  fireEvent.click(await screen.findByRole("option", { name: /Mohammed Studies/ }));
  await screen.findByTestId("drive-caption-settings");
}

beforeEach(() => {
  vi.clearAllMocks();
  lastSaveBody = null;
});

afterEach(() => {
  cleanup();
});

describe("DriveAutoPostSettings caption control", () => {
  it("defaults to file name as caption and hides the custom field", async () => {
    await openPanel(watchConfig());
    const filename = screen.getByTestId("drive-caption-mode-filename") as HTMLInputElement;
    const custom = screen.getByTestId("drive-caption-mode-custom") as HTMLInputElement;
    expect(filename.checked).toBe(true);
    expect(custom.checked).toBe(false);
    expect(screen.queryByTestId("drive-custom-caption")).toBeNull();
    expect(screen.getByText(DRIVE_CAPTION_FILENAME_LABEL)).toBeInTheDocument();
    expect(screen.getByText(DRIVE_CAPTION_CUSTOM_LABEL)).toBeInTheDocument();
  });

  it("treats a saved row with no captionMode as filename", async () => {
    const legacy = watchConfig();
    delete (legacy as { captionMode?: string }).captionMode;
    delete (legacy as { customCaption?: string | null }).customCaption;
    await openPanel(legacy);
    expect(
      (screen.getByTestId("drive-caption-mode-filename") as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByTestId("drive-custom-caption")).toBeNull();
  });

  it("shows the custom caption field only after that mode is selected", async () => {
    await openPanel(watchConfig());
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));
    expect(screen.getByTestId("drive-custom-caption")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("drive-caption-mode-filename"));
    expect(screen.queryByTestId("drive-custom-caption")).toBeNull();
  });

  it("refuses to save custom mode with an empty caption", async () => {
    await openPanel(watchConfig());
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/i }));
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(DRIVE_CAPTION_CUSTOM_EMPTY_ERROR);
    });
    expect(lastSaveBody).toBeNull();
  });

  it("saves the custom caption for every video", async () => {
    await openPanel(watchConfig());
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));
    fireEvent.change(screen.getByTestId("drive-custom-caption"), {
      target: { value: "Link in bio" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Settings/i }));
    await waitFor(() => {
      expect(lastSaveBody).toMatchObject({
        captionMode: "custom",
        customCaption: "Link in bio",
      });
    });
    expect(toastSuccess).toHaveBeenCalled();
  });
});

/**
 * ⛳ THE RADIOS ARE CLICKABLE BEFORE DRIVE IS CONNECTED.
 *
 * Owner, 2026-09-02, with a screenshot of the greyed card: *"Also I'm not able
 * to switch options for some reason"*.
 *
 * The card was hoisted to the top of the section earlier the same day but left
 * `disabled` until a watch row existed, because `captionMode` rides the
 * drive-watch PATCH and `launchOAuthWithPopupFallback` can fall back to a
 * SAME-TAB redirect that throws component state away. The reason was real; the
 * cure read as a broken control. The choice is now parked in `sessionStorage`
 * (per tab, per campaign) and re-applied after the redirect over any field the
 * server has never stored, so the control can be live.
 */
describe("DriveAutoPostSettings caption control — before Drive is connected", () => {
  function wireUnconnected() {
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
      if (url === "/api/campaigns") return jsonRes(200, CAMPAIGNS);
      if (url.endsWith("/drive-watch") && method === "GET") {
        return jsonRes(404, { error: "no watch folder" });
      }
      return jsonRes(404, { error: `unrouted ${method} ${url}` });
    }) as unknown as typeof fetch;
  }

  async function openUnconnected() {
    wireUnconnected();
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

  it("neither radio is disabled", async () => {
    await openUnconnected();
    expect(screen.getByTestId("drive-caption-mode-filename")).not.toBeDisabled();
    expect(screen.getByTestId("drive-caption-mode-custom")).not.toBeDisabled();
  });

  it("clicking 'one caption for every video' actually switches the mode", async () => {
    await openUnconnected();
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));
    expect(
      (screen.getByTestId("drive-caption-mode-custom") as HTMLInputElement).checked,
    ).toBe(true);
    // The custom field opens with it, so the caption can be typed pre-connect.
    expect(screen.getByTestId("drive-custom-caption")).toBeInTheDocument();
  });

  it("says WHEN the choice is written instead of pretending it is locked", async () => {
    await openUnconnected();
    expect(screen.getByTestId("drive-caption-pending-note")).toBeInTheDocument();
    expect(screen.queryByTestId("drive-caption-locked-note")).toBeNull();
  });

  it("carries the choice through the Google consent redirect", async () => {
    await openUnconnected();
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));
    fireEvent.change(screen.getByTestId("drive-custom-caption"), {
      target: { value: "Link in bio" },
    });

    // The same-tab redirect: the component is torn down and re-mounted, and
    // the OAuth stub row that comes back has never stored a caption mode.
    cleanup();
    const stub = watchConfig({ captionMode: null, customCaption: null });
    await openPanel(stub);

    expect(
      (screen.getByTestId("drive-caption-mode-custom") as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (screen.getByTestId("drive-custom-caption") as HTMLTextAreaElement).value,
    ).toBe("Link in bio");
  });

  it("a parked choice never overwrites one the server has already stored", async () => {
    await openUnconnected();
    fireEvent.click(screen.getByTestId("drive-caption-mode-custom"));

    cleanup();
    await openPanel(watchConfig({ captionMode: "filename" }));

    expect(
      (screen.getByTestId("drive-caption-mode-filename") as HTMLInputElement).checked,
    ).toBe(true);
  });
});

"use client";

/**
 * Visual harness for the Drive auto-post panel's DEAL PICKER, its default
 * hashtag gate and its caption control — the REAL
 * `components/posts/DriveAutoPostSettings.tsx`, imported and not copied
 * (README fidelity level 3), so it cannot drift from what ships.
 *
 * ═══ WHAT NEEDS SEEING (owner, 2026-09-02) ════════════════════════════════
 * 1. *"the selector shouldnt be a default selector, use the same selector
 *    components as the posting flow ... it should have the icon of the ugc
 *    deal, name, color stripe, boosted status"*.
 * 2. *"It should just use the default hashtags in the campaign or if that's
 *    not set it should just force you to set them"*.
 * 3. *"I dont see the ui for caption setting on google drive, it should be set
 *    on caption is set to file name"*.
 *
 * The panel mounts inside `AccountsModal`, behind auth, behind a Google Drive
 * OAuth connection and behind a saved watch folder — three gates that make it
 * unreachable locally (`.env.local` points at PRODUCTION, so seeding is
 * forbidden). Only its four GETs stand between the shipped component and a
 * screenshot, so this stubs `window.fetch` and nothing else.
 *
 * ⚠️ THE STUB IS INSTALLED DURING RENDER, not in an effect: React runs a
 * parent's render body before any child's effect, and the panel fires its
 * probes on mount. Same reason as `DriveRailChoice`.
 *
 * THREE DEALS, not one, because the picker is the thing being judged: a
 * boosted deal with a logo, a normal deal with a different colour, and a deal
 * with no logo at all (the coloured-initial tile, which is a real state).
 *
 * Worlds, via `?world=`:
 *   missing   the picked deal has NO default hashtags and NO folder — the
 *             "Required" badge, the disabled Connect button with its reason,
 *             and the caption card in its not-yet-writable state.
 *   set       the picked deal HAS hashtags and a connected folder — nothing
 *             blocked, caption radios live.
 */
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

export type DriveDealPickerWorld = "missing" | "set";

export const DRIVE_DEAL_PICKER_WORLDS: readonly DriveDealPickerWorld[] = [
  "missing",
  "set",
];

const CAMPAIGN_ID = "camp-sleep";

/** A one-colour square, inline, so the logo path is exercised with no network. */
const LOGO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
      '<rect width="64" height="64" fill="#6366f1"/>' +
      '<circle cx="32" cy="32" r="16" fill="#e0e7ff"/></svg>',
  );

const ACCOUNTS = [
  {
    id: "acct-ig",
    platform: "INSTAGRAM",
    username: "sleepgummies",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acct-tt",
    platform: "TIKTOK",
    username: "sleepgummies",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
];

function campaigns(world: DriveDealPickerWorld) {
  return [
    {
      id: CAMPAIGN_ID,
      name: "Sleep Gummies",
      color: "#6366f1",
      logoUrl: LOGO,
      dailyVideos: 2,
      fulfilment: "BOOSTED",
      defaultHashtags: world === "set" ? "#sleep #gummies #ugc" : null,
      brandId: null,
      brand: null,
      connectedAccounts: ACCOUNTS,
    },
    {
      id: "camp-coldbrew",
      name: "Cold Brew Club",
      color: "#f59e0b",
      logoUrl: null,
      dailyVideos: 1,
      fulfilment: "NORMAL",
      defaultHashtags: "#coldbrew #coffee",
      brandId: null,
      brand: null,
      connectedAccounts: ACCOUNTS,
    },
    {
      id: "camp-trail",
      name: "Trail Runners Co",
      color: "#10b981",
      logoUrl: null,
      dailyVideos: 1,
      fulfilment: "NORMAL",
      defaultHashtags: null,
      brandId: null,
      brand: null,
      connectedAccounts: ACCOUNTS,
    },
  ];
}

/** `GET /api/campaigns/:id/drive-watch` — only the `set` world has one. */
const WATCH_FOLDER = {
  id: "wf-1",
  campaignId: CAMPAIGN_ID,
  folderId: "1AbCdEfGhIjKlMnOpQrStUv",
  folderName: "Sleep Gummies — Ready",
  rawFolderId: null,
  rawFolderName: null,
  readyFolderId: null,
  readyFolderName: null,
  lastCheckedAt: "2026-09-01T09:00:00.000Z",
  isActive: true,
  scheduleInterval: 180,
  scheduleStartTime: "09:00",
  customTimes: null,
  timezone: "Europe/London",
  autoApprove: true,
  premiumRail: null,
  postWindowStartHour: null,
  postWindowEndHour: null,
  postToAccountIds: ["acct-ig", "acct-tt"],
  driveConnected: true,
  tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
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
  createdAt: "2026-09-01T09:00:00.000Z",
  updatedAt: "2026-09-01T09:00:00.000Z",
};

function installStubFetch(world: DriveDealPickerWorld) {
  const json = (body: unknown, ok = true, status = 200) =>
    ({ ok, status, json: async () => body }) as unknown as Response;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.startsWith("/api/user/plan")) {
      return json({
        isPro: true,
        isUltra: false,
        trial: { isTrialing: false },
        proFeaturesAvailable: true,
        softwareFeaturesAvailable: true,
      });
    }
    if (url.startsWith("/api/posts/premium-rail")) {
      return json({ eligible: true, allowed: true });
    }
    if (url.startsWith("/api/drive/folders")) return json({ folders: [] });
    if (url.includes("/drive-watch")) {
      return world === "set"
        ? json(WATCH_FOLDER)
        : json({ error: "no watch folder" }, false, 404);
    }
    if (url.startsWith("/api/campaigns")) return json(campaigns(world));
    return json(null);
  }) as typeof fetch;
}

export function DriveDealPicker({ world }: { world: DriveDealPickerWorld }) {
  // During RENDER, before the panel's mount-time probes fire.
  if (typeof window !== "undefined") installStubFetch(world);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-heading-2 text-themed">
          Harness: Drive deal picker, hashtag gate, caption
        </h1>
        <p className="mt-1 max-w-3xl text-body-sm text-themed-muted">
          World: <code>{world}</code>.
        </p>
      </div>
      <DriveAutoPostSettings />
    </div>
  );
}

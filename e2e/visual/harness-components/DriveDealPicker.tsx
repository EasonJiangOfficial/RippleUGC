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
 * 2. *"Also for the Google Drive poster the hashtags are optional not
 *    required"* (2026-09-02, reversing the same day's earlier *"...force you
 *    to set them"*). Nothing is blocked when the deal has no hashtags.
 * 3. *"I dont see the ui for caption setting on google drive, it should be set
 *    on caption is set to file name"*, and then *"Also I'm not able to switch
 *    options for some reason"* — the caption radios are LIVE before Drive is
 *    connected, so the `missing` world is the one that proves it.
 * 4. *"And if it's a boosted campaign, there should be a setting to either post
 *    normally or with boosted"* — the rail card sits beside the caption card,
 *    visible without connecting. The picked deal is BOOSTED for this reason;
 *    the other two are NORMAL and must show no rail card at all.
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
 *   missing   the picked deal has NO default hashtags and NO folder: the
 *             neutral "Optional" hint, an ENABLED Connect button, and the
 *             caption + rail cards live and clickable before the consent.
 *   set       the picked deal HAS hashtags and a connected folder.
 */
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

export type DriveDealPickerWorld = "missing" | "set" | "multiple";

export const DRIVE_DEAL_PICKER_WORLDS: readonly DriveDealPickerWorld[] = [
  "missing",
  "set",
  "multiple",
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
  { id: "acct-yt", platform: "YOUTUBE", username: "sleepgummies", tokenExpiresAt: null, provider: "POST_FOR_ME" },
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
      connectedAccounts: world === "multiple" ? [...ACCOUNTS, ...ACCOUNTS.map(account => ({ ...account, id: account.id + "-second", username: "second_handle" }))] : ACCOUNTS,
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
      connectedAccounts: world === "multiple" ? [...ACCOUNTS, ...ACCOUNTS.map(account => ({ ...account, id: account.id + "-second", username: "second_handle" }))] : ACCOUNTS,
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
      connectedAccounts: world === "multiple" ? [...ACCOUNTS, ...ACCOUNTS.map(account => ({ ...account, id: account.id + "-second", username: "second_handle" }))] : ACCOUNTS,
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
  postToAccountIds: ["acct-ig", "acct-tt", "acct-yt"],
  driveConnected: true,
  tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
  tiktokAllowComment: true,
  tiktokAllowDuet: false,
  tiktokAllowStitch: false,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  youtubePrivacy: "public",
  youtubeCategoryId: null,
  youtubeMadeForKids: false,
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
    if (url.includes("tiktok-creator-info")) return json({ creatorNickname: "Channel", creatorUsername: "channel", creatorAvatarUrl: null, privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 600 });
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
    if (url.includes("/drive-watch") && url.includes("list=1")) return json(world === "multiple" ? [
      { id: WATCH_FOLDER.id, folderName: "First channel · Ready", isActive: true },
      { id: "wf-second", folderName: "Second channel · Ready", isActive: true },
    ] : world === "set" ? [{ id: WATCH_FOLDER.id, folderName: WATCH_FOLDER.folderName, isActive: true }] : []);
    if (url.includes("/drive-watch") && world === "multiple") return json(url.includes("wf-second") ? { ...WATCH_FOLDER, id: "wf-second", folderName: "Second channel · Ready", postToAccountIds: ACCOUNTS.map(account => account.id + "-second") } : { ...WATCH_FOLDER, folderName: "First channel · Ready" });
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

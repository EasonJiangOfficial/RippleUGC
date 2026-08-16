"use client";

/**
 * Visual harness for the Drive watch folder's RAIL CHOICE — the REAL
 * `components/posts/DriveAutoPostSettings.tsx`, imported, not copied, so this
 * cannot drift (README fidelity level 3).
 *
 * Owner, 2026-08-14: *"For Google Drive I should be able to choose whether post
 * should be posted normally or boosted depending on the campaign status,
 * boosted or normal"*.
 *
 * The panel drives itself off four GETs (`/api/user/plan`, `/api/campaigns`,
 * `/api/campaigns/:id/drive-watch`, `/api/posts/premium-rail`), so this wrapper
 * installs a deterministic stub `fetch` DURING RENDER — React runs a parent's
 * render body before any child's effect, which is exactly when the panel fires
 * its first probe.
 *
 * FIVE WORLDS, because the control's whole design is that it behaves
 * differently in each and a single screenshot proves nothing about the others:
 *
 *   boosted     — the folder rail toggle is GONE. A boosted campaign only
 *                 boost-posts (owner, 2026-08-15).
 *   normal      — offered but GREYED with a reason. The owner's hide-vs-disable
 *                 line: boosting a campaign is fixable from here.
 *   ineligible  — renders NOTHING. A LITE plan cannot reach the partner at all,
 *                 and a switch that appears to buy something it cannot deliver
 *                 is worse than no switch.
 *   railLocked  — renders NOTHING. The handoff Sheet is down on this
 *                 deployment. Same hide rule as ineligible, different reason.
 *                 Stays BOOSTED — hidden is the real Drive state.
 *   creditShort — NORMAL campaign, short credits. Drive hides the rail on a
 *                 boosted campaign, so this world cannot be boosted. The
 *                 control is offered and GREYED (campaign-not-boosted
 *                 outranks the shortfall copy).
 *
 * ⚠️ The capture drives the REAL campaign `<select>` (see `capture.ts`), rather
 * than being handed a pre-selected panel — the control only mounts once a
 * campaign is chosen, so pre-selecting it would screenshot a state the product
 * never reaches on its own.
 */
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import {
  HARNESS_PREMIUM_RAIL_GATES,
  type PremiumRailGateWorld,
} from "@/e2e/visual/fixtures/boosted-differentiation";

export type DriveRailWorld =
  | "boosted"
  | "normal"
  | "ineligible"
  | "railLocked"
  | "creditShort";

export const DRIVE_RAIL_WORLDS: readonly DriveRailWorld[] = [
  "boosted",
  "normal",
  "ineligible",
  "railLocked",
  "creditShort",
];

const CAMPAIGN_ID = "camp-drive";

/** `GET /api/campaigns/:id/drive-watch` — a saved, active, never-chosen folder. */
const WATCH_FOLDER = {
  id: "wf-1",
  campaignId: CAMPAIGN_ID,
  folderId: "1AbCdEfGhIjKlMnOpQrStUv",
  folderName: "Sleep Gummies — Ready",
  rawFolderId: null,
  rawFolderName: null,
  readyFolderId: null,
  readyFolderName: null,
  lastCheckedAt: "2026-08-15T09:00:00.000Z",
  isActive: true,
  scheduleInterval: 180,
  scheduleStartTime: "09:00",
  customTimes: null,
  timezone: "Europe/London",
  autoApprove: true,
  /** NULL — the creator has never chosen, so the campaign decides. */
  premiumRail: null,
  postToAccountIds: ["acc-ig", "acc-tt"],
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
};

function campaigns(world: DriveRailWorld) {
  return [
    {
      id: CAMPAIGN_ID,
      name: "Sleep Gummies",
      color: "#3b82f6",
      dailyVideos: 2,
      defaultHashtags: null,
      fulfilment:
        world === "normal" || world === "creditShort" ? "NORMAL" : "BOOSTED",
      brandId: null,
      brand: null,
      driveWatchFolder: { isActive: true },
      connectedAccounts: [
        {
          id: "acc-ig",
          platform: "INSTAGRAM",
          username: "sleepgummies",
          tokenExpiresAt: null,
          provider: "POST_FOR_ME",
        },
        {
          id: "acc-tt",
          platform: "TIKTOK",
          username: "sleepgummies",
          tokenExpiresAt: null,
          provider: "POST_FOR_ME",
        },
      ],
    },
  ];
}

function gateWorld(world: DriveRailWorld): PremiumRailGateWorld {
  if (world === "ineligible") return "ineligible";
  if (world === "railLocked") return "railLocked";
  if (world === "creditShort") return "creditShort";
  return "eligible";
}

/** `GET /api/posts/premium-rail` — the affordability/eligibility gate. */
function gate(world: DriveRailWorld) {
  return HARNESS_PREMIUM_RAIL_GATES[gateWorld(world)];
}

function installStubFetch(world: DriveRailWorld) {
  const json = (body: unknown) =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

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
        // Drive gates the Post-to / rail block on this field, not isPro.
        softwareFeaturesAvailable: true,
      });
    }
    if (url.startsWith("/api/campaigns/")) return json(WATCH_FOLDER);
    if (url.startsWith("/api/campaigns")) return json(campaigns(world));
    if (url.startsWith("/api/posts/premium-rail")) return json(gate(world));
    if (url.startsWith("/api/drive/folders")) return json({ folders: [] });
    return json(null);
  }) as typeof fetch;
}

export function DriveRailChoice({ world }: { world: DriveRailWorld }) {
  // During RENDER, before the panel's mount-time probes fire.
  if (typeof window !== "undefined") installStubFetch(world);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-heading-2 text-themed">
          Harness: Drive auto-post rail choice
        </h1>
        <p className="mt-1 max-w-3xl text-body-sm text-themed-muted">
          World: <code>{world}</code>. Pick the campaign in the select, then
          scroll to <strong>Post to</strong> — the rail control sits directly
          beneath it. On a boosted campaign the control is gone. On a normal
          or credit-short campaign it is greyed with the reason. On an
          ineligible plan or a locked rail it is absent.
        </p>
      </div>
      <DriveAutoPostSettings />
    </div>
  );
}

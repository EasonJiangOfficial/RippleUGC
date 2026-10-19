"use client";

/**
 * DriveAutoPostSettings — the Google Drive "posting source" configuration.
 *
 * This is the Drive watch-folder UI that used to live inline in
 * `app/posts/create/page.tsx`, behind a permanent blue "Connect posting
 * source" button in the Auto Poster header. The redesign
 * (docs/plans/auto-poster-redesign-prd.md §8.4, and §9's "Where §8 overrides
 * §4") is explicit that it should **not be a permanent button at all** — it is
 * step ① of the first-run checklist, and thereafter it lives with the other
 * connections. So it moved here verbatim and is now rendered inside the
 * accounts modal (`components/posts/AccountsModal.tsx`).
 *
 * It is deliberately SELF-CONTAINED — it fetches its own `/api/campaigns` and
 * `/api/user/plan` — because it mounts on demand inside a modal. That removes
 * ~500 lines and a dozen pieces of state from the Auto Poster page, which is
 * the actual point of the exercise; the page no longer carries an ops feature
 * on the surface a brand-new creator lands on (§8.2, "ops features on the
 * beginner surface").
 *
 * BEHAVIOUR IS UNCHANGED. Every guard the inline version had is still here:
 * the WYSIWYG posting-target filter (a hard-deleted ConnectedAccount used to
 * lock the user out of their own folder settings), the TikTok/YouTube
 * compliance blocks, the legacy-timezone auto-heal, and the READY-subfolder
 * fail-closed when a RAW inbox is configured.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { motion, AnimatePresence } from "framer-motion";
import {
  CheckCircle2,
  Clock,
  X,
  Instagram,
  Youtube,
  Facebook,
  ChevronDown,
  FolderOpen,
  Hash,
  Info,
  HardDrive,
  Pause,
  Play,
  Save,
  Type,
  Unlink,
  Zap,
} from "lucide-react";

/** 0-23, for the daily posting-window pickers. Built once, not per render. */
const HOUR_OPTIONS: readonly number[] = Array.from({ length: 24 }, (_, h) => h);

/** 24-hour, matching every other time control in this panel. */
function formatHourOption(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}
import { DriveUploaderInstructions } from "@/components/posts/DriveUploaderInstructions";
import { SetDefaultHashtagsPrompt } from "@/components/posts/SetDefaultHashtagsPrompt";
import {
  DealEdge,
  DealOptionRow,
  dealEdgeStyle,
} from "@/components/posts/composer/DealOptionRow";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import {
  DRIVE_CAPTION_CUSTOM_HELP,
  DRIVE_CAPTION_CUSTOM_LABEL,
  DRIVE_CAPTION_FILENAME_EXAMPLE,
  DRIVE_CAPTION_FILENAME_HELP,
  DRIVE_CAPTION_FILENAME_LABEL,
  DRIVE_CAPTION_MAX_LENGTH,
  DRIVE_CAPTION_MODE_CUSTOM,
  DRIVE_CAPTION_MODE_FILENAME,
  driveCustomCaptionSaveError,
  normalizeDriveCaptionMode,
  type DriveCaptionMode,
} from "@/lib/drive/auto-caption";
import { DriveReadyFolderField } from "@/components/posts/DriveReadyFolderField";
import {
  PostRailChoice,
  emptyRailNotice,
  railSwitchNotice,
} from "@/components/posts/PostRailChoice";
import { accountMatchesRail } from "@/lib/connected-account/rails";
import { selectablePlatform } from "@/lib/connected-account/selectable-platform";
import { isFreeBoostedPlatform } from "@/lib/swello/free-platforms";
import { SNAPCHAT_WARNING } from "@/components/posts/snapchat-warning";
import { scheduleLeadTime } from "@/lib/scheduling/lead-time";
import { postNeedsApproval } from "@/lib/approval/gate";
import type { PostRail } from "@/lib/credits/premium-post-cost";
import {
  DRIVE_WINDOW_DEFAULT_END_HOUR,
  DRIVE_WINDOW_DEFAULT_START_HOUR,
  buildEvenSpreadCustomTimes,
  driveWindowError,
} from "@/lib/drive/post-window";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
  type TikTokSettings,
  type TikTokPrivacyLevel,
} from "@/components/posts/TikTokPostSettings";
import {
  YouTubePostSettings,
  DEFAULT_YOUTUBE_SETTINGS,
  type YouTubeSettings,
  type YouTubePrivacy,
} from "@/components/posts/YouTubePostSettings";
import {
  InstagramPostSettings,
  DEFAULT_INSTAGRAM_SETTINGS,
  type InstagramSettings,
  type IgTrialReelType,
} from "@/components/posts/InstagramPostSettings";
import { launchOAuthWithPopupFallback } from "@/lib/oauth-popup";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { SnapchatIcon, TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  readApiFailure,
  networkApiFailure,
  apiFailureToast,
  describeApiFailure,
  type ApiFailure,
} from "@/lib/api/failure-reason";
import { formatHandle } from "@/lib/platform-display";
import { TimeField } from "@/components/ui/TimeField";
import { SwelloTikTokSettings } from "@/components/posts/SwelloTikTokSettings";
import { tikTokSoundUrlSchema } from "@/lib/swello/tiktok-sound-settings";
import { SwelloInstagramSettings } from "@/components/posts/SwelloInstagramSettings";

// ─── Types ───────────────────────────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
  /** Posting provider for this account. "YOUTUBE_DIRECT" is the only one
   *  that honors the YouTube category field; PFM accounts ignore it. */
  provider?: string | null;
  swelloTikTokDefaultsAvailable?: boolean;
  swelloInstagramAvailable?: boolean;
  swelloFacebookCrosspostAvailable?: boolean;
  swelloTrialReelAvailable?: boolean;
  /** The deal's Facebook cross-post setting, filled on partner Instagram rows by GET /api/campaigns. */
  boostedFacebookCrosspost?: boolean | null;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /** ⛳ Boosted-vs-normal fulfilment. `/api/campaigns` already returns it (the
   *  route uses `include:`, which selects every campaign scalar); this type
   *  simply never declared it. Same shape as PlannerSlideout's copy. */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /** Signed display URL for the deal's own logo, from `/api/campaigns`
   *  (`resolveDisplayImage(c.logo)`). Drawn by `DealOptionRow`; absent is a
   *  real state there (coloured initial tile), never a broken image. */
  logoUrl?: string | null;
  dailyVideos?: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  brandId?: string | null;
  /** The brand's approval gate (campaign scalars from `/api/campaigns`). */
  requireApproval?: boolean | null;
  approvalMode?: string | null;
  brand?: {
    id: string;
    brandName: string | null;
    name?: string | null;
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
}


interface DriveWatchConfig {
  swelloUseAccountDefaults?: boolean | null;
  tiktokSoundUrl?: string | null;
  igFacebookCrosspost?: boolean | null;
  swelloTrialReel?: boolean | null;
  id: string;
  campaignId: string;
  folderId: string;
  folderName: string;
  // Two-folder flow: RAW = creator uploads, READY = edited output; the
  // watcher imports ONLY from READY when RAW is set (?? folderId fallback).
  rawFolderId: string | null;
  rawFolderName: string | null;
  readyFolderId: string | null;
  readyFolderName: string | null;
  lastCheckedAt: string | null;
  isActive: boolean;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  customTimes: string | null;
  timezone: string | null;
  autoApprove: boolean;
  /**
   * ⛳ THE FOLDER'S RAIL. Three states, and the third is the point:
   * null = never chose (follow the campaign), false = normal, true = boosted.
   * Live again since 2026-08-31 — the column and the worker's
   * `stampPremiumRail(campaignBoosted, folder.premiumRail)` had existed since
   * 2026-08-18, but the route's zod schemas dropped the field on every save,
   * so it could never be anything but null.
   */
  premiumRail: boolean | null;
  /** Daily posting window, wall clock in `timezone`. Null = 09:00-21:00. */
  postWindowStartHour: number | null;
  postWindowEndHour: number | null;
  postToAccountIds: string[];
  driveConnected: boolean;
  // Folder-level TikTok defaults — applied to every TikTok post this folder
  // auto-schedules (the worker reads these off the watch folder at schedule
  // time). One config shared across all TikTok accounts the folder posts to.
  tiktokPrivacyLevel: TikTokPrivacyLevel | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  // Folder-level YouTube defaults — applied to every YouTube post this folder
  // auto-schedules. Title is NOT stored here (the worker derives it per video
  // from the filename). madeForKids null = not configured → worker skips.
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null;
  // Folder-level Instagram Trial Reel default — stamped onto every INSTAGRAM
  // target this folder auto-schedules. null = normal reels (never blocks
  // publishing, unlike the TikTok/YouTube required fields above).
  igTrialReelType: IgTrialReelType | null;
  captionMode?: string | null;
  customCaption?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DriveFolder {
  id: string;
  name: string;
}

// Same charset the server pins for Drive folder ids (drive-watch route's
// DRIVE_FOLDER_ID zod) — checked client-side so a typo fails with a clear
// toast instead of a generic 400.
const DRIVE_FOLDER_ID_RE = /^[a-zA-Z0-9_-]+$/;

/**
 * Accepts either a full Drive folder link or a bare folder id; returns the id,
 * or null when the input is blank. An invalid charset passes through so the
 * caller can reject it with a message.
 */
function parseDriveFolderInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : trimmed;
}

/**
 * Map a saved Drive watch folder's TikTok columns onto the UI's TikTokSettings
 * shape. The DB has no `disclosureEnabled` column (it's a UI-only master
 * toggle), so we derive it: disclosure is "on" iff either brand flag is set.
 * A folder whose privacy was never configured (null column) defaults to
 * Public — the common, zero-click intent (mirrors DEFAULT_TIKTOK_SETTINGS);
 * TikTokPostSettings' load-time clamp still re-checks it against the
 * account's real creator_info options before anything is saved.
 */
function tiktokSettingsFromWatch(data: DriveWatchConfig): TikTokSettings {
  return {
    privacyLevel: data.tiktokPrivacyLevel ?? "PUBLIC_TO_EVERYONE",
    privacyLevelOptions: [],
    allowComment: data.tiktokAllowComment,
    allowDuet: data.tiktokAllowDuet,
    allowStitch: data.tiktokAllowStitch,
    disclosureEnabled: data.tiktokIsBrandOrganic || data.tiktokIsBrandedContent,
    isBrandOrganic: data.tiktokIsBrandOrganic,
    isBrandedContent: data.tiktokIsBrandedContent,
  };
}

/**
 * Map a saved Drive watch folder's YouTube columns onto the UI's
 * YouTubeSettings shape. `title` is unused at the folder level (per-video,
 * derived from the filename by the worker) but the shared component's type
 * requires it — seed an empty string and hide the field via showTitle={false}.
 */
function youtubeSettingsFromWatch(data: DriveWatchConfig): YouTubeSettings {
  return {
    title: "",
    privacy: (data.youtubePrivacy as YouTubePrivacy) ?? "public",
    categoryId: data.youtubeCategoryId ?? DEFAULT_YOUTUBE_SETTINGS.categoryId,
    madeForKids: data.youtubeMadeForKids,
  };
}

/**
 * Map a saved Drive watch folder's Instagram column onto the UI's
 * InstagramSettings shape. The DB stores a single nullable type — the UI's
 * `trialReel` toggle is derived (on iff a type is set), and a null column
 * keeps "manual" as the inert strategy default so flipping the toggle on
 * starts from the safe choice.
 */
function instagramSettingsFromWatch(data: DriveWatchConfig): InstagramSettings {
  return {
    trialReel: !!data.igTrialReelType,
    trialReelType: data.igTrialReelType ?? "manual",
  };
}


// ─── Failure reporting ───────────────────────────────────────────────────────

/**
 * The ONE way this component reports a failed Drive request.
 *
 * PRODUCTION BUG (2026-08): the pause/resume toggle did
 * `catch { toast.error("Failed to update status."); }`. That single line threw
 * away the HTTP status, the response body and the error object, so a plan-gate
 * 403, a 400 refusing to activate a folder-less row, a 404 on a campaign that
 * is no longer yours and a dropped connection were the SAME six words — to the
 * user, to the owner, and to us. There was nothing to diagnose from.
 *
 * Every failure now produces BOTH:
 *   - a toast carrying the server's own reason plus the HTTP status, so a
 *     support screenshot is self-diagnosing, and
 *   - a structured `console.error` carrying the raw body, so the browser
 *     console names the refusal path even when the message is generic.
 */
function reportDriveFailure(
  notifyError: (message: string) => void,
  scope: string,
  action: string,
  failure: ApiFailure,
): void {
  console.error(describeApiFailure(scope, failure));
  notifyError(apiFailureToast(action, failure));
}

/**
 * Mirror of the PATCH handler's BOUNDARY guard
 * (app/api/campaigns/[id]/drive-watch/route.ts): activation is rejected 400
 * when the SAVED row has no usable import target at all — no RAW, no READY,
 * and a blank/whitespace-only legacy `folderId`.
 *
 * This reads the SAVED config, never the local picker state, because that is
 * what the server merges against. Picking a folder in the dropdown and NOT
 * pressing "Save Settings" leaves the row folder-less while the panel happily
 * shows the folder's name — which is exactly how a user ends up pressing a
 * Resume button that cannot succeed.
 */
export function driveWatchHasNoUsableFolder(
  watch: {
    folderId: string;
    rawFolderId: string | null;
    readyFolderId: string | null;
  } | null,
): boolean {
  if (!watch) return false;
  return (
    watch.rawFolderId === null &&
    watch.readyFolderId === null &&
    watch.folderId.trim().length === 0
  );
}

// ─── Searchable folder picker ────────────────────────────────────────────────

function FolderSearchPicker({
  folders,
  selectedId,
  onSelect,
}: {
  folders: DriveFolder[];
  selectedId: string;
  onSelect: (id: string, name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const filtered = query
    ? folders.filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
    : folders;

  const selectedName = folders.find((f) => f.id === selectedId)?.name ?? "";

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={ref} className="relative">
      <input
        type="text"
        value={open ? query : selectedName}
        placeholder="Search folders..."
        onFocus={() => { setOpen(true); setQuery(""); }}
        onChange={(e) => setQuery(e.target.value)}
        className="w-full bg-[var(--surface-secondary)] border border-themed rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] transition-all"
      />
      <ChevronDown className={`absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim pointer-events-none transition-transform ${open ? "rotate-180" : ""}`} />
      {open && (
        <div className="absolute z-20 mt-1 w-full max-h-48 overflow-y-auto rounded-md border border-themed bg-[var(--glass-bg)] overlay-shadow">
          {filtered.length === 0 ? (
            <div className="px-4 py-3 text-xs text-themed-dim">No folders found</div>
          ) : (
            filtered.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  onSelect(f.id, f.name);
                  setQuery("");
                  setOpen(false);
                }}
                className={`w-full text-left px-4 py-2.5 text-sm hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] transition-colors ${
                  f.id === selectedId ? "text-[var(--link)] font-medium" : "text-themed"
                }`}
              >
                {f.name}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}


// ─── Component ───────────────────────────────────────────────────────────────


export interface DriveAutoPostSettingsProps {
  /**
   * Fired when an Instagram/TikTok connect completes in this component's OAuth
   * listener, so a host that also renders account state can refresh. Optional:
   * the accounts modal's own `AccountsContent` polls independently.
   */
  readonly onAccountsChanged?: () => void;
}

/**
 * ⛳ CHOICES MADE BEFORE THE GOOGLE CONSENT MUST SURVIVE IT — owner,
 * 2026-09-02: *"Also I'm not able to switch options for some reason"*, about
 * the caption radios, which were rendered `disabled` until a watch row existed.
 *
 * The original reason for disabling them was real: `captionMode` /
 * `customCaption` / `premiumRail` ride the drive-watch PATCH, and
 * `launchOAuthWithPopupFallback` falls back to a SAME-TAB redirect when the
 * popup is blocked (and always on mobile), which unmounts this component and
 * throws component state away. But a first-in-the-section control that cannot
 * be clicked reads as broken, which is worse than the thing it prevented.
 *
 * So the controls are live and the choice is parked in `sessionStorage` —
 * per-tab, per-campaign, cleared on the first successful save. On the way back
 * from Google the fetch below re-applies it, but ONLY over a field the server
 * has never stored (`null`), so a parked value can never overwrite a real saved
 * one. sessionStorage rather than the OAuth `state` parameter because the
 * callback route round-trips `state` for transport + CSRF and does not carry
 * arbitrary settings; this needs no server change at all.
 */
interface DrivePendingChoice {
  captionMode?: string;
  customCaption?: string;
  premiumRail?: boolean | null;
}

const drivePendingKey = (campaignId: string) => `ripple:drive-pending:${campaignId}`;

function readDrivePendingChoice(campaignId: string): DrivePendingChoice | null {
  try {
    const raw = sessionStorage.getItem(drivePendingKey(campaignId));
    return raw ? (JSON.parse(raw) as DrivePendingChoice) : null;
  } catch {
    // Private mode / storage disabled: the control still works in-tab, the
    // choice just does not survive a same-tab redirect. Never throw over it.
    return null;
  }
}

function writeDrivePendingChoice(campaignId: string, patch: DrivePendingChoice) {
  try {
    sessionStorage.setItem(
      drivePendingKey(campaignId),
      JSON.stringify({ ...(readDrivePendingChoice(campaignId) ?? {}), ...patch }),
    );
  } catch {
    /* see readDrivePendingChoice */
  }
}

function clearDrivePendingChoice(campaignId: string) {
  try {
    sessionStorage.removeItem(drivePendingKey(campaignId));
  } catch {
    /* see readDrivePendingChoice */
  }
}

export function DriveAutoPostSettings({
  onAccountsChanged,
}: DriveAutoPostSettingsProps = {}) {
  const toast = useToast();

  const [isPro, setIsPro] = useState(false);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        // ⚠️ A SERVER-COMPUTED field, never `isPro || trial.isTrialing`. That
        // OR treated any active trial as Pro and left this whole panel active
        // for a feature the server would then 403.
        //
        // ⚠️ 2026-08-15 — `softwareFeaturesAvailable`, NOT
        // `proFeaturesAvailable`. Drive batch import became a feature of every
        // SOLD tier including LITE; the routes AND the worker's per-tick owner
        // re-check (lib/drive/plan-gate.ts) moved in the same commit. The
        // trial-funded exclusion is unchanged — it is not one of the trial's
        // three capabilities, and `isSoftwareFeatureEligible` still refuses it.
        setIsPro(Boolean(data?.softwareFeaturesAvailable));
      })
      .catch(() => {});
  }, []);

  // ─── OAuth popup tracking ──────────────────────────────────────────────────
  const oauthPendingRef = useRef(false);

  // ─── Fetch campaigns ──────────────────────────────────────────────────────
  const fetchCampaigns = useCallback(() => {
    fetch("/api/campaigns")
      .then((res) => {
        if (!res.ok) throw new Error(`Campaigns API error: ${res.status}`);
        return res.json();
      })
      .then((data: Campaign[]) => {
        // Communities (owning brand orgType === COMMUNITY) are metrics-only —
        // you can't post videos "for" a community, so they must never appear
        // in the Drive uploader's campaign picker.
        setCampaigns(data.filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);


  // ─── Google Drive Auto-Post state ──────────────────────────────────────────
  const [driveCampaignId, setDriveCampaignId] = useState("");
  const [driveWatch, setDriveWatch] = useState<DriveWatchConfig | null>(null);
  const [driveWatchLoading, setDriveWatchLoading] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveFolder[]>([]);
  const [driveFoldersLoading, setDriveFoldersLoading] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);

  const [selectedFolderId, setSelectedFolderId] = useState("");
  const [selectedFolderName, setSelectedFolderName] = useState("");
  const [folderLinkInput, setFolderLinkInput] = useState("");
  // Two-folder flow (optional inputs — link or bare id, blank = unset)
  const [readyFolderInput, setReadyFolderInput] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"interval" | "custom">("interval");
  const [scheduleInterval, setScheduleInterval] = useState(3);
  const [scheduleStartTime, setScheduleStartTime] = useState("09:00");
  const [customTimes, setCustomTimes] = useState<string[]>(["09:00", "12:00", "18:00"]);
  /** null = never chose (follow the campaign). See DriveWatchConfig.premiumRail. */
  const [drivePremiumRail, setDrivePremiumRail] = useState<boolean | null>(null);
  const [windowStartHour, setWindowStartHour] = useState<number>(
    DRIVE_WINDOW_DEFAULT_START_HOUR,
  );
  const [windowEndHour, setWindowEndHour] = useState<number>(
    DRIVE_WINDOW_DEFAULT_END_HOUR,
  );
  const [driveSelectedAccounts, setDriveSelectedAccounts] = useState<Set<string>>(new Set());
  const [autoApprove, setAutoApprove] = useState(true);
  // Folder-level TikTok defaults — one config applied to every auto-scheduled
  // TikTok post from this folder. `disclosureEnabled` is a UI-only mirror of
  // "is either brand flag set" (the DB stores only the two brand booleans).
  const [driveTiktok, setDriveTiktok] = useState<TikTokSettings>(DEFAULT_TIKTOK_SETTINGS);
  const [driveSwelloConsent, setDriveSwelloConsent] = useState(false);
  const [driveTikTokSound, setDriveTikTokSound] = useState("");
  const [driveSwelloReconfirmationRequired, setDriveSwelloReconfirmationRequired] = useState(false);
  const [driveSwelloInstagram, setDriveSwelloInstagramChoice] = useState<boolean | null>(null);
  // Folder-wide Boosted trial reel. Cleared with the Instagram choice (every
  // reset of it passes null), and set from the saved folder separately.
  const [driveSwelloTrialReel, setDriveSwelloTrialReel] = useState(false);
  const setDriveSwelloInstagram = (value: boolean | null) => { setDriveSwelloInstagramChoice(value); if (value === null) setDriveSwelloTrialReel(false); };
  const [driveInstagramReconfirmationRequired, setDriveInstagramReconfirmationRequired] = useState(false);
  // Folder-level YouTube defaults — one config applied to every auto-scheduled
  // YouTube post from this folder (title is per-video, derived from filename).
  const [driveYoutube, setDriveYoutube] = useState<YouTubeSettings>(DEFAULT_YOUTUBE_SETTINGS);
  // Folder-level Instagram Trial Reel default — one config applied to every
  // auto-scheduled Instagram post from this folder. Always valid (toggle off
  // = normal reels), so it never blocks the save button.
  const [driveInstagram, setDriveInstagram] = useState<InstagramSettings>(
    DEFAULT_INSTAGRAM_SETTINGS,
  );
  const [captionMode, setCaptionMode] = useState<DriveCaptionMode>(
    DRIVE_CAPTION_MODE_FILENAME,
  );
  const [customCaption, setCustomCaption] = useState("");
  const [driveSaving, setDriveSaving] = useState(false);
  // In-flight guard for the pause/resume toggle. Without one, a double-click
  // fires two PATCHes that flip isActive in opposite directions and the row
  // lands wherever the race does — and the loser's failure toast then blames
  // the user's own second click.
  const [driveToggling, setDriveToggling] = useState(false);
  // In-flight guard for the legacy "Clear READY subfolder" escape hatch.
  const [clearingReady, setClearingReady] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  // Resolved client-side (in an effect) to avoid an SSR/client hydration
  // mismatch — this is the timezone the custom/start times will be saved in.
  const [browserTz, setBrowserTz] = useState("");
  useEffect(() => {
    setBrowserTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);


  // ─── Drive campaign derived data ──────────────────────────────────────────
  const driveCampaign = campaigns.find((c) => c.id === driveCampaignId);
  /** A brand gate holds every import for approval (lib/approval/gate.ts, the
   *  same predicate the worker uses), so a Boosted import needs the held floor. */
  const driveImportsHeld = postNeedsApproval(driveCampaign);
  /**
   * Does the BRAND own this campaign's defaultHashtags? Mirrors the server's
   * `isBrandSponsoredReplica` gate (app/api/campaigns/[id]/route.ts), which
   * deletes `defaultHashtags` from the PATCH for exactly these rows — so an
   * editor rendered here would report success and change nothing.
   *
   * FAIL CLOSED, same as the server: brand-linked with an orgType we could not
   * read is treated as brand-owned (read-only) rather than editable. A
   * COMMUNITY-org replica is creator-owned and stays editable.
   */
  const driveCampaignHashtagsAreBrandOwned = Boolean(
    driveCampaign?.brandId && driveCampaign?.brand?.orgType !== "COMMUNITY",
  );
  /**
   * ⛳ HASHTAGS ARE OPTIONAL FOR THE DRIVE POSTER — owner, 2026-09-02: *"Also
   * for the Google Drive poster the hashtags are optional not required"*. This
   * reverses the gate added the same day in 07d51c5f8, which refused to CONNECT
   * or RE-SAVE a folder whose deal had no `defaultHashtags`. A folder whose deal
   * has none connects, saves, and posts normally; those posts simply carry no
   * hashtags (`resolveFillHashtags` and `resolvePublishHashtags` both return
   * null, `buildFinalCaption` then emits the description alone, and the sheet
   * handoff writes an empty cell). Nothing downstream requires a value.
   *
   * The editor above (`SetDefaultHashtagsPrompt`) stays — the owner still wants
   * to be able to SET the campaign default from this panel. Only the compulsion
   * is gone, so this flag now drives one neutral line of copy and nothing else.
   */
  const driveCampaignHasNoHashtags = Boolean(
    driveCampaign &&
      !driveCampaignHashtagsAreBrandOwned &&
      !(driveCampaign.defaultHashtags ?? "").trim(),
  );
  // YouTube is excluded from Drive Watch: every YouTube upload requires
  // YouTube needs per-post settings (privacy + an explicit COPPA
  // made-for-kids choice; category for direct accounts). These are now
  // collected as folder-level defaults below (the "YouTube settings" section),
  // so YouTube accounts ARE selectable — the worker applies the folder
  // defaults to each auto-imported video (title derived from the filename).
  /**
   * ⛳ WHICH RAIL THIS FOLDER POSTS ON — the same derivation the server stamps
   * with (`stampPremiumRail`): the campaign GATES, the folder CHOOSES, and null
   * follows the campaign. A NORMAL deal is never boosted whatever is stored.
   */
  const driveCampaignBoosted = driveCampaign?.fulfilment === "BOOSTED";
  const driveRail: PostRail =
    driveCampaignBoosted && (drivePremiumRail ?? true) ? "BOOSTED" : "NORMAL";
  const driveAccountsOnCampaign = (
    driveCampaign?.connectedAccounts ?? []
  ).filter((a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date());
  /**
   * ⛳ THE ACCOUNT LIST FOLLOWS THE TOGGLE (owner, 2026-08-31, verbatim: *"make
   * sure that the count selection for Boosted versus normal is correct on there
   * too"*).
   *
   * `/api/campaigns` returns the partner's boosted handles and the creator's own
   * API accounts in ONE undifferentiated list, and this panel used to select all
   * of them. On a boosted folder that meant the creator's own accounts were
   * carried as boosted targets — billed at `PREMIUM_POST_CREDITS` per platform
   * for destinations the partner cannot post to. The server refuses that now
   * (`resolveRailCheckedAccountIds`); this filter is the convenience half, so
   * the creator never picks something the save is going to reject.
   *
   * ⛔ `accountMatchesRail` is the DISPLAY predicate and this is a DISPLAY use.
   * The safety answer is the token, asked in SQL, on the server.
   */
  const driveCampaignAccounts = driveAccountsOnCampaign.filter((a) =>
    selectablePlatform(a.platform, driveRail) && accountMatchesRail(a, driveRail),
  );
  // ── WYSIWYG posting targets (production bug, owner report 2026-07-29) ──────
  // The saved postToAccountIds array is loaded VERBATIM into
  // driveSelectedAccounts, but only accounts present in driveCampaignAccounts
  // render a row. A hard-deleted ConnectedAccount therefore left a "ghost" id
  // selected with NO checkbox to clear it: every "Save Settings" resubmitted it,
  // the route 422'd with "One or more accounts not found", and the user was
  // permanently locked out of their own folder settings with no way to recover
  // through the UI. The same applies to any account the list above hides
  // (expired token) or that /api/campaigns filters out (soft-disconnected).
  //
  // So SAVE EXACTLY WHAT THE USER CAN SEE AND UN-TICK. Guarded on a non-empty
  // account list so an in-flight /api/campaigns fetch can't momentarily blank
  // an otherwise valid selection.
  const selectableDriveAccountIds = new Set(driveCampaignAccounts.map((a) => a.id));
  const legacyFacebookSelections = driveAccountsOnCampaign.filter(account =>
    !selectablePlatform(account.platform, driveRail) && driveSelectedAccounts.has(account.id));
  const driveAccountIdsToSave =
    selectableDriveAccountIds.size > 0
      ? Array.from(driveSelectedAccounts).filter((id) =>
          selectableDriveAccountIds.has(id),
        )
      : Array.from(driveSelectedAccounts);

  const selectedTikTokAccounts = driveAccountsOnCampaign.filter(account => account.platform === "TIKTOK" && driveSelectedAccounts.has(account.id));
  const driveSwelloIntent = driveSwelloConsent || driveSwelloReconfirmationRequired || driveWatch?.swelloUseAccountDefaults === true || selectedTikTokAccounts.some(account => account.swelloTikTokDefaultsAvailable === true);
  // Boosted posting sends TikTok only with the account's own posting settings,
  // so on the Boosted rail that choice is the ONLY TikTok choice: native
  // settings saved there import posts that can never be sent (the route refuses
  // them too). Not an intent: switching to normal posting drops it. Counts only
  // the TikTok accounts this rail saves (`hasTikTok` in the save, below).
  const driveBoostedTikTokRequired = driveRail === "BOOSTED" && driveCampaignAccounts.some(account => account.platform === "TIKTOK" && driveSelectedAccounts.has(account.id));
  const driveSwelloMode = driveSwelloIntent || driveBoostedTikTokRequired;
  const driveSwelloAvailable = driveRail === "BOOSTED" && selectedTikTokAccounts.length > 0 && Array.from(driveSelectedAccounts).every(id => driveAccountsOnCampaign.some(account => account.id === id)) && selectedTikTokAccounts.every(account => account.swelloTikTokDefaultsAvailable === true && selectableDriveAccountIds.has(account.id));
  const driveSwelloUnavailableCopy = "Boosted posting defaults require eligible accounts for every selected TikTok account. Native and Boosted TikTok accounts cannot share these folder settings.";
  // The save refuses these two states, so the button shows it before the click
  // (it used to look enabled and only refuse on press). One guard, two readers:
  // handleSaveDriveSettings toasts `toast`, the Save button shows `reason`.
  const driveSwelloSaveBlock = !driveSwelloMode ? null
    : !driveSwelloAvailable ? { toast: driveSwelloUnavailableCopy, reason: "These TikTok accounts aren’t ready for Boosted posting yet." }
    : !driveSwelloConsent ? { toast: "Confirm the TikTok accounts’ posting defaults before saving.", reason: "Turn on “Use this account’s posting defaults” to save." }
    : null;
  const resetTikTokConsent = () => {
    setDriveTikTokSound("");
    if (driveSwelloIntent) {
      setDriveSwelloConsent(false);
      setDriveSwelloReconfirmationRequired(true);
    }
  };
  const selectedInstagramAccounts = driveAccountsOnCampaign.filter(account => account.platform === "INSTAGRAM" && driveSelectedAccounts.has(account.id));
  const driveInstagramIntent = driveSwelloInstagram !== null || driveSwelloTrialReel || driveInstagramReconfirmationRequired;
  const driveInstagramAvailable = driveRail === "BOOSTED" && selectedInstagramAccounts.length > 0 && Array.from(driveSelectedAccounts).every(id => selectableDriveAccountIds.has(id)) && selectedInstagramAccounts.every(account => account.provider === "PARTNER" && account.swelloInstagramAvailable === true);
  const driveFacebookAvailable = driveInstagramAvailable && selectedInstagramAccounts.every(account => account.swelloFacebookCrosspostAvailable === true);
  // Swello refuses a trial reel for the whole request unless every Instagram
  // account in it is eligible, so the folder offers it only then.
  const driveTrialReelAvailable = driveInstagramAvailable && selectedInstagramAccounts.every(account => account.swelloTrialReelAvailable === true);
  const driveDefaultFacebook = selectedInstagramAccounts.length > 0 && selectedInstagramAccounts.every(a => a.boostedFacebookCrosspost === true);
  const resetInstagramConsent = () => {
    // null now means "follow the deal", so a reset has nothing to reconfirm.
    if (driveInstagramIntent) setDriveSwelloInstagram(null);
  };

  // Fallback mirrors the Campaign.dailyVideos column default (1), so an
  // unloaded/absent campaign displays the real default rather than a stale 3.
  const dailyTarget = driveCampaign?.dailyVideos ?? 1;

  // ── Resume is only offered when it can succeed (2026-08 production bug) ────
  // The server 400s any activation of a watch row with no usable folder. The
  // panel renders off `driveWatch.driveConnected`, which is true the moment
  // Google Drive OAuth completes — BEFORE a folder is picked — so the OAuth
  // stub row (folderId "") rendered the full schedule UI and a Resume button
  // whose only possible outcome was that 400. PAUSE is never blocked:
  // deactivating a broken row is always allowed and is the one thing that
  // fixes the corrupt `folderId:"" / isActive:true` shape.
  const resumeBlocked =
    !!driveWatch &&
    !driveWatch.isActive &&
    driveWatchHasNoUsableFolder(driveWatch);


  // ─── Fetch drive watch config when campaign changes ────────────────────────
  useEffect(() => {
    let cancelled = false;
    setDriveTikTokSound("");
    setDriveSwelloInstagram(null);
    setDriveInstagramReconfirmationRequired(false);
    if (!driveCampaignId) {
      setDriveWatch(null);
      setCaptionMode(DRIVE_CAPTION_MODE_FILENAME);
      setCustomCaption("");
      return;
    }
    setDriveWatchLoading(true);
    fetch(`/api/campaigns/${driveCampaignId}/drive-watch`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: DriveWatchConfig | null) => {
        if (cancelled) return;
        setDriveWatch(data);
        if (data) {
          setSelectedFolderId(data.folderId);
          setSelectedFolderName(data.folderName);
          setReadyFolderInput(data.readyFolderId ?? "");
          setShowFolderPicker(!data.folderId);
          setAutoApprove(data.autoApprove);
          setDriveSelectedAccounts(new Set(data.postToAccountIds));
          setDrivePremiumRail(data.premiumRail);
          setWindowStartHour(
            data.postWindowStartHour ?? DRIVE_WINDOW_DEFAULT_START_HOUR,
          );
          setWindowEndHour(
            data.postWindowEndHour ?? DRIVE_WINDOW_DEFAULT_END_HOUR,
          );
          setDriveTiktok(tiktokSettingsFromWatch(data));
          setDriveSwelloConsent(data.swelloUseAccountDefaults === true);
          setDriveTikTokSound(data.swelloUseAccountDefaults === true ? data.tiktokSoundUrl ?? "" : "");
          setDriveSwelloReconfirmationRequired(false);
          setDriveYoutube(youtubeSettingsFromWatch(data));
          setDriveInstagram(instagramSettingsFromWatch(data));
          setDriveSwelloInstagram(data.igFacebookCrosspost ?? null);
                setDriveSwelloTrialReel(data.swelloTrialReel === true);
          setDriveInstagramReconfirmationRequired(false);
          setCaptionMode(normalizeDriveCaptionMode(data.captionMode));
          setCustomCaption(data.customCaption ?? "");
          if (data.customTimes) {
            try {
              const parsed = JSON.parse(data.customTimes) as string[];
              setCustomTimes(parsed);
              setScheduleMode("custom");
            } catch {
              setScheduleMode("interval");
            }
          } else if (data.scheduleInterval) {
            setScheduleInterval(Math.round(data.scheduleInterval / 60) || 1); // minutes → hours
            if (data.scheduleStartTime) setScheduleStartTime(data.scheduleStartTime);
            setScheduleMode("interval");
          }
          // Auto-heal legacy folders saved before the timezone column existed:
          // if this folder has no timezone, capture the creator's current
          // browser zone and persist it so the worker schedules the custom
          // slots in their LOCAL time (not the worker's UTC). Fire-and-forget —
          // failure is non-fatal (the next explicit save also captures it).
          if (!data.timezone) {
            const browserZone =
              Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
            fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ timezone: browserZone }),
            })
              .then((r) => {
                if (r.ok) {
                  setDriveWatch((prev) =>
                    prev ? { ...prev, timezone: browserZone } : prev,
                  );
                }
              })
              .catch(() => {});
          }
        } else {
          // Reset form for new config
          setSelectedFolderId("");
          setSelectedFolderName("");
          setReadyFolderInput("");
          setAutoApprove(true);
          // A fresh folder has never chosen a rail — null, not a fabricated
          // false, so a boosted deal still defaults to the rail it is paid for.
          setDrivePremiumRail(null);
          setWindowStartHour(DRIVE_WINDOW_DEFAULT_START_HOUR);
          setWindowEndHour(DRIVE_WINDOW_DEFAULT_END_HOUR);
          setScheduleMode("interval");
          setScheduleInterval(3);
          setDriveTiktok(DEFAULT_TIKTOK_SETTINGS);
          setDriveSwelloConsent(false);
          setDriveSwelloReconfirmationRequired(false);
          setDriveYoutube(DEFAULT_YOUTUBE_SETTINGS);
          setDriveInstagram(DEFAULT_INSTAGRAM_SETTINGS);
          // Snapchat is offered but never preselected (not reliable yet).
      const validIds = driveCampaignAccounts.filter((a) => a.platform !== "SNAPCHAT").map((a) => a.id);
          setDriveSelectedAccounts(new Set(validIds));
        }
        // ⛳ Re-apply anything chosen before the Google consent redirect — see
        // `readDrivePendingChoice`. ONLY over a field the server has never
        // stored (`null`), so a parked choice can never beat a saved one.
        const pending = readDrivePendingChoice(driveCampaignId);
        if (pending) {
          if (data?.captionMode == null && pending.captionMode) {
            setCaptionMode(normalizeDriveCaptionMode(pending.captionMode));
            setCustomCaption(pending.customCaption ?? "");
          }
          if (data?.premiumRail == null && pending.premiumRail != null) {
            setDrivePremiumRail(pending.premiumRail);
          }
        }
      })
      .catch(() => { if (!cancelled) setDriveWatch(null); })
      .finally(() => { if (!cancelled) setDriveWatchLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveCampaignId]);

  // ─── Keep custom-time slots in sync with the campaign's videos/day target ──
  // The number of custom post times always equals the campaign's daily video
  // target. This runs for BOTH a brand-new config AND an already-saved Drive
  // watcher (driveWatch is in the deps), so raising/lowering videos/day in
  // campaign settings re-expands or trims the slot list to match — previously
  // this only ran for new configs (`!driveWatch`), so an existing watcher kept
  // a stale slot count after the target changed. When the count already matches
  // we keep the saved/edited times untouched; only a count mismatch regenerates
  // the even 9am–9pm spread. The functional updater reads the freshest value so
  // it doesn't race the async config-load effect above.
  useEffect(() => {
    if (dailyTarget <= 0) return;
    setCustomTimes((prev) => {
      if (prev.length === dailyTarget) return prev; // count matches — keep times
      // ⛳ ONE SPREAD, SHARED WITH THE WORKER. This was a third copy of the
      // 9-to-21 literals (the other two were in lib/drive/custom-times.ts).
      // They are the posting WINDOW's defaults now, so the seed lands inside
      // the hours the allocator will actually honour.
      return buildEvenSpreadCustomTimes(
        dailyTarget,
        windowStartHour,
        windowEndHour,
      );
    });
  }, [dailyTarget, driveWatch, windowStartHour, windowEndHour]);

  // ─── Auto-select all accounts when campaign changes (no existing config) ───
  useEffect(() => {
    if (driveCampaignId && !driveWatch) {
      // Snapchat is offered but never preselected (not reliable yet).
      const validIds = driveCampaignAccounts.filter((a) => a.platform !== "SNAPCHAT").map((a) => a.id);
      setDriveSelectedAccounts(new Set(validIds));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveCampaignId]);


  // ─── Listen for OAuth postMessage ──────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const handleOAuthComplete = (platform: string, success: boolean) => {
      oauthPendingRef.current = false;
      if (platform === "google-drive") {
        if (!success) {
          toast.error("Google Drive connection failed. Please try again.");
          return;
        }
        if (driveCampaignId) {
          setDriveWatchLoading(true);
          fetch(`/api/campaigns/${driveCampaignId}/drive-watch`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data: DriveWatchConfig | null) => {
              if (cancelled) return;
              setDriveWatch(data);
              if (data) {
                // Restore saved consent only together with the selection and
                // rail it authorized; local added accounts are not consented.
                if (data.swelloUseAccountDefaults === true || typeof data.igFacebookCrosspost === "boolean") {
                  setDriveSelectedAccounts(new Set(data.postToAccountIds));
                  setDrivePremiumRail(data.premiumRail);
                  setSelectedFolderId(data.folderId);
                  setSelectedFolderName(data.folderName);
                  setReadyFolderInput(data.readyFolderId ?? "");
                }
                setDriveTiktok(tiktokSettingsFromWatch(data));
                setDriveSwelloConsent(data.swelloUseAccountDefaults === true);
                setDriveTikTokSound(data.swelloUseAccountDefaults === true ? data.tiktokSoundUrl ?? "" : "");
                setDriveSwelloReconfirmationRequired(false);
                setDriveYoutube(youtubeSettingsFromWatch(data));
                setDriveInstagram(instagramSettingsFromWatch(data));
                setDriveSwelloInstagram(data.igFacebookCrosspost ?? null);
                setDriveSwelloTrialReel(data.swelloTrialReel === true);
                setDriveInstagramReconfirmationRequired(false);
              }
              toast.success("Google Drive connected!");
              setShowFolderPicker(true);
              fetchDriveFolders();
            })
            .catch(() => {
              if (cancelled) return;
              toast.error("Failed to load Drive config after connecting.");
            })
            .finally(() => { if (!cancelled) setDriveWatchLoading(false); });
        }
      } else if ((platform === "instagram" || platform === "tiktok") && success) {
        fetchCampaigns();
        onAccountsChanged?.();
        toast.success(`${platform === "instagram" ? "Instagram" : "TikTok"} account connected!`);
      }
    };

    const messageHandler = (e: MessageEvent) => {
      if ((e.data?.type === "oauth_complete" || e.data?.type === "oauth-success") && e.data?.platform) {
        handleOAuthComplete(e.data.platform, e.data.success !== false);
      }
    };

    // Fallback: listen for localStorage signal (window.opener can break
    // after cross-origin OAuth redirects through Instagram/TikTok/Google)
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        const data = JSON.parse(e.newValue);
        if (data.type === "oauth_complete") {
          handleOAuthComplete(data.platform, data.success !== false);
        }
      } catch {}
      localStorage.removeItem("oauth_signal");
    };

    // Ultimate fallback: re-fetch when window regains focus after an OAuth
    // popup was opened (works even if postMessage + localStorage both fail)
    const focusHandler = () => {
      if (oauthPendingRef.current) {
        oauthPendingRef.current = false;
        fetchCampaigns();
        onAccountsChanged?.();
        if (driveCampaignId) {
          fetch(`/api/campaigns/${driveCampaignId}/drive-watch`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data: DriveWatchConfig | null) => {
              if (cancelled) return;
              if (data) {
                setDriveWatch(data);
                if (data.swelloUseAccountDefaults === true || typeof data.igFacebookCrosspost === "boolean") {
                  setDriveSelectedAccounts(new Set(data.postToAccountIds));
                  setDrivePremiumRail(data.premiumRail);
                  setSelectedFolderId(data.folderId);
                  setSelectedFolderName(data.folderName);
                  setReadyFolderInput(data.readyFolderId ?? "");
                }
                setDriveTiktok(tiktokSettingsFromWatch(data));
                setDriveSwelloConsent(data.swelloUseAccountDefaults === true);
                setDriveTikTokSound(data.swelloUseAccountDefaults === true ? data.tiktokSoundUrl ?? "" : "");
                setDriveSwelloReconfirmationRequired(false);
                setDriveYoutube(youtubeSettingsFromWatch(data));
                setDriveInstagram(instagramSettingsFromWatch(data));
                setDriveSwelloInstagram(data.igFacebookCrosspost ?? null);
                setDriveSwelloTrialReel(data.swelloTrialReel === true);
                setDriveInstagramReconfirmationRequired(false);
              }
            })
            .catch(() => {});
        }
      }
    };

    window.addEventListener("message", messageHandler);
    window.addEventListener("storage", storageHandler);
    window.addEventListener("focus", focusHandler);
    return () => {
      cancelled = true;
      window.removeEventListener("message", messageHandler);
      window.removeEventListener("storage", storageHandler);
      window.removeEventListener("focus", focusHandler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveCampaignId, fetchCampaigns]);


  // ─── Fetch Drive folders ───────────────────────────────────────────────────
  const fetchDriveFolders = useCallback(() => {
    if (!driveCampaignId) return;
    setDriveFoldersLoading(true);
    fetch(`/api/drive/folders?campaignId=${driveCampaignId}`)
      .then((r) => {
        if (!r.ok) throw new Error("Failed to fetch folders");
        return r.json();
      })
      .then((data: { folders: DriveFolder[] }) => {
        setDriveFolders(data.folders);
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Failed to load folders");
      })
      .finally(() => setDriveFoldersLoading(false));
  }, [driveCampaignId, toast]);


  // ─── Handlers ──────────────────────────────────────────────────────────────

  const handleConnectDrive = () => {
    if (!driveCampaignId) {
      toast.error("Please select a UGC deal first.");
      return;
    }
    oauthPendingRef.current = true;
    // launchOAuthWithPopupFallback (NOT openOAuthPopup): a BLOCKED desktop popup
    // now falls back to a same-tab redirect instead of doing nothing; mobile
    // takes the redirect path too. The callback returns via the transport-aware
    // 302 / postMessage bridge either way.
    launchOAuthWithPopupFallback(
      `/api/oauth/google-drive?campaignId=${driveCampaignId}`,
    );
  };

  const handleDisconnect = async () => {
    if (!driveCampaignId) return;
    try {
      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method: "DELETE",
      });
      if (!res.ok) {
        // Same swallow as the pause/resume toggle had, on the button sitting
        // right next to it — DELETE is session-only (not Pro-gated) but it can
        // still 401/404/500, and "Failed to disconnect Google Drive." said
        // which of those exactly as often as never.
        reportDriveFailure(
          toast.error,
          "DriveAutoPost disconnect",
          "Couldn't disconnect Google Drive",
          await readApiFailure(res),
        );
        return;
      }
      setDriveWatch(null);
      setDriveTikTokSound("");
      setDriveSwelloInstagram(null);
      setDriveInstagramReconfirmationRequired(false);
      setSelectedFolderId("");
      setSelectedFolderName("");
      setReadyFolderInput("");
      setDriveFolders([]);
      toast.success("Google Drive disconnected.");
    } catch (err) {
      reportDriveFailure(
        toast.error,
        "DriveAutoPost disconnect",
        "Couldn't disconnect Google Drive",
        networkApiFailure(err),
      );
    }
  };

  const handleToggleDriveAccount = (id: string) => {
    const next = new Set(driveSelectedAccounts);
    if (next.has(id)) {
      if (next.size <= 1) return;
      next.delete(id);
    } else {
      next.add(id);
    }
    setDriveSelectedAccounts(next);
    setDriveTikTokSound("");
    resetInstagramConsent();
    if (driveSwelloIntent) { setDriveSwelloConsent(false); setDriveSwelloReconfirmationRequired(true); }
  };

  /**
   * ⛳ FLIPPING THE RAIL RE-POINTS THE ACCOUNTS. It always does, and that is why
   * it is said out loud (`railSwitchNotice`): the two rails are DISJOINT
   * (`accountMatchesRail`), so nothing can be carried across — the partner's
   * handles are simply not targets on the API rail and vice versa. Silently
   * keeping the old picks is the defect this whole feature exists to prevent, a
   * folder auto-posting for months to accounts the creator can no longer see.
   *
   * The new rail's accounts are pre-selected, matching what this panel already
   * does for a fresh folder — every visible target on, nothing hidden and armed.
   */
  const handleDriveRailChange = (next: PostRail) => {
    if (next !== driveRail) resetTikTokConsent();
    if (next !== driveRail) resetInstagramConsent();
    setDrivePremiumRail(next === "BOOSTED");
    const nextAccounts = new Set(driveAccountsOnCampaign.filter(a => a.platform !== "SNAPCHAT" && selectablePlatform(a.platform, next) && accountMatchesRail(a, next)).map(a => a.id));
    if (driveSwelloIntent && (nextAccounts.size !== driveSelectedAccounts.size || Array.from(nextAccounts).some(id => !driveSelectedAccounts.has(id)))) {
      // Consent belongs to the selected accounts, not every future rail target.
      // Retain the intent so a rail change cannot silently become native settings.
      setDriveSwelloConsent(false);
      setDriveSwelloReconfirmationRequired(true);
    }
    setDriveSelectedAccounts(nextAccounts);
    if (driveChoicesArePending) {
      writeDrivePendingChoice(driveCampaignId, {
        premiumRail: next === "BOOSTED",
      });
    }
    toast.info(railSwitchNotice(next));
  };

  const handleSaveDriveSettings = async () => {
    if (!driveCampaignId) return;
    if (driveWatchLoading) return;
    if (legacyFacebookSelections.length) { toast.error("Remove the legacy Facebook selection and choose Instagram crossposting before saving."); return; }
    if (driveInstagramIntent && !driveInstagramAvailable) { toast.error("Boosted Instagram posting requires eligible selected accounts. Review your accounts before saving."); return; }
    if (driveInstagramReconfirmationRequired) { toast.error("Confirm the Boosted Instagram settings again for the selected accounts and folder before saving."); return; }
    if (driveSwelloInstagram === true && !driveFacebookAvailable) { toast.error("Facebook crossposting is unavailable for a selected account. Your saved choice has not changed."); return; }
    if (driveSwelloTrialReel && !driveTrialReelAvailable) { toast.error("Trial reels aren't available for every selected Instagram account. Turn it off to continue."); return; }
    if (!selectedFolderId) {
      toast.error("Please select a folder.");
      return;
    }
    if (driveSelectedAccounts.size === 0) {
      toast.error("Select at least one account.");
      return;
    }

    // Optional READY subfolder: parse + validate before any network call so a
    // bad link fails with a specific message.
    const readyFolderId = parseDriveFolderInput(readyFolderInput);
    if (readyFolderId && !DRIVE_FOLDER_ID_RE.test(readyFolderId)) {
      toast.error("READY folder: paste a Drive folder link or a valid folder ID.");
      return;
    }

    // The route requires at least one posting target (zod .min(1)) and would
    // answer a bare "Invalid input". Say something the user can act on instead.
    if (driveAccountIdsToSave.length === 0) {
      toast.error("Pick at least one account to post to.");
      return;
    }

    // If any selected account is TikTok, the folder's TikTok defaults must be
    // complete — otherwise the worker silently skips those accounts at
    // schedule time (it requires a privacy level). Block the save with the
    // same rules the manual composer enforces.
    const hasTikTok = driveCampaignAccounts.some(
      (a) => a.platform === "TIKTOK" && driveSelectedAccounts.has(a.id),
    );
    if (driveSwelloSaveBlock) { toast.error(driveSwelloSaveBlock.toast); return; }
    if (driveSwelloMode && driveTikTokSound !== "" && !tikTokSoundUrlSchema.safeParse(driveTikTokSound).success) { toast.error("Use a canonical HTTPS TikTok music link, or leave this empty."); return; }
    if (hasTikTok && !driveSwelloMode && !isTikTokSettingsValid(driveTiktok)) {
      toast.error(
        "Finish the TikTok settings below: pick who can view, and if disclosure is on choose at least one content type.",
      );
      return;
    }

    // YouTube needs a visibility + an explicit COPPA made-for-kids choice, or
    // the worker skips those accounts at schedule time. (Title is per-video.)
    const hasYouTube = driveCampaignAccounts.some(
      (a) => a.platform === "YOUTUBE" && driveSelectedAccounts.has(a.id),
    );
    if (hasYouTube && driveYoutube.madeForKids === null) {
      toast.error(
        "Finish the YouTube settings below: choose whether the videos are made for kids (required by COPPA).",
      );
      return;
    }

    const captionError = driveCustomCaptionSaveError(captionMode, customCaption);
    if (captionError) {
      toast.error(captionError);
      return;
    }

    // Same rule as the route, from the same function — so the panel never sends
    // a window the server is going to refuse.
    const windowError = driveWindowError(windowStartHour, windowEndHour);
    if (windowError) {
      toast.error(windowError);
      return;
    }

    setDriveSaving(true);
    try {
      const method = driveWatch ? "PATCH" : "POST";
      const body: Record<string, unknown> = {
        folderId: selectedFolderId,
        folderName: selectedFolderName,
        postToAccountIds: driveAccountIdsToSave,
        autoApprove,
        isActive: true,
        // Capture the creator's browser timezone so the worker interprets
        // the custom/start times in their local time (not the worker's UTC).
        // Sent on every save so it tracks where the user actually configures.
        timezone:
          Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      };

      // PATCH sends an explicit null so clearing the input actually clears the
      // column; POST omits a blank (createSchema has no nullable variant — the
      // column just stays unset).
      if (driveWatch) {
        body.readyFolderId = readyFolderId;
      } else if (readyFolderId) {
        body.readyFolderId = readyFolderId;
      }

      // ⛳ THE RAIL. Sent ONLY where it is a real choice — a normal deal has no
      // toggle on screen, so writing a value for it would be this panel
      // inventing a decision the creator was never offered. `null` is a
      // meaningful value here ("never chose"), so it is sent explicitly rather
      // than omitted, which is what makes turning boosted OFF expressible at all.
      if (driveCampaignBoosted) {
        body.premiumRail = drivePremiumRail;
      }
      body.postWindowStartHour = windowStartHour;
      body.postWindowEndHour = windowEndHour;

      if (scheduleMode === "interval") {
        body.scheduleInterval = scheduleInterval * 60; // convert hours to minutes
        body.scheduleStartTime = scheduleStartTime;
        body.customTimes = null;
      } else {
        body.customTimes = customTimes;
        body.scheduleInterval = null;
      }

      // Persist the folder-level TikTok defaults whenever a TikTok account is
      // in the mix. `disclosureEnabled` is UI-only, so we send only the two
      // brand booleans (cleared when disclosure is off, since toggling it off
      // already resets them in the TikTokPostSettings component).
      if (driveSwelloMode) {
        body.tiktokSettings = { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: driveTikTokSound || null };
      } else if (hasTikTok) {
        body.tiktokPrivacyLevel = driveTiktok.privacyLevel || null;
        body.tiktokAllowComment = driveTiktok.allowComment;
        body.tiktokAllowDuet = driveTiktok.allowDuet;
        body.tiktokAllowStitch = driveTiktok.allowStitch;
        body.tiktokIsBrandOrganic = driveTiktok.isBrandOrganic;
        body.tiktokIsBrandedContent = driveTiktok.isBrandedContent;
      }

      // Persist the folder-level YouTube defaults whenever a YouTube account is
      // selected. Title is omitted — the worker derives it per video from the
      // filename. madeForKids is guaranteed non-null here by the guard above.
      if (hasYouTube) {
        body.youtubePrivacy = driveYoutube.privacy;
        body.youtubeCategoryId = driveYoutube.categoryId;
        body.youtubeMadeForKids = driveYoutube.madeForKids;
      }

      // Persist the folder-level Instagram Trial Reel default whenever an
      // Instagram account is selected. Toggle off sends an explicit null
      // (normal reels) so turning the trial back off actually clears the
      // stored default. No validity guard needed — IG settings are always
      // valid (unlike the TikTok/YouTube required fields above).
      const hasInstagram = driveCampaignAccounts.some(
        (a) => a.platform === "INSTAGRAM" && driveSelectedAccounts.has(a.id),
      );
      if (driveSwelloTrialReel) {
        // A trial reel needs the explicit Facebook value the card shows (C1).
        body.instagramSettings = { mode: "SWELLO", facebookCrosspost: driveSwelloInstagram ?? (driveDefaultFacebook && driveFacebookAvailable), trialReel: true };
      } else if (driveSwelloInstagram !== null) {
        body.instagramSettings = { mode: "SWELLO", facebookCrosspost: driveSwelloInstagram };
      } else if (hasInstagram) {
        body.igTrialReelType =
          driveRail === "BOOSTED"
            ? null
            : driveInstagram.trialReel
              ? driveInstagram.trialReelType
              : null;
      }

      body.captionMode = captionMode;
      body.customCaption =
        captionMode === DRIVE_CAPTION_MODE_CUSTOM
          ? customCaption.trim()
          : customCaption.trim() || null;

      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        // Was a bare `await res.json()`, which itself THROWS on a bodyless or
        // HTML error response (Next returns one for an uncaught route throw) —
        // turning a 500 into an unrelated SyntaxError in the catch below.
        reportDriveFailure(
          toast.error,
          "DriveAutoPost save",
          "Couldn't save Drive auto-post settings",
          await readApiFailure(res),
        );
        return;
      }

      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      // The parked pre-consent choice has now been persisted server-side.
      clearDrivePendingChoice(driveCampaignId);
      toast.success("Drive auto-post settings saved!");
    } catch (err) {
      reportDriveFailure(
        toast.error,
        "DriveAutoPost save",
        "Couldn't save Drive auto-post settings",
        networkApiFailure(err),
      );
    } finally {
      setDriveSaving(false);
    }
  };

  const handleTogglePause = async () => {
    if (!driveCampaignId || !driveWatch || driveToggling) return;
    const resuming = !driveWatch.isActive;
    // Say what the user was trying to do, in the toast, always. "Failed to
    // update status." never even said which direction it was going.
    const action = resuming ? "Couldn't resume auto-post" : "Couldn't pause auto-post";

    // The one refusal we can answer BEFORE spending a request: the server will
    // 400 any activation of a row with no usable folder. The Resume button is
    // disabled in this state, so reaching here means the config changed under
    // us (another tab cleared the folder) — tell the user what to do instead of
    // round-tripping to a message about `folderId`.
    if (resuming && driveWatchHasNoUsableFolder(driveWatch)) {
      toast.error(
        `${action}: no Drive folder is saved for this UGC deal yet. Pick a folder, then press Save Settings.`,
      );
      return;
    }

    setDriveToggling(true);
    try {
      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: resuming }),
      });
      if (!res.ok) {
        reportDriveFailure(
          toast.error,
          "DriveAutoPost toggle",
          action,
          await readApiFailure(res),
        );
        return;
      }
      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      toast.success(updated.isActive ? "Auto-post resumed." : "Auto-post paused.");
    } catch (err) {
      // Only a transport-level failure (or an unreadable 200 body) lands here
      // now — every HTTP refusal returned above with the server's own reason.
      reportDriveFailure(
        toast.error,
        "DriveAutoPost toggle",
        action,
        networkApiFailure(err),
      );
    } finally {
      setDriveToggling(false);
    }
  };

  // Clear a legacy READY subfolder on a folder with no RAW inbox. A stale READY
  // silently narrows imports (resolveDriveImportFolderId returns
  // `readyFolderId ?? folderId` when RAW is unset), so this is the escape hatch:
  // persist an explicit null and drop the editable buffer so a later save
  // cannot re-add it. The PATCH loop writes `readyFolderId: null` because it
  // includes every field that is not `undefined`.
  const handleClearReadyFolder = async () => {
    if (!driveCampaignId || !driveWatch) return;
    if (driveInstagramIntent || typeof driveWatch.igFacebookCrosspost === "boolean" || driveSwelloIntent) {
      // READY selects the import source. Stage this change with the other
      // settings so the existing Swello choice cannot authorize a new source.
      setReadyFolderInput("");
      if (driveInstagramIntent || typeof driveWatch.igFacebookCrosspost === "boolean") {
        // null now means "follow the deal", so there is nothing to reconfirm.
        setDriveSwelloInstagram(null);
      }
      resetTikTokConsent();
      toast.info("READY clearing is pending. Confirm posting settings and save to import from the linked folder.");
      return;
    }
    setClearingReady(true);
    try {
      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ readyFolderId: null }),
      });
      if (!res.ok) {
        reportDriveFailure(
          toast.error,
          "DriveAutoPost clear-READY",
          "Couldn't clear the READY subfolder",
          await readApiFailure(res),
        );
        return;
      }
      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      setReadyFolderInput("");
      toast.success("READY subfolder cleared. Importing from the linked folder.");
    } catch (err) {
      // Same swallow as the pause/resume toggle had — same fix.
      reportDriveFailure(
        toast.error,
        "DriveAutoPost clear-READY",
        "Couldn't clear the READY subfolder",
        networkApiFailure(err),
      );
    } finally {
      setClearingReady(false);
    }
  };

  const handleUpdateCustomTime = (index: number, value: string) => {
    const next = [...customTimes];
    next[index] = value;
    setCustomTimes(next);
  };

  const getTimeSinceLastSync = (): string => {
    if (!driveWatch?.lastCheckedAt) return "never";
    const diff = Date.now() - new Date(driveWatch.lastCheckedAt).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    return `${hours}h ago`;
  };

  // ─── Render ────────────────────────────────────────────────────────────────

  // ⚠️ 2026-08-14 — GATE THE ACTION, NOT THE VIEW (Codex review of the
  // trial-entitlement change). `isPro` here means `softwareFeaturesAvailable`
  // (server: isSoftwareFeatureEligible) since the fetch above moved off
  // `isPro || trial.isTrialing`, and off `proFeaturesAvailable` on 2026-08-15.
  // The local name is kept because the READ-ONLY/LOCKED distinction below is
  // what it really governs, not a tier. A trial user who already connected Drive
  // BEFORE that change must still be able to see the connection, understand
  // it is paused, and disconnect it — a Google account with no way to unlink
  // it from the product is worse than a paywall. So the blanket
  // pointer-events-none/grayscale lock below applies ONLY when there is
  // nothing existing to manage; an existing connection always renders, with
  // only the RECONFIGURE actions (Change, schedule, Save, Pause/Resume)
  // withheld.
  const hasExistingDriveConnection = Boolean(driveWatch?.driveConnected);
  const readOnlyTrialView = !isPro && hasExistingDriveConnection;
  const lockedNoAccess = !isPro && !hasExistingDriveConnection;
  /**
   * ⛳ CLICKABLE BEFORE THE FOLDER IS CONNECTED — owner, 2026-09-02: *"Also I'm
   * not able to switch options for some reason"*. This used to also require
   * `driveWatch?.driveConnected`, which made the first control in the section
   * permanently grey for every creator who had not finished the Google consent.
   * The choice now survives that consent via `writeDrivePendingChoice`, so
   * there is nothing left to protect against. The read-only trial view still
   * withholds it: that view withholds ACTIONS, not information.
   */
  const captionEditable = !readOnlyTrialView;
  /** True while a choice can only be parked, not saved — there is no watch row
   *  to PATCH yet, so the Save button does not exist. */
  const driveChoicesArePending = !driveWatch?.driveConnected;

  return (
    <div className="space-y-4">

      {/* ─── Google Drive Auto-Post — the modal IS the surface (owner
          directive): no inner Card chrome, the Modal header owns the
          title/close; a compact subtitle row replaces the old hero block.
          Pro only for NEW connections and reconfiguration — see
          `lockedNoAccess` / `readOnlyTrialView` above. ─── */}
      <div>
        <div>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <p className="text-sm text-themed-muted">
                Drop videos into a Drive folder and Ripple schedules and posts
                them for you, hands-free.
              </p>
              <button
                type="button"
                onClick={() => setShowInstructions(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed bg-[var(--surface-secondary)] border border-themed hover:bg-[var(--surface-hover)] transition-all shrink-0"
              >
                <Info className="w-3.5 h-3.5" />
                How it works
              </button>
            </div>

            {/* Campaign selector */}
            <div className="mb-5">
              <label className="block text-sm font-medium text-themed-muted mb-2">
                UGC Deal
              </label>
              {campaigns.length === 0 ? (
                <p className="text-sm text-themed-muted bg-[var(--surface-secondary)] p-4 rounded-xl border border-themed">
                  No UGC deals found.{" "}
                  <a href="/campaigns" className="text-[var(--link)] hover:underline">
                    Create one first
                  </a>
                </p>
              ) : (
                /* ⛳ THE SAME DEAL ROW THE POSTING FLOW DRAWS, NOT A THIRD ONE.
                   Owner, 2026-09-02: *"the selector shouldnt be a default
                   selector, use the same selector components as the posting
                   flow ... it should have the icon of the ugc deal, name,
                   color stripe, boosted status"*.

                   A native `<option>` can hold TEXT and nothing else, which is
                   why this panel showed a bare deal name while the composer's
                   campaign step and the batch flow's `VideosStep` both show the
                   logo, the deal's own colour on a bled left edge, and the
                   boosted mark. `DealOptionRow` is already the ONE
                   implementation of that row (extracted 2026-08-27 precisely so
                   a second copy could not drift) and `SelectItem` takes real
                   children, so this mounts it verbatim — same component, same
                   `isPartnerRailCampaign` boosted predicate, same
                   `campaignEdgeColors` clamp.

                   ⚠️ NO ACCOUNT COUNT. `DealOptionRow` drops the figure when it
                   is not given one, and that is the right answer here: this
                   panel's postable set is rail-filtered further down
                   (`driveCampaignAccounts` / `accountMatchesRail`), so a raw
                   `connectedAccounts.length` would promise targets the accounts
                   card then refuses. */
                <Select
                  value={driveCampaignId || undefined}
                  onValueChange={setDriveCampaignId}
                >
                  <SelectTrigger
                    aria-label="UGC Deal"
                    data-testid="drive-campaign-select"
                    className="relative h-auto min-h-[3.25rem] w-full overflow-hidden rounded-xl pl-4"
                    style={dealEdgeStyle(driveCampaign?.color)}
                  >
                    {driveCampaign ? <DealEdge /> : null}
                    <SelectValue placeholder="Select a UGC deal...">
                      {driveCampaign ? (
                        <DealOptionRow campaign={driveCampaign} />
                      ) : null}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {campaigns.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        <DealOptionRow compact campaign={c} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* ─── Default hashtags — DELIBERATELY THE SECOND THING ON THIS
                SCREEN, directly under the campaign it belongs to.

                A paying creator (2026-08-15): *"when i want to add captions or
                hashtags, i have to rescroll allll the way down just to redo
                that process."* He was right, and it was worse than he said —
                there was no hashtag field in this form AT ALL. The only editor
                was the collapsed prompt inside the planner's per-post composer
                (PlannerSlideout), which a Drive auto-poster never opens, so the
                one value every one of his videos inherits was unreachable from
                where he stands.

                Placed ABOVE the folder/schedule/accounts/platform cards on
                purpose: connecting a folder happens once, changing hashtags
                happens constantly, and the repeat action must not sit behind
                ~600 lines of one-time setup. Same component and same
                PATCH /api/campaigns/[id] as the planner door, so a value set
                here shows there and vice versa.

                NOT inside the `lockedNoAccess` wrapper below: defaultHashtags
                is a plain campaign setting, editable on any plan from the
                planner today, so gating it here would invent a new paywall. ─── */}
            {driveCampaignId && driveCampaign && (
              <div className="mb-5" data-testid="drive-default-hashtags">
                <label className="flex items-center gap-2 text-sm font-medium text-themed-muted mb-2">
                  <Hash className="w-4 h-4" />
                  Default hashtags &amp; @mentions
                  {/* Optional, and said plainly: an empty value is a normal,
                      supported state, not a warning. */}
                  {driveCampaignHasNoHashtags && (
                    <span
                      className="text-xs font-normal text-themed-dim"
                      data-testid="drive-hashtags-optional"
                    >
                      Optional: posts go out with no hashtags when none are set
                    </span>
                  )}
                </label>
                {driveCampaignHashtagsAreBrandOwned ? (
                  // Brand-sponsored replica: the brand owns defaultHashtags and
                  // the campaign PATCH strips it, so an editor here would look
                  // like it saved and silently do nothing. Show the inherited
                  // value instead of lying about who controls it.
                  <div className="rounded-xl border border-themed bg-black/5 dark:bg-white/5 p-3 space-y-1">
                    <p className="text-sm text-themed">
                      {driveCampaign.defaultHashtags?.trim() || "None set"}
                    </p>
                    <p className="text-xs text-themed-dim">
                      Set by the brand for this UGC Deal. Every video this folder
                      schedules uses these.
                    </p>
                  </div>
                ) : (
                  <SetDefaultHashtagsPrompt
                    // Remount on campaign switch so the input re-seeds even if
                    // the editor is mid-edit for a different campaign.
                    key={driveCampaignId}
                    campaignId={driveCampaignId}
                    campaignName={driveCampaign.name}
                    alwaysOpen
                    initialValue={driveCampaign.defaultHashtags ?? ""}
                    description="Every video this folder schedules gets these hashtags, unless that post already has its own."
                    onSaved={(saved) =>
                      setCampaigns((prev) =>
                        prev.map((c) =>
                          c.id === driveCampaignId
                            ? { ...c, defaultHashtags: saved || null }
                            : c,
                        ),
                      )
                    }
                  />
                )}
              </div>
            )}

            {/* Drive folder section (only when campaign selected). The lock
                applies HERE, not around the campaign picker above — picking
                WHICH campaign to view is navigation, not an action, and must
                stay reachable so a trial user is never trapped on a campaign
                with no connection while another one of theirs has one. */}
            {driveCampaignId && (
              <div
                data-testid="drive-folder-section"
                className={
                  lockedNoAccess
                    ? "space-y-5 pointer-events-none grayscale opacity-50"
                    : "space-y-5"
                }
              >
                {/* ⛳ THE FOLDER'S RAIL — SURFACED, NOT REBUILT. Owner,
                    2026-09-02: *"And if it's a boosted campaign, there should
                    be a setting to either post normally or with boosted"*. The
                    control already existed (owner, 2026-08-31) and was already
                    wired to `premiumRail` — it was simply mounted ~300 lines
                    down inside the `driveWatch?.driveConnected` block, so a
                    creator who had not finished the Google consent could not
                    see it, which reads exactly like it was never built. It now
                    sits beside the caption card, and the choice survives the
                    consent redirect the same way the caption does.

                    ⚠️ BOOSTED DEALS ONLY. Owner: *"Do not show the control at
                    all on a normal deal"* — the boosted rail is unreachable
                    there, so the block does not render, advice included.
                    `stampPremiumRail`'s contract is untouched: the campaign
                    GATES, the folder CHOOSES, null follows the campaign, and a
                    NORMAL deal is never boosted whatever is stored. */}
                {driveCampaignBoosted && !readOnlyTrialView && (
                  <div
                    className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4 space-y-2"
                    data-testid="drive-premium-rail-block"
                  >
                    <h3 className="text-sm font-medium text-themed-muted flex items-center gap-2">
                      <Zap className="w-4 h-4" />
                      Posting rail
                    </h3>
                    <PostRailChoice
                      boostLive={driveCampaignBoosted}
                      rail={driveRail}
                      onRailChange={handleDriveRailChange}
                      testId="drive-premium-rail-toggle"
                    />
                    {/* ⛳ ONE SCHEDULER, ONE RULE DIFFERENCE (owner ruling,
                        2026-09-02). Boosted and normal share every scheduling
                        control; the only difference is the lead time, and that
                        is already ONE predicate — `scheduleLeadTime`, which
                        lib/drive/schedule-time.ts already calls for the folder's
                        resolved rail. So this line READS the label off that same
                        function rather than writing "3 hours" out a second time,
                        and it reacts to the toggle above because `driveRail`
                        does. The shared control's copy is written for ONE post;
                        this is a folder default charged for every import, so the
                        scope has to be said here too. */}
                    {driveRail === "BOOSTED" && (
                      <p
                        className="text-xs text-themed-dim"
                        data-testid="drive-rail-scope-note"
                      >
                        {driveImportsHeld ? (
                          <>
                            This is the default for every video this folder
                            auto-posts. This deal needs approval, and approval
                            closes 3 hours before a boosted post goes out, so
                            its posts are scheduled at least{" "}
                            {scheduleLeadTime({ boosted: true, needsApproval: true }).label} ahead.
                          </>
                        ) : (
                          <>
                            This is the default for every video this folder
                            auto-posts, and boosted posts are scheduled at least{" "}
                            {scheduleLeadTime({ boosted: true }).label} ahead so the
                            partner can deliver them.
                          </>
                        )}
                      </p>
                    )}
                    {driveChoicesArePending && (
                      <p className="text-xs text-themed-dim">
                        Saved with the folder when you connect Drive below.
                      </p>
                    )}
                  </div>
                )}

                {/* ⛳ CAPTION — HOISTED TO THE TOP OF THE SECTION AND NO LONGER
                    HIDDEN UNTIL A FOLDER IS CONNECTED. Owner, 2026-09-02: *"I
                    dont see the ui for caption setting on google drive, it
                    should be set on caption is set to file name"*.

                    The control existed (`DriveCaptionMode`, shipped #1314) but
                    it opened the reconfiguration block ~250 lines down, behind
                    `driveWatch?.driveConnected` — so a creator who had picked a
                    deal and not yet finished the Google consent saw only the
                    grey filename note in the setup instructions and no control
                    at all. The setting they were being asked about was
                    invisible at exactly the moment they were deciding.

                    ⚠️ SHOWN ALWAYS, WRITABLE ONLY WHEN THERE IS SOMETHING TO
                    WRITE TO. `captionMode` is saved by the drive-watch PATCH,
                    which needs a watch row, so before connect the radios are
                    `disabled` and say why. Rendering them live would be a
                    control whose Save button does not exist yet, and the value
                    would not survive the OAuth redirect. Read-only trial view
                    gets the same treatment for the same reason — it withholds
                    actions, not information. The default shown is FILENAME,
                    which is also what `normalizeDriveCaptionMode` resolves for
                    every folder that never stored a mode.

                    Inside the `lockedNoAccess` wrapper on purpose: caption mode
                    is folder reconfiguration, which is Pro. */}
                <div
                  className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4"
                  data-testid="drive-caption-settings"
                >
                  <h3 className="text-sm font-medium text-themed-muted mb-3 flex items-center gap-2">
                    <Type className="w-4 h-4" />
                    Caption
                  </h3>
                  <div className="space-y-3">
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input
                        type="radio"
                        name="driveCaptionMode"
                        checked={captionMode === DRIVE_CAPTION_MODE_FILENAME}
                        onChange={() => {
                          setCaptionMode(DRIVE_CAPTION_MODE_FILENAME);
                          if (driveChoicesArePending) {
                            writeDrivePendingChoice(driveCampaignId, {
                              captionMode: DRIVE_CAPTION_MODE_FILENAME,
                            });
                          }
                        }}
                        disabled={!captionEditable}
                        className="accent-[var(--color-primary)] mt-1"
                        data-testid="drive-caption-mode-filename"
                      />
                      <div className="min-w-0">
                        <p className="text-sm text-themed">
                          {DRIVE_CAPTION_FILENAME_LABEL}
                        </p>
                        <p className="text-xs text-themed-dim leading-relaxed mt-1">
                          {DRIVE_CAPTION_FILENAME_HELP}
                        </p>
                        <p className="text-xs text-themed-muted leading-relaxed mt-1">
                          {DRIVE_CAPTION_FILENAME_EXAMPLE}
                        </p>
                      </div>
                    </label>
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input
                        type="radio"
                        name="driveCaptionMode"
                        checked={captionMode === DRIVE_CAPTION_MODE_CUSTOM}
                        onChange={() => {
                          setCaptionMode(DRIVE_CAPTION_MODE_CUSTOM);
                          if (driveChoicesArePending) {
                            writeDrivePendingChoice(driveCampaignId, {
                              captionMode: DRIVE_CAPTION_MODE_CUSTOM,
                            });
                          }
                        }}
                        disabled={!captionEditable}
                        className="accent-[var(--color-primary)] mt-1"
                        data-testid="drive-caption-mode-custom"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-themed">
                          {DRIVE_CAPTION_CUSTOM_LABEL}
                        </p>
                        <p className="text-xs text-themed-dim leading-relaxed mt-1">
                          {DRIVE_CAPTION_CUSTOM_HELP}
                        </p>
                        {captionMode === DRIVE_CAPTION_MODE_CUSTOM && (
                          <textarea
                            value={customCaption}
                            onChange={(e) => {
                              setCustomCaption(e.target.value);
                              if (driveChoicesArePending) {
                                writeDrivePendingChoice(driveCampaignId, {
                                  captionMode: DRIVE_CAPTION_MODE_CUSTOM,
                                  customCaption: e.target.value,
                                });
                              }
                            }}
                            maxLength={DRIVE_CAPTION_MAX_LENGTH}
                            rows={3}
                            disabled={!captionEditable}
                            placeholder="Caption for every video in this folder"
                            className="mt-2 w-full bg-[var(--surface-secondary)] border border-themed rounded-xl px-3 py-2 text-sm text-themed focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                            data-testid="drive-custom-caption"
                          />
                        )}
                      </div>
                    </label>
                    {/* Not a lock any more — the radios are live. This only
                        says WHEN the choice is written: it is kept for this tab
                        and saved with the folder on the first save after the
                        Google consent. */}
                    {captionEditable && driveChoicesArePending && (
                      <p
                        className="text-xs text-themed-dim"
                        data-testid="drive-caption-pending-note"
                      >
                        Saved with the folder when you connect Drive below. New
                        folders start on the file name.
                      </p>
                    )}
                  </div>
                </div>

                {/* Drive Folder Card */}
                <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4">
                  <h3 className="text-sm font-medium text-themed-muted mb-3 flex items-center gap-2">
                    <FolderOpen className="w-4 h-4" />
                    Drive Folder
                  </h3>

                  {driveWatchLoading ? (
                    <div className="flex items-center justify-center py-4">
                      <RippleLoader variant="inline" />
                    </div>
                  ) : !driveWatch?.driveConnected ? (
                    /* Not connected */
                    <div className="space-y-3">
                      <p className="text-sm text-themed-dim">
                        Not connected
                      </p>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={handleConnectDrive}
                        data-testid="drive-connect-button"
                      >
                        <HardDrive className="w-4 h-4 mr-2" />
                        Connect Google Drive
                      </Button>
                    </div>
                  ) : (
                    /* Connected */
                    <div className="space-y-3">
                      {/* Folder info + actions */}
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm font-medium text-themed">
                            {selectedFolderName || "No folder selected"}
                          </p>
                          {driveWatch && (
                            <p className="text-xs text-themed-dim mt-0.5">
                              Status:{" "}
                              {readOnlyTrialView ? (
                                // ⚠️ Overrides the raw `isActive` flag on
                                // purpose: the worker's plan re-check
                                // (lib/drive/plan-gate.ts) SKIPS imports for a
                                // trial-not-entitled folder every tick without
                                // ever flipping `isActive` — so the raw column
                                // would misleadingly still read "Watching".
                                <span className="text-[var(--color-warning)]">Paused</span>
                              ) : driveWatch.isActive ? (
                                <span className="text-[var(--color-success)]">Watching</span>
                              ) : (
                                <span className="text-[var(--color-warning)]">Paused</span>
                              )}
                              {" -- last sync "}
                              {getTimeSinceLastSync()}
                            </p>
                          )}
                          {readOnlyTrialView && (
                            <p className="text-xs text-themed-dim mt-1">
                              Auto-posting from Drive needs Pro.{" "}
                              <a
                                href="/pricing"
                                className="text-[var(--color-primary)] hover:text-[var(--color-primary-hover)]"
                              >
                                Upgrade to Pro or Max
                              </a>{" "}
                              to resume it, or disconnect below.
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {/* "Change" is the reconfigure ACTION, so it is
                              withheld from the read-only trial view — status
                              and Disconnect below stay available. */}
                          {!readOnlyTrialView && (
                            <button
                              type="button"
                              onClick={() => { setShowFolderPicker(true); fetchDriveFolders(); }}
                              className="px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed bg-[var(--surface-secondary)] border border-themed hover:bg-[var(--surface-hover)] transition-all"
                            >
                              Change
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="drive-disconnect"
                            aria-label="Disconnect Google Drive"
                            onClick={handleDisconnect}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] transition-all"
                          >
                            <Unlink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Folder picker (shown when Change is clicked) — Change
                          is hidden entirely in the read-only trial view, so
                          this can never open there. */}
                      {!readOnlyTrialView && showFolderPicker && (
                        <div className="mt-2">
                          {driveFoldersLoading ? (
                            <div className="flex items-center gap-2 py-2">
                              <Spinner size="sm" />
                              <span className="text-xs text-themed-dim">Loading folders...</span>
                            </div>
                          ) : (
                            <>
                              <FolderSearchPicker
                                folders={driveFolders}
                                selectedId={selectedFolderId}
                                onSelect={(id, name) => {
                                  if (id !== selectedFolderId) { resetInstagramConsent(); resetTikTokConsent(); }
                                  setSelectedFolderId(id);
                                  setSelectedFolderName(name);
                                  setShowFolderPicker(false);
                                }}
                              />
                              <div className="relative mt-2">
                                <div className="absolute inset-0 flex items-center">
                                  <div className="w-full border-t border-themed" />
                                </div>
                                <div className="relative flex justify-center text-[10px]">
                                  <span className="bg-white dark:bg-[var(--background)] px-2 text-themed-dim">or paste folder link</span>
                                </div>
                              </div>
                              <input
                                type="text"
                                value={folderLinkInput}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setFolderLinkInput(val);
                                  const match = val.trim().match(/\/folders\/([a-zA-Z0-9_-]+)/);
                                  if (match) {
                                    const folderId = match[1];
                                    if (folderId !== selectedFolderId) { resetInstagramConsent(); resetTikTokConsent(); }
                                    const existing = driveFolders.find((f) => f.id === folderId);
                                    setSelectedFolderId(folderId);
                                    setSelectedFolderName(existing?.name ?? `Folder (${folderId.slice(0, 8)}...)`);
                                    setShowFolderPicker(false);
                                    toast.success("Folder linked!");
                                  }
                                }}
                                placeholder="https://drive.google.com/drive/folders/..."
                                className="mt-2 w-full bg-[var(--surface-secondary)] border border-themed rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] transition-all"
                              />
                            </>
                          )}
                        </div>
                      )}

                      {/* READY subfolder. With a RAW inbox set: collapsed
                          summary + Change when READY is set, or a forced input +
                          paused-imports warning when unset (fail-closed).
                          Without one: nothing, unless a legacy value exists, in
                          which case a read-only line + Clear escape hatch. Keyed
                          by campaign so the reveal resets when switching
                          folders. */}
                      <DriveReadyFolderField
                        key={driveCampaignId}
                        hasRawInbox={(driveWatch?.rawFolderId ?? null) !== null}
                        readyFolderId={driveWatch?.readyFolderId ?? null}
                        readyFolderName={driveWatch?.readyFolderName ?? null}
                        value={readyFolderInput}
                        onChange={value => { if (value !== readyFolderInput) { resetInstagramConsent(); resetTikTokConsent(); } setReadyFolderInput(value); }}
                        onClear={handleClearReadyFolder}
                        clearing={clearingReady}
                      />
                    </div>
                  )}

                  {/* Setup instructions: caption matching + Google consent note */}
                  <div className="mt-3">
                    <DriveUploaderInstructions />
                  </div>
                </div>

                {/* Schedule + accounts — reconfiguration (interval/custom
                    times, which accounts, platform defaults, Save,
                    Pause/Resume). All ACTIONS, so withheld in the read-only
                    trial view; status + Disconnect above are all that view
                    needs. ⛳ THE CAPTION CARD USED TO OPEN THIS BLOCK and now
                    sits at the top of the section — see its own note there. */}
                {driveWatch?.driveConnected && !readOnlyTrialView && (
                  <>
                    <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4">
                      <h3 className="text-sm font-medium text-themed-muted mb-3 flex items-center gap-2">
                        <Clock className="w-4 h-4" />
                        Schedule Settings
                      </h3>

                      {/* ⛳ THE DAILY POSTING WINDOW (owner, 2026-08-31: *"and
                          also the hour time frames every day"*). 09:00-21:00
                          used to be two literals used ONCE to lay the slots out
                          and never enforced; it is a stored setting now and
                          lib/drive/schedule-time.ts honours it in both modes.
                          Wall clock in the folder's timezone, the same one the
                          times below are already read in. */}
                      <div className="mb-3 flex items-center gap-2 flex-wrap">
                        <span className="text-sm text-themed">Only post between</span>
                        <select
                          value={windowStartHour}
                          onChange={(e) =>
                            setWindowStartHour(Number(e.target.value))
                          }
                          aria-label="First posting hour"
                          data-testid="drive-window-start-hour"
                          className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none"
                        >
                          {HOUR_OPTIONS.map((h) => (
                            <option key={h} value={h}>
                              {formatHourOption(h)}
                            </option>
                          ))}
                        </select>
                        <span className="text-sm text-themed">and</span>
                        <select
                          value={windowEndHour}
                          onChange={(e) =>
                            setWindowEndHour(Number(e.target.value))
                          }
                          aria-label="Last posting hour"
                          data-testid="drive-window-end-hour"
                          className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none"
                        >
                          {HOUR_OPTIONS.map((h) => (
                            <option key={h} value={h}>
                              {formatHourOption(h)}
                            </option>
                          ))}
                        </select>
                        <span className="text-xs text-themed-dim">
                          your time{browserTz ? ` (${browserTz})` : ""}
                        </span>
                      </div>
                      {windowEndHour < windowStartHour && (
                        <p
                          className="mb-3 text-xs text-[var(--color-danger)]"
                          data-testid="drive-window-error"
                        >
                          {driveWindowError(windowStartHour, windowEndHour)}
                        </p>
                      )}

                      <div className="space-y-3">
                        {/* Even intervals */}
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input
                            type="radio"
                            name="scheduleMode"
                            checked={scheduleMode === "interval"}
                            onChange={() => setScheduleMode("interval")}
                            className="accent-blue-500"
                          />
                          <div className="flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm text-themed">Every</span>
                              <input
                                type="number"
                                min={1}
                                max={24}
                                value={scheduleInterval}
                                onChange={(e) => setScheduleInterval(parseInt(e.target.value) || 1)}
                                disabled={scheduleMode !== "interval"}
                                className="w-16 bg-[var(--surface-secondary)] border border-themed rounded-lg px-2 py-1 text-sm text-themed text-center focus:outline-none disabled:opacity-40"
                              />
                              <span className="text-sm text-themed">hours, starting at</span>
                              <TimeField
                                value={scheduleStartTime}
                                onChange={setScheduleStartTime}
                                disabled={scheduleMode !== "interval"}
                                ariaLabel="Interval start time"
                                size="sm"
                                className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none disabled:opacity-40"
                              />
                            </div>
                          </div>
                        </label>

                        {/* Custom times */}
                        <label className="flex items-start gap-3 cursor-pointer">
                          <input
                            type="radio"
                            name="scheduleMode"
                            checked={scheduleMode === "custom"}
                            onChange={() => setScheduleMode("custom")}
                            className="accent-blue-500 mt-1"
                          />
                          <div className="flex-1">
                            <span className="text-sm text-themed">Custom times:</span>
                            {scheduleMode === "custom" && (
                              <div className="mt-2 space-y-2">
                                {customTimes.map((time, i) => (
                                  <div key={i} className="flex items-center gap-2">
                                    <span className="text-xs text-themed-dim w-14">Post {i + 1}:</span>
                                    <TimeField
                                      value={time}
                                      onChange={(v) => handleUpdateCustomTime(i, v)}
                                      ariaLabel={`Post ${i + 1} time`}
                                      size="sm"
                                      className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-3 py-1.5 text-sm text-themed focus:outline-none"
                                    />
                                  </div>
                                ))}
                                <p className="text-xs text-themed-dim mt-1">
                                  Based on UGC deal&apos;s {dailyTarget} videos/day target
                                </p>
                                <p className="text-xs text-themed-dim">
                                  Times are in your timezone
                                  {browserTz ? ` (${browserTz})` : ""}.
                                </p>
                              </div>
                            )}
                          </div>
                        </label>
                      </div>
                    </div>

                    {/* Post to accounts */}
                    <div>
                      <h3 className="text-sm font-medium text-themed-muted mb-3">
                        Post to
                      </h3>
                      {driveCampaignAccounts.length === 0 ? (
                        /* ⛳ WHICH RAIL IS EMPTY, AND WHAT TO DO ABOUT IT. The
                           fix differs: a creator connects their own account, but
                           only the Ripple team can add a partner handle, so
                           "Connect accounts" on the boosted rail is a false
                           affordance. Copy comes from the shared control. */
                        <div
                          className="py-4 px-3 text-center border border-dashed border-themed rounded-xl"
                          data-testid="drive-empty-rail"
                        >
                          <p className="text-sm text-themed-dim">
                            {driveCampaignBoosted
                              ? emptyRailNotice(driveRail)
                              : "No connected accounts."}
                          </p>
                          {driveRail === "NORMAL" && (
                            <a
                              href={`/campaigns/${driveCampaignId}`}
                              className="text-xs text-[var(--link)] hover:underline mt-1 inline-block"
                            >
                              Connect accounts
                            </a>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {driveCampaignAccounts
                            .map((acc) => (
                            <label
                              key={acc.id}
                              className={`flex items-center gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                                driveSelectedAccounts.has(acc.id)
                                  ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                                  : "bg-[var(--surface-secondary)] border-themed hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="hidden"
                                checked={driveSelectedAccounts.has(acc.id)}
                                onChange={() => handleToggleDriveAccount(acc.id)}
                              />
                              <div className="w-7 h-7 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                                {acc.platform.toLowerCase() === "instagram" ? (
                                  <Instagram className="w-3.5 h-3.5 text-[var(--link)]" />
                                ) : acc.platform.toLowerCase() === "youtube" ? (
                                  <Youtube className="w-3.5 h-3.5 text-[var(--color-danger)]" />
                                ) : acc.platform.toLowerCase() === "facebook" ? (
                                  <Facebook className="w-3.5 h-3.5 text-[var(--chart-facebook)]" />
                                ) : acc.platform.toLowerCase() === "snapchat" ? (
                                  <SnapchatIcon className="w-3.5 h-3.5 text-themed" />
                                ) : (
                                  <TikTokIcon className="w-3.5 h-3.5 fill-current text-themed" />
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-themed truncate">
                                  {formatHandle(acc.username)}
                                </p>
                                <p className="text-xs text-themed-dim capitalize">
                                  {acc.platform}
                                </p>
                              </div>
                              {driveRail === "BOOSTED" && isFreeBoostedPlatform(acc.platform) && (
                                <span
                                  data-testid="drive-free-badge"
                                  title="No credits"
                                  className="shrink-0 rounded-full border border-[var(--color-success)] px-2 py-0.5 text-caption font-medium text-[var(--color-success)]"
                                >
                                  Free
                                </span>
                              )}
                              {driveSelectedAccounts.has(acc.id) && (
                                <CheckCircle2 className="w-4 h-4 text-[var(--link)] shrink-0" />
                              )}
                            </label>
                          ))}
                        </div>
                      )}
                      {driveCampaignAccounts.some(acc => acc.platform === "SNAPCHAT" && driveSelectedAccounts.has(acc.id)) && (
                        <p
                          role="note"
                          data-testid="drive-snapchat-warning"
                          className="mt-2 rounded-xl border border-[var(--color-warning)] px-4 py-3 text-caption leading-relaxed text-themed"
                        >
                          {SNAPCHAT_WARNING}
                        </p>
                      )}
                      {legacyFacebookSelections.map(account => (
                        <div key={account.id} role="alert" className="mt-2 rounded-lg border border-themed p-3 text-xs text-themed-muted">
                          Legacy Facebook target @{account.username} is not supported for new Boosted posts. Use Instagram crossposting instead.
                          <button type="button" className="ml-2 text-[var(--link)] underline" onClick={() => handleToggleDriveAccount(account.id)}>Remove legacy Facebook selection</button>
                        </div>
                      ))}
                      {driveCampaignAccounts.length > 0 && (
                        /* ⛳ THE COUNT FOLLOWS THE RAIL (owner, 2026-08-31:
                           *"make sure that the count selection for Boosted
                           versus normal is correct on there too"*). ONE daily
                           target is kept — the campaign's — and the number
                           derived from it is computed over the SELECTED rail's
                           accounts, which is what makes it correct without
                           inventing a second stored target nobody asked for. */
                        /* ⚠️ COUNTED OFF `driveAccountIdsToSave`, NOT
                           `driveSelectedAccounts`. The selection set is loaded
                           verbatim from the stored row and can still hold ids
                           for the OTHER rail (or a hard-deleted ghost); the
                           save list is what the panel will actually send. A
                           screenshot of a NORMAL deal whose stored ids were
                           partner handles read "2 selected connected accounts"
                           over two unticked rows — a number describing
                           destinations that will not be posted to, on the very
                           control the owner asked to be made correct. */
                        <p
                          className="text-xs text-themed-dim mt-2"
                          data-testid="drive-rail-post-count"
                        >
                          {dailyTarget} video{dailyTarget === 1 ? "" : "s"}/day
                          to {driveAccountIdsToSave.length} selected{" "}
                          {driveRail === "BOOSTED" ? "partner" : "connected"}{" "}
                          account{driveAccountIdsToSave.length === 1 ? "" : "s"}{" "}
                          — {dailyTarget * driveAccountIdsToSave.length} post
                          {dailyTarget * driveAccountIdsToSave.length === 1
                            ? ""
                            : "s"}{" "}
                          a day.
                        </p>
                      )}
                    </div>

                    {/* TikTok settings — folder-level defaults applied to every
                        TikTok video this folder auto-posts. Only shown when a
                        TikTok account is selected. One config is shared across
                        all selected TikTok accounts (the worker stores it on
                        the watch folder and applies it to each TikTok target). */}
                    {(() => {
                      const ttAccounts = driveCampaignAccounts.filter(
                        (a) =>
                          a.platform === "TIKTOK" &&
                          driveSelectedAccounts.has(a.id),
                      );
                      if (ttAccounts.length === 0 && !driveSwelloMode) return null;
                      const rep = ttAccounts[0] ?? selectedTikTokAccounts[0];
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <TikTokIcon className="w-4 h-4 fill-current text-themed" />
                            <h3 className="text-sm font-medium text-themed-muted">
                              TikTok settings
                            </h3>
                          </div>
                          <p className="text-xs text-themed-dim">
                            These apply to every TikTok video this folder
                            auto-posts
                            {ttAccounts.length > 1
                              ? ` (shared across all ${ttAccounts.length} selected TikTok accounts).`
                              : "."}
                          </p>
                          {driveSwelloMode ? <>
                            <SwelloTikTokSettings accountId={rep?.id ?? "saved-folder"} username={rep?.username ?? "Saved TikTok accounts"} checked={driveSwelloConsent} onChange={checked => { setDriveSwelloConsent(checked); if (!checked) setDriveTikTokSound(""); }} disabled={driveSaving || !driveSwelloAvailable} soundUrl={driveTikTokSound} onSoundUrlChange={setDriveTikTokSound} />
                            {driveBoostedTikTokRequired && !driveSwelloConsent && <p data-testid="drive-boosted-tiktok-required" className="text-xs font-medium text-themed">Required for Boosted posting: TikTok goes out with the account&apos;s own posting settings.</p>}
                            <p className="text-xs text-themed-muted">This optional sound applies to future TikTok videos imported from this folder.</p>
                            {!driveSwelloAvailable && <p role="alert" className="text-xs text-themed-muted">{driveSwelloUnavailableCopy}</p>}
                          </> : <TikTokPostSettings
                            key={rep.id}
                            accountId={rep.id}
                            username={rep.username}
                            settings={driveTiktok}
                            onChange={setDriveTiktok}
                          />}
                        </div>
                      );
                    })()}

                    {/* YouTube settings — folder-level defaults applied to every
                        YouTube video this folder auto-posts. Title is per-video
                        (derived from the filename), so it's hidden; we collect
                        visibility + the COPPA made-for-kids choice (+ category
                        for direct-API accounts). Shown only when a YouTube
                        account is selected. */}
                    {(() => {
                      const ytAccounts = driveCampaignAccounts.filter(
                        (a) =>
                          a.platform === "YOUTUBE" &&
                          driveSelectedAccounts.has(a.id),
                      );
                      if (ytAccounts.length === 0) return null;
                      const rep = ytAccounts[0];
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <Youtube className="w-4 h-4 text-[var(--color-danger)]" />
                            <h3 className="text-sm font-medium text-themed-muted">
                              YouTube settings
                            </h3>
                          </div>
                          <p className="text-xs text-themed-dim">
                            These apply to every YouTube video this folder
                            auto-posts
                            {ytAccounts.length > 1
                              ? ` (shared across all ${ytAccounts.length} selected YouTube accounts).`
                              : "."}{" "}
                            Each video&apos;s title comes from its{" "}
                            {driveRail === "BOOSTED" ? "caption" : "filename"}.
                          </p>
                          <YouTubePostSettings
                            key={rep.id}
                            accountId={rep.id}
                            username={rep.username}
                            settings={driveYoutube}
                            onChange={setDriveYoutube}
                            showTitle={false}
                            showCategory={rep.provider === "YOUTUBE_DIRECT"}
                          />
                          {driveRail === "BOOSTED" && (driveYoutube.privacy !== "public" || driveYoutube.madeForKids !== false) && <p data-testid="drive-boosted-youtube-note" className="text-xs text-themed-muted">Boosted posting needs YouTube set to Public and not made for kids. Until then, YouTube is skipped for this folder.</p>}
                        </div>
                      );
                    })()}

                    {/* Instagram settings — folder-level Trial Reel default
                        applied to every Instagram video this folder auto-posts.
                        Off = normal reels (today's behavior); on = each
                        auto-imported reel publishes as an IG Trial Reel with
                        the chosen graduation strategy (manual: you graduate
                        the trial yourself in the Instagram app; performance:
                        Instagram publishes the trial to everyone after ~24
                        hours if its performance is good). Shown only when an
                        Instagram account is selected. */}
                    {(() => {
                      const igAccounts = driveCampaignAccounts.filter(
                        (a) =>
                          a.platform === "INSTAGRAM" &&
                          driveSelectedAccounts.has(a.id),
                      );
                      if (igAccounts.length === 0 && !driveInstagramIntent) return null;
                      const rep = igAccounts[0];
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <Instagram className="w-4 h-4 text-instagram" />
                            <h3 className="text-sm font-medium text-themed-muted">
                              Instagram settings
                            </h3>
                          </div>
                          <p className="text-xs text-themed-dim">
                            These apply to every Instagram video this folder
                            auto-posts
                            {igAccounts.length > 1
                              ? ` (shared across all ${igAccounts.length} selected Instagram accounts).`
                              : "."}
                          </p>
                          {(driveInstagramIntent || selectedInstagramAccounts.some(account => account.swelloInstagramAvailable === true)) && <SwelloInstagramSettings
                            accountId={rep?.id ?? "saved-folder"}
                            username={rep?.username ?? "Saved Instagram accounts"}
                            value={driveSwelloInstagram}
                            available={driveInstagramAvailable}
                            facebookAvailable={driveFacebookAvailable}
                            defaultFacebook={driveDefaultFacebook}
                            disabled={driveSaving}
                            onChange={value => { setDriveSwelloInstagramChoice(value); setDriveInstagramReconfirmationRequired(false); }}
                            trialReelAvailable={driveTrialReelAvailable}
                            trialReel={driveSwelloTrialReel}
                            onTrialReelChange={value => { setDriveSwelloTrialReel(value); setDriveInstagramReconfirmationRequired(false); }}
                          />}
                          {driveInstagramReconfirmationRequired && <p role="alert" className="text-xs text-themed-muted">Confirm the Boosted Instagram settings again for the selected accounts and folder before saving.</p>}
                          {!driveInstagramIntent &&
                            driveRail !== "BOOSTED" &&
                            rep && <InstagramPostSettings
                            key={rep.id}
                            accountId={rep.id}
                            username={rep.username}
                            settings={driveInstagram}
                            onChange={setDriveInstagram}
                          />}
                        </div>
                      );
                    })()}

                    {/* Action buttons */}
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={handleSaveDriveSettings}
                        isLoading={driveSaving}
                        disabled={!selectedFolderId || driveSelectedAccounts.size === 0 || driveSwelloSaveBlock !== null}
                        aria-disabled={driveSwelloSaveBlock ? true : undefined}
                        aria-describedby={driveSwelloSaveBlock ? "drive-save-blocked-reason" : undefined}
                      >
                        <Save className="w-4 h-4 mr-1.5" />
                        Save Settings
                      </Button>
                      {driveWatch && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={handleTogglePause}
                          isLoading={driveToggling}
                          disabled={resumeBlocked}
                          title={
                            resumeBlocked
                              ? "Save a Drive folder before resuming auto-post."
                              : undefined
                          }
                        >
                          {driveWatch.isActive ? (
                            <>
                              <Pause className="w-4 h-4 mr-1.5" />
                              Pause
                            </>
                          ) : (
                            <>
                              <Play className="w-4 h-4 mr-1.5" />
                              Resume
                            </>
                          )}
                        </Button>
                      )}
                      {driveSwelloSaveBlock && (
                        <p id="drive-save-blocked-reason" data-testid="drive-save-blocked-reason" className="text-xs text-themed-muted">
                          {driveSwelloSaveBlock.reason}
                        </p>
                      )}
                    </div>

                    {/* An always-failing button is worse than an absent one, but
                        a disabled button with no explanation is worse still —
                        the whole reason this bug was unreportable is that
                        nothing on screen said why. */}
                    {resumeBlocked && (
                      <p className="text-xs text-[var(--color-warning)]">
                        Auto-post can&apos;t resume yet: no Drive folder is saved
                        for this UGC deal. Pick a folder above, then press Save
                        Settings.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
      </div>


      {/* ─── Instructions Modal ─────────────────────────────────────────── */}
      <AnimatePresence>
        {showInstructions && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            {/* Overlay */}
            <motion.div
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowInstructions(false)}
            />

            {/* Modal */}
            <motion.div
              className="relative z-10 w-full max-w-lg glass-panel rounded-xl p-5 overlay-shadow"
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: "spring", bounce: 0.3 }}
            >
              {/* Close button */}
              <button
                type="button"
                onClick={() => setShowInstructions(false)}
                className="absolute top-4 right-4 p-1.5 rounded-full bg-[var(--surface-secondary)] text-themed-dim hover:text-themed transition-colors"
              >
                <X className="w-4 h-4" />
              </button>

              <h3 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-[var(--link)]" />
                How Google Drive Auto-Post Works
              </h3>

              <ol className="space-y-3 text-sm text-themed-muted">
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">1</span>
                  <div>
                    <span className="font-medium text-themed">Select a UGC deal</span>
                    {" -- choose which UGC deal to auto-post for"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">2</span>
                  <div>
                    <span className="font-medium text-themed">Connect Google Drive</span>
                    {" -- link your Google account to grant read-only access to your Drive"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">3</span>
                  <div>
                    <span className="font-medium text-themed">Choose a folder</span>
                    {" -- pick the folder where you'll drop your videos"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">4</span>
                  <div>
                    <span className="font-medium text-themed">Set your schedule</span>
                    {" -- choose even intervals (every X hours) or custom times for each daily post"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">5</span>
                  <div>
                    <span className="font-medium text-themed">Select accounts</span>
                    {" -- pick which Instagram/TikTok/YouTube accounts to post to"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">6</span>
                  <div>
                    <span className="font-medium text-themed">Drop videos in the folder</span>
                    {" -- whenever you add a new video, RippleUGC automatically detects it and downloads it. If the file name matches the caption of a planned post in the Auto Poster, the video fills that post. Otherwise it is scheduled as a new post at the next available time slot, using the caption setting you picked"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">7</span>
                  <div>
                    <span className="font-medium text-themed">Review before posting</span>
                    {" -- new videos appear as blocks in the Auto Poster above. Click any block to edit the caption, hashtags, or schedule time before it goes live"}
                  </div>
                </li>
              </ol>

              <div className="mt-5">
                <DriveUploaderInstructions />
              </div>

              <div className="mt-2 p-3 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-xs text-themed-dim">
                New posts use the caption setting you pick above, plus your UGC deal&apos;s default hashtags.
                You can edit any scheduled post before it publishes.
              </div>

              <div className="mt-4 flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowInstructions(false)}
                >
                  Got it
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}

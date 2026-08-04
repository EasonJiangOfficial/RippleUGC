"use client";

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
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
  Info,
  HardDrive,
  Pause,
  Play,
  Save,
  Unlink,
  ListVideo,
  CalendarDays,
  Folders,
  Share2,
  Users,
  Lock,
} from "lucide-react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { DriveUploaderInstructions } from "@/components/posts/DriveUploaderInstructions";
import { DriveReadyFolderField } from "@/components/posts/DriveReadyFolderField";
import { PostCalendar } from "@/components/posts/PostCalendar";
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
import {
  deriveCounterView,
  shouldShowLegacyUploadMeter,
  type UploadLimit,
} from "@/lib/planner/upload-counter";
import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";
import { startCreditTopup } from "@/components/credits/start-topup";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { CreatorEditorRoster } from "@/components/editor/CreatorEditorRoster";
import { CreatorWorkspaceHub } from "@/components/creator/CreatorWorkspaceHub";
import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";
import { AccountsContent } from "@/app/accounts/page";
import { Modal } from "@/components/ui/Modal";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import { isNavUnlocked } from "@/lib/creator/onboarding-roadmap-shared";
import { useSpotlightTarget } from "@/lib/spotlight";

import { TikTokIcon } from "@/components/ui/PlatformIcon";

// ─── Types ───────────────────────────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
  /** Posting provider for this account. "YOUTUBE_DIRECT" is the only one
   *  that honors the YouTube category field; PFM accounts ignore it. */
  provider?: string | null;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  dailyVideos?: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  /** Brand-set required platforms (owner request 2026-07-22). Absent on
   *  stale/cached payloads → treated as no requirement. */
  requiredPlatforms?: string[];
  brandId?: string | null;
  brand?: {
    id: string;
    brandName: string | null;
    name?: string | null;
    // Org sub-type — "COMMUNITY" marks a metrics-only program a creator can
    // view but NOT post to. Drives the planner's postable-campaign filter.
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
}

interface DriveWatchConfig {
  id: string;
  campaignId: string;
  folderId: string;
  folderName: string;
  // ULTRA two-folder flow: RAW = creator uploads, READY = VA-edited; the
  // watcher imports Ultra videos ONLY from READY (?? folderId fallback).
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
        className="w-full bg-black/5 dark:bg-white/5 border border-themed rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all"
      />
      <ChevronDown className={`absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim pointer-events-none transition-transform ${open ? "rotate-180" : ""}`} />
      {open && (
        <div className="absolute z-20 mt-1 w-full max-h-48 overflow-y-auto rounded-xl border border-themed bg-white dark:bg-[var(--background)] shadow-lg">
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
                className={`w-full text-left px-4 py-2.5 text-sm hover:bg-blue-600/10 transition-colors ${
                  f.id === selectedId ? "text-blue-500 font-medium" : "text-themed"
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

// ─── Page ────────────────────────────────────────────────────────────────────

type PlannerTab = "plan" | "calendar" | "campaigns" | "accounts";

function CreatePostPageInner() {
  const toast = useToast();

  // ─── Tab state — URL-driven (?tab=plan|calendar|campaigns|accounts) ────────
  // Deep links like /posts/create?tab=campaigns select the right tab (the old
  // /campaigns and /tools routes redirect here). Unknown/absent → "plan".
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const activeTab: PlannerTab =
    tabParam === "calendar" || tabParam === "campaigns" || tabParam === "accounts"
      ? tabParam
      : "plan";
  const setActiveTab = useCallback(
    (next: PlannerTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // Onboarding-roadmap gate for the Accounts tab — same rule the old Tools
  // hub applied to its Accounts tab (isNavUnlocked("/accounts") = campaign
  // step). Fail-open while the roadmap loads (never flash a false lock).
  const { roadmap } = useCreatorOnboardingRoadmap();
  const accountsUnlocked = isNavUnlocked("/accounts", roadmap?.steps ?? []);

  // ─── Modals: staff roster + posting-source (Drive) ─────────────────────────
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [sourceModalOpen, setSourceModalOpen] = useState(false);

  // ─── Spotlight targets — Getting Started checklist CTAs land here and
  // flash the relevant control (lib/spotlight.ts). ───────────────────────
  const { ref: connectSourceSpotlightRef } =
    useSpotlightTarget<HTMLButtonElement>("connect-posting-source");
  const { ref: campaignTabSpotlightRef } =
    useSpotlightTarget<HTMLButtonElement>("campaign-tab");

  // ─── Plan status state ─────────────────────────────────────────────────────
  const [uploadLimit, setUploadLimit] = useState<UploadLimit | null>(null);
  const [isPro, setIsPro] = useState(false);
  // Hyper Credits gate (lib/credits/plans.ts `isCreditMeteredPlan`, surfaced
  // on `getPlanStatus` as `creditMetered`) — PRO/MAX show the credit balance
  // card instead of the legacy daily-quota pill; LITE/FREE keep the pill.
  const [creditMetered, setCreditMetered] = useState(false);
  // Drives the READY-subfolder field's fail-closed state: an Ultra folder with
  // no READY subfolder has its imports PAUSED (lib/drive/va-working-hours.ts),
  // so the field is forced open with a warning instead of hidden.
  const [isVaManaged, setIsVaManaged] = useState(false);

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.uploads) setUploadLimit(data.uploads);
        setIsPro(data?.isPro || data?.trial?.isTrialing || false);
        setIsVaManaged(data?.isVaManaged ?? false);
        setCreditMetered(Boolean(data?.creditMetered));
      })
      .catch(() => {});
  }, []);

  // ─── OAuth popup tracking ──────────────────────────────────────────────────
  const oauthPendingRef = useRef(false);

  // ─── Campaigns ─────────────────────────────────────────────────────────────
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  // ─── Planner slideout state ────────────────────────────────────────────────
  const [slideoutOpen, setSlideoutOpen] = useState(false);
  const [slideoutCampaignId, setSlideoutCampaignId] = useState("");
  const [slideoutDate, setSlideoutDate] = useState("");
  const [slideoutPostId, setSlideoutPostId] = useState<string | undefined>();
  const [slideoutSlotIndex, setSlideoutSlotIndex] = useState<number>(0);
  const [plannerKey, setPlannerKey] = useState(0);

  // Listen for planner refresh events (e.g., post status changed in slideout)
  useEffect(() => {
    const handler = () => setPlannerKey((k) => k + 1);
    window.addEventListener("ripple:planner-refresh", handler);
    return () => window.removeEventListener("ripple:planner-refresh", handler);
  }, []);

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
  // ULTRA two-folder flow (optional inputs — link or bare id, blank = unset)
  const [readyFolderInput, setReadyFolderInput] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"interval" | "custom">("interval");
  const [scheduleInterval, setScheduleInterval] = useState(3);
  const [scheduleStartTime, setScheduleStartTime] = useState("09:00");
  const [customTimes, setCustomTimes] = useState<string[]>(["09:00", "12:00", "18:00"]);
  const [driveSelectedAccounts, setDriveSelectedAccounts] = useState<Set<string>>(new Set());
  const [autoApprove, setAutoApprove] = useState(true);
  // Folder-level TikTok defaults — one config applied to every auto-scheduled
  // TikTok post from this folder. `disclosureEnabled` is a UI-only mirror of
  // "is either brand flag set" (the DB stores only the two brand booleans).
  const [driveTiktok, setDriveTiktok] = useState<TikTokSettings>(DEFAULT_TIKTOK_SETTINGS);
  // Folder-level YouTube defaults — one config applied to every auto-scheduled
  // YouTube post from this folder (title is per-video, derived from filename).
  const [driveYoutube, setDriveYoutube] = useState<YouTubeSettings>(DEFAULT_YOUTUBE_SETTINGS);
  // Folder-level Instagram Trial Reel default — one config applied to every
  // auto-scheduled Instagram post from this folder. Always valid (toggle off
  // = normal reels), so it never blocks the save button.
  const [driveInstagram, setDriveInstagram] = useState<InstagramSettings>(
    DEFAULT_INSTAGRAM_SETTINGS,
  );
  const [driveSaving, setDriveSaving] = useState(false);
  // In-flight guard for the non-Ultra "Clear READY subfolder" escape hatch.
  const [clearingReady, setClearingReady] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  // Resolved client-side (in an effect) to avoid an SSR/client hydration
  // mismatch — this is the timezone the custom/start times will be saved in.
  const [browserTz, setBrowserTz] = useState("");
  useEffect(() => {
    setBrowserTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);

  // ─── Fetch campaigns ──────────────────────────────────────────────────────
  const fetchCampaigns = useCallback(() => {
    fetch("/api/campaigns")
      .then((res) => {
        if (!res.ok) throw new Error(`Campaigns API error: ${res.status}`);
        return res.json();
      })
      .then((data: Campaign[]) => {
        // Communities (owning brand orgType === COMMUNITY) are metrics-only —
        // you can't post videos "for" a community, so they must never appear in
        // any campaign picker on this post-creation page (incl. the Drive uploader).
        setCampaigns(
          data.filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE),
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  // ─── Drive campaign derived data ──────────────────────────────────────────
  const driveCampaign = campaigns.find((c) => c.id === driveCampaignId);
  // YouTube is excluded from Drive Watch: every YouTube upload requires
  // YouTube needs per-post settings (privacy + an explicit COPPA
  // made-for-kids choice; category for direct accounts). These are now
  // collected as folder-level defaults below (the "YouTube settings" section),
  // so YouTube accounts ARE selectable — the worker applies the folder
  // defaults to each auto-imported video (title derived from the filename).
  const driveCampaignAccounts = (driveCampaign?.connectedAccounts ?? []).filter(
    (a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()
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
  const driveAccountIdsToSave =
    selectableDriveAccountIds.size > 0
      ? Array.from(driveSelectedAccounts).filter((id) =>
          selectableDriveAccountIds.has(id),
        )
      : Array.from(driveSelectedAccounts);
  // Fallback mirrors the Campaign.dailyVideos column default (1), so an
  // unloaded/absent campaign displays the real default rather than a stale 3.
  const dailyTarget = driveCampaign?.dailyVideos ?? 1;

  // ─── Fetch drive watch config when campaign changes ────────────────────────
  useEffect(() => {
    if (!driveCampaignId) {
      setDriveWatch(null);
      return;
    }
    setDriveWatchLoading(true);
    fetch(`/api/campaigns/${driveCampaignId}/drive-watch`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: DriveWatchConfig | null) => {
        setDriveWatch(data);
        if (data) {
          setSelectedFolderId(data.folderId);
          setSelectedFolderName(data.folderName);
          setReadyFolderInput(data.readyFolderId ?? "");
          setShowFolderPicker(!data.folderId);
          setAutoApprove(data.autoApprove);
          setDriveSelectedAccounts(new Set(data.postToAccountIds));
          setDriveTiktok(tiktokSettingsFromWatch(data));
          setDriveYoutube(youtubeSettingsFromWatch(data));
          setDriveInstagram(instagramSettingsFromWatch(data));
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
          setScheduleMode("interval");
          setScheduleInterval(3);
          setDriveTiktok(DEFAULT_TIKTOK_SETTINGS);
          setDriveYoutube(DEFAULT_YOUTUBE_SETTINGS);
          setDriveInstagram(DEFAULT_INSTAGRAM_SETTINGS);
          const validIds = driveCampaignAccounts.map((a) => a.id);
          setDriveSelectedAccounts(new Set(validIds));
        }
      })
      .catch(() => setDriveWatch(null))
      .finally(() => setDriveWatchLoading(false));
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
      const startHour = 9;
      const endHour = 21;
      const step = Math.max(1, Math.floor((endHour - startHour) / dailyTarget));
      const times: string[] = [];
      for (let i = 0; i < dailyTarget; i++) {
        const hour = Math.min(endHour, startHour + i * step);
        times.push(`${String(hour).padStart(2, "0")}:00`);
      }
      return times;
    });
  }, [dailyTarget, driveWatch]);

  // ─── Auto-select all accounts when campaign changes (no existing config) ───
  useEffect(() => {
    if (driveCampaignId && !driveWatch) {
      const validIds = driveCampaignAccounts.map((a) => a.id);
      setDriveSelectedAccounts(new Set(validIds));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveCampaignId]);

  // ─── Listen for OAuth postMessage ──────────────────────────────────────────
  useEffect(() => {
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
              setDriveWatch(data);
              if (data) {
                setDriveTiktok(tiktokSettingsFromWatch(data));
                setDriveYoutube(youtubeSettingsFromWatch(data));
                setDriveInstagram(instagramSettingsFromWatch(data));
              }
              toast.success("Google Drive connected!");
              setShowFolderPicker(true);
              fetchDriveFolders();
            })
            .catch(() => {
              toast.error("Failed to load Drive config after connecting.");
            })
            .finally(() => setDriveWatchLoading(false));
        }
      } else if ((platform === "instagram" || platform === "tiktok") && success) {
        fetchCampaigns();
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
        if (driveCampaignId) {
          fetch(`/api/campaigns/${driveCampaignId}/drive-watch`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data: DriveWatchConfig | null) => {
              if (data) {
                setDriveWatch(data);
                setDriveTiktok(tiktokSettingsFromWatch(data));
                setDriveYoutube(youtubeSettingsFromWatch(data));
                setDriveInstagram(instagramSettingsFromWatch(data));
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
      toast.error("Please select a campaign first.");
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
      if (!res.ok) throw new Error("Failed to disconnect");
      setDriveWatch(null);
      setSelectedFolderId("");
      setSelectedFolderName("");
      setReadyFolderInput("");
      setDriveFolders([]);
      toast.success("Google Drive disconnected.");
    } catch {
      toast.error("Failed to disconnect Google Drive.");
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
  };

  const handleSaveDriveSettings = async () => {
    if (!driveCampaignId) return;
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
    if (hasTikTok && !isTikTokSettingsValid(driveTiktok)) {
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
      if (hasTikTok) {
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
      if (hasInstagram) {
        body.igTrialReelType = driveInstagram.trialReel
          ? driveInstagram.trialReelType
          : null;
      }

      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || "Failed to save settings");
      }

      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      toast.success("Drive auto-post settings saved!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setDriveSaving(false);
    }
  };

  const handleTogglePause = async () => {
    if (!driveCampaignId || !driveWatch) return;
    try {
      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !driveWatch.isActive }),
      });
      if (!res.ok) throw new Error("Failed to update");
      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      toast.success(updated.isActive ? "Auto-post resumed." : "Auto-post paused.");
    } catch {
      toast.error("Failed to update status.");
    }
  };

  // Clear a legacy READY subfolder for a non-Ultra folder. A stale READY
  // silently narrows imports (resolveDriveImportFolderId returns
  // `readyFolderId ?? folderId` for non-Ultra), so this is the escape hatch:
  // persist an explicit null and drop the editable buffer so a later save
  // cannot re-add it. The PATCH loop writes `readyFolderId: null` because it
  // includes every field that is not `undefined`.
  const handleClearReadyFolder = async () => {
    if (!driveCampaignId || !driveWatch) return;
    setClearingReady(true);
    try {
      const res = await fetch(`/api/campaigns/${driveCampaignId}/drive-watch`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ readyFolderId: null }),
      });
      if (!res.ok) throw new Error("Failed to clear");
      const updated = (await res.json()) as DriveWatchConfig;
      setDriveWatch(updated);
      setReadyFolderInput("");
      toast.success("READY subfolder cleared. Importing from the linked folder.");
    } catch {
      toast.error("Failed to clear the READY subfolder.");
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

  // ─── Main render ───────────────────────────────────────────────────────────

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">
            Auto Poster
          </h1>
          <p className="mt-2 text-themed-muted">
            Plan your content calendar and schedule videos across platforms.
          </p>
        </div>

        <div className="shrink-0 flex flex-wrap items-center justify-end gap-3">
        {/* Assign Staff — opens the roster of editors (and VAs, when that
            roster exists) assigned to this creator. Replaces the old inline
            "Your editors" card (CreatorEditorRoster) that sat on the page. */}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setStaffModalOpen(true)}
        >
          <Users className="w-4 h-4 mr-1.5" />
          Assign Staff
        </Button>

        {/* Daily upload counter — LITE/FREE only. A credit-metered creator
            (PRO/MAX) sees the Hyper Credits balance card below the header
            instead; showing both would put two different "how much can I
            post" numbers on the same page. */}
        {shouldShowLegacyUploadMeter(creditMetered, uploadLimit) && (() => {
          const counter = deriveCounterView(uploadLimit);
          return (
            <div className="shrink-0 flex items-center gap-4 bg-black/5 dark:bg-white/5 border border-themed rounded-xl px-5 py-2">
              <span className="text-xs text-themed-muted whitespace-nowrap">Videos today</span>
              {/* Proportional bar only renders for finite plans — an unlimited
                  (ADMIN) plan has no cap, so there's nothing to fill and we must
                  never show it as a maxed-out red bar (no divide-by-Infinity). */}
              {!counter.unlimited && (
                <div className="w-32 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      counter.barColor === "red"
                        ? "bg-red-500"
                        : counter.barColor === "amber"
                          ? "bg-amber-500"
                          : "bg-blue-500"
                    }`}
                    style={{ width: `${counter.barWidthPct ?? 0}%` }}
                  />
                </div>
              )}
              <span className={`text-xs font-semibold tabular-nums whitespace-nowrap ${counter.atOrOverLimit ? "text-red-500" : "text-themed"}`}>
                {counter.label}
              </span>
            </div>
          );
        })()}
        </div>
      </div>

      {/* Hyper Credits balance — owner spec Q6: visible BEFORE composing, not
          only when Schedule is pressed. Auto Poster is where composing
          actually happens, so it's the home. Credit-metered (PRO/MAX) only;
          the card self-gates to nothing for LITE/FREE via its own
          /api/credits/balance fetch, but we still skip mounting it there so a
          LITE creator on this page never pays for that request. */}
      {creditMetered && (
        <CreditBalanceCard
          className="max-w-md"
          onBuyCredits={async () => {
            const res = await startCreditTopup("create");
            if (!res.ok) toast.error(res.error);
          }}
        />
      )}

      {/* Assign Staff modal — the editors roster (read-only; editors/VAs are
          assigned by brand/community leaders, not picked here). No creator-
          facing VA roster API exists yet, so the editors roster is the whole
          list; add a "VAs" section here when one lands. */}
      <Modal
        isOpen={staffModalOpen}
        onClose={() => setStaffModalOpen(false)}
        title="Assign Staff"
        size="xl"
      >
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
          <p className="text-sm text-themed-muted">
            The editors and VAs working with you. Staff are assigned by your
            brand or community leaders — if the list is empty, nobody has been
            assigned to you yet.
          </p>
          <CreatorEditorRoster />
        </div>
      </Modal>

      {/* Roadmap + to-dos/weekly-goals hub — moved here from the Analytics
          page (owner directive): the Auto Poster is the creator home, so the
          onboarding/working surface lives where creators land. The hub is
          fully self-gating (focus mode, org/creator hide prefs). */}
      <CreatorWorkspaceHub />

      {/* ─── Tab Switcher (sticky) — Connect posting source shares the row ── */}
      <div className="sticky top-0 z-10 -mx-2 px-2 py-2 backdrop-blur-md bg-[var(--background)]/70 border-b border-themed flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 surface-secondary border border-themed rounded-xl p-1 w-fit">
          {([
            { key: "plan" as const, label: "Plan", icon: ListVideo },
            { key: "calendar" as const, label: "Calendar", icon: CalendarDays },
            { key: "campaigns" as const, label: "Campaigns", icon: Folders },
            { key: "accounts" as const, label: "Accounts", icon: Share2 },
          ]).map(({ key, label, icon: Icon }) => {
            const isActive = activeTab === key;
            return (
              <button
                key={key}
                ref={key === "campaigns" ? campaignTabSpotlightRef : undefined}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  isActive
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                }`}
                aria-pressed={isActive}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            );
          })}
        </div>
        {activeTab === "plan" && (
          <Button
            ref={connectSourceSpotlightRef}
            type="button"
            variant="primary"
            size="sm"
            onClick={() => setSourceModalOpen(true)}
          >
            <HardDrive className="w-4 h-4 mr-1.5" />
            Connect posting source
          </Button>
        )}
      </div>

      {activeTab === "calendar" ? (
        <PostCalendar />
      ) : activeTab === "campaigns" ? (
        /* ─── Campaigns tab — the full campaigns page content (the old
           /campaigns route redirects here; /campaigns/join, /campaigns/new
           and /campaigns/[id] stay separate routes). ─── */
        <CampaignsPageContent />
      ) : activeTab === "accounts" ? (
        /* ─── Accounts tab — the accounts-management surface (formerly on the
           Tools hub; /tools redirects here). The standalone /accounts route
           stays untouched — it is the OAuth-callback redirect target. Gated by
           the same onboarding rule the Tools hub applied. ─── */
        accountsUnlocked ? (
          <AccountsContent />
        ) : (
          <div className="rounded-2xl surface-card p-8 text-center">
            <Lock className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
            <h3 className="text-sm font-semibold text-themed">
              Connect accounts after your campaign
            </h3>
            <p className="mt-2 text-sm text-themed-muted">
              Set up a campaign first, then link Instagram, TikTok, or YouTube
              here.
            </p>
            <Link
              href={roadmap?.nextStep?.href ?? "/posts/create?tab=campaigns"}
              className="mt-4 inline-flex text-sm font-medium text-[var(--color-primary)] hover:opacity-80"
            >
              {roadmap?.nextStep?.title ?? "Continue setup"} →
            </Link>
          </div>
        )
      ) : (
        <>
      {/* Connect posting source lives in the sticky tab row above (owner
          directive); the Google Drive Auto-Post hero opens in the modal
          below. */}
      <Modal
        isOpen={sourceModalOpen}
        onClose={() => setSourceModalOpen(false)}
        size="3xl"
        title="Google Drive Auto-Post"
      >
        <div className="max-h-[70vh] overflow-y-auto pr-1">
      {/* ─── Google Drive Auto-Post — the modal IS the surface (owner
          directive): no inner Card chrome, the Modal header owns the
          title/close; a compact subtitle row replaces the old hero block.
          Pro only. ─── */}
      <div className={!isPro ? "pointer-events-none grayscale opacity-50" : ""}>
        <div>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <p className="text-sm text-themed-muted">
                Drop videos into a Drive folder and Ripple schedules and posts
                them for you — hands-free.
              </p>
              <button
                type="button"
                onClick={() => setShowInstructions(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed bg-black/5 dark:bg-white/5 border border-themed hover:bg-black/10 dark:hover:bg-white/10 transition-all shrink-0"
              >
                <Info className="w-3.5 h-3.5" />
                How it works
              </button>
            </div>

            {/* Campaign selector */}
            <div className="mb-5">
              <label className="block text-sm font-medium text-themed-muted mb-2">
                Campaign
              </label>
              {campaigns.length === 0 ? (
                <p className="text-sm text-themed-muted bg-black/5 dark:bg-white/5 p-4 rounded-xl border border-themed">
                  No campaigns found.{" "}
                  <a href="/campaigns" className="text-blue-500 hover:text-blue-400">
                    Create one first
                  </a>
                </p>
              ) : (
                <div className="relative">
                  <select
                    value={driveCampaignId}
                    onChange={(e) => setDriveCampaignId(e.target.value)}
                    className="w-full appearance-none bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all"
                  >
                    <option value="" className="bg-white dark:bg-zinc-900 text-gray-900 dark:text-white">
                      Select a campaign...
                    </option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id} className="bg-white dark:bg-zinc-900 text-gray-900 dark:text-white">
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim pointer-events-none" />
                </div>
              )}
            </div>

            {/* Drive folder section (only when campaign selected) */}
            {driveCampaignId && (
              <div className="space-y-5">
                {/* Drive Folder Card */}
                <div className="rounded-xl border border-themed bg-black/5 dark:bg-white/5 p-4">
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
                              {driveWatch.isActive ? (
                                <span className="text-emerald-500 dark:text-emerald-400">Watching</span>
                              ) : (
                                <span className="text-amber-400">Paused</span>
                              )}
                              {" -- last sync "}
                              {getTimeSinceLastSync()}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => { setShowFolderPicker(true); fetchDriveFolders(); }}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed bg-black/5 dark:bg-white/5 border border-themed hover:bg-black/10 dark:hover:bg-white/10 transition-all"
                          >
                            Change
                          </button>
                          <button
                            type="button"
                            onClick={handleDisconnect}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium text-red-400 hover:text-red-300 bg-red-500/5 border border-red-500/20 hover:bg-red-500/10 transition-all"
                          >
                            <Unlink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Folder picker (shown when Change is clicked) */}
                      {showFolderPicker && (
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
                                    const existing = driveFolders.find((f) => f.id === folderId);
                                    setSelectedFolderId(folderId);
                                    setSelectedFolderName(existing?.name ?? `Folder (${folderId.slice(0, 8)}...)`);
                                    setShowFolderPicker(false);
                                    toast.success("Folder linked!");
                                  }
                                }}
                                placeholder="https://drive.google.com/drive/folders/..."
                                className="mt-2 w-full bg-black/5 dark:bg-white/5 border border-themed rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all"
                              />
                            </>
                          )}
                        </div>
                      )}

                      {/* READY subfolder is offered to Ultra only (no non-Ultra
                          use case). Ultra: collapsed summary + Change when set,
                          or a forced input + paused-imports warning when unset
                          (fail-closed). Non-Ultra: nothing, unless a legacy
                          value exists, in which case a read-only line + Clear
                          escape hatch. Keyed by campaign so the reveal resets
                          when switching folders. */}
                      <DriveReadyFolderField
                        key={driveCampaignId}
                        isVaManaged={isVaManaged}
                        readyFolderId={driveWatch?.readyFolderId ?? null}
                        readyFolderName={driveWatch?.readyFolderName ?? null}
                        value={readyFolderInput}
                        onChange={setReadyFolderInput}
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

                {/* Schedule Settings */}
                {driveWatch?.driveConnected && (
                  <>
                    <div className="rounded-xl border border-themed bg-black/5 dark:bg-white/5 p-4">
                      <h3 className="text-sm font-medium text-themed-muted mb-3 flex items-center gap-2">
                        <Clock className="w-4 h-4" />
                        Schedule Settings
                      </h3>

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
                                className="w-16 bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-2 py-1 text-sm text-themed text-center focus:outline-none disabled:opacity-40"
                              />
                              <span className="text-sm text-themed">hours, starting at</span>
                              <input
                                type="time"
                                value={scheduleStartTime}
                                onChange={(e) => setScheduleStartTime(e.target.value)}
                                disabled={scheduleMode !== "interval"}
                                className="bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none disabled:opacity-40"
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
                                    <input
                                      type="time"
                                      value={time}
                                      onChange={(e) => handleUpdateCustomTime(i, e.target.value)}
                                      className="bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-3 py-1.5 text-sm text-themed focus:outline-none"
                                    />
                                  </div>
                                ))}
                                <p className="text-xs text-themed-dim mt-1">
                                  Based on campaign&apos;s {dailyTarget} videos/day target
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
                        <div className="py-4 text-center border border-dashed border-themed rounded-xl">
                          <p className="text-sm text-themed-dim">No connected accounts.</p>
                          <a
                            href={`/campaigns/${driveCampaignId}`}
                            className="text-xs text-blue-500 hover:text-blue-400 mt-1 inline-block"
                          >
                            Connect accounts
                          </a>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {driveCampaignAccounts
                            .map((acc) => (
                            <label
                              key={acc.id}
                              className={`flex items-center gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                                driveSelectedAccounts.has(acc.id)
                                  ? "bg-blue-600/20 border-blue-600/40"
                                  : "bg-black/5 dark:bg-white/5 border-themed hover:border-black/20 dark:hover:border-white/20 hover:bg-black/10 dark:hover:bg-white/10"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="hidden"
                                checked={driveSelectedAccounts.has(acc.id)}
                                onChange={() => handleToggleDriveAccount(acc.id)}
                              />
                              <div className="w-7 h-7 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0">
                                {acc.platform.toLowerCase() === "instagram" ? (
                                  <Instagram className="w-3.5 h-3.5 text-blue-400" />
                                ) : acc.platform.toLowerCase() === "youtube" ? (
                                  <Youtube className="w-3.5 h-3.5 text-red-500" />
                                ) : acc.platform.toLowerCase() === "facebook" ? (
                                  <Facebook className="w-3.5 h-3.5 text-[var(--chart-facebook)]" />
                                ) : (
                                  <TikTokIcon className="w-3.5 h-3.5 fill-white" />
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-themed truncate">
                                  @{acc.username}
                                </p>
                                <p className="text-xs text-themed-dim capitalize">
                                  {acc.platform}
                                </p>
                              </div>
                              {driveSelectedAccounts.has(acc.id) && (
                                <CheckCircle2 className="w-4 h-4 text-blue-500 shrink-0" />
                              )}
                            </label>
                          ))}
                        </div>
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
                      if (ttAccounts.length === 0) return null;
                      const rep = ttAccounts[0];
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
                          <TikTokPostSettings
                            key={rep.id}
                            accountId={rep.id}
                            username={rep.username}
                            settings={driveTiktok}
                            onChange={setDriveTiktok}
                          />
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
                            <Youtube className="w-4 h-4 text-red-500" />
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
                            Each video&apos;s title comes from its filename.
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
                      if (igAccounts.length === 0) return null;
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
                          <InstagramPostSettings
                            key={rep.id}
                            accountId={rep.id}
                            username={rep.username}
                            settings={driveInstagram}
                            onChange={setDriveInstagram}
                          />
                        </div>
                      );
                    })()}

                    {/* Action buttons */}
                    <div className="flex items-center gap-3 pt-2">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={handleSaveDriveSettings}
                        isLoading={driveSaving}
                        disabled={!selectedFolderId || driveSelectedAccounts.size === 0}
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
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
      </div>
        </div>
      </Modal>

      {/* Planner cluster — manual post planner is always available.
          (The stats+graph card (PerformanceGraph) and the inline "Your
          editors" card (CreatorEditorRoster) were removed from the page flow
          per owner directive — the roster now lives in the Assign Staff
          modal in the header.) */}
      <>
      {/* ─── Auto Poster table (Notion-style database table) ────────────── */}
      <div data-tutorial="post-planner">
        <PostPlannerTable
          refreshKey={plannerKey}
          onRowClick={(campaignId, date, postId, slotIndex) => {
            setSlideoutCampaignId(campaignId);
            setSlideoutDate(date);
            setSlideoutPostId(postId);
            setSlideoutSlotIndex(slotIndex ?? 0);
            setSlideoutOpen(true);
          }}
        />
      </div>

      {/* Planner Slideout */}
      {slideoutOpen && (() => {
        const campaign = slideoutCampaignId
          ? campaigns.find((c) => c.id === slideoutCampaignId)
          : null;
        return (
          <PlannerSlideout
            open={slideoutOpen}
            onClose={() => {
              setSlideoutOpen(false);
              // Bump plannerKey so the table refetches in case a post was
              // edited but the user dismissed instead of saving (the
              // ripple:planner-refresh event fires only on explicit changes).
              setPlannerKey((k) => k + 1);
            }}
            campaignId={campaign?.id ?? ""}
            campaignName={campaign?.name ?? ""}
            campaignColor={campaign?.color ?? "#6366f1"}
            campaignDefaultHashtags={campaign?.defaultHashtags ?? undefined}
            campaignAccounts={(campaign?.connectedAccounts ?? []).map((a) => ({
              id: a.id,
              platform: a.platform,
              username: a.username,
              tokenExpiresAt: a.tokenExpiresAt,
              provider: a.provider ?? null,
            }))}
            campaigns={campaigns.map((c) => ({
              id: c.id,
              name: c.name,
              color: c.color ?? "#6366f1",
              defaultHashtags: c.defaultHashtags ?? undefined,
              connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
                id: a.id,
                platform: a.platform,
                username: a.username,
                tokenExpiresAt: a.tokenExpiresAt,
                provider: a.provider ?? null,
              })),
              brandId: c.brandId ?? null,
              brandName: c.brand?.brandName ?? c.brand?.name ?? null,
              // Forward the owning brand's orgType so the slideout can filter
              // out COMMUNITY programs (metrics-only, not postable) from the
              // "Campaign" picker.
              brand: c.brand ? { orgType: c.brand.orgType ?? null } : null,
              // Required platforms (owner request 2026-07-22) — forces on the
              // matching destination checkboxes in the slideout.
              requiredPlatforms: c.requiredPlatforms ?? [],
            }))}
            prefillDate={slideoutDate}
            existingPostId={slideoutPostId}
            slotIndex={slideoutSlotIndex}
            onPostCreated={() => {
              setSlideoutOpen(false);
              setPlannerKey((k) => k + 1);
            }}
            onPostUpdated={() => {
              setPlannerKey((k) => k + 1);
            }}
          />
        );
      })()}
        </>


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
              className="relative z-10 w-full max-w-lg glass-panel rounded-2xl p-6 shadow-2xl"
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: "spring", bounce: 0.3 }}
            >
              {/* Close button */}
              <button
                type="button"
                onClick={() => setShowInstructions(false)}
                className="absolute top-4 right-4 p-1.5 rounded-full bg-black/5 dark:bg-white/5 text-themed-dim hover:text-themed transition-colors"
              >
                <X className="w-4 h-4" />
              </button>

              <h3 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-blue-500" />
                How Google Drive Auto-Post Works
              </h3>

              <ol className="space-y-3 text-sm text-themed-muted">
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">1</span>
                  <div>
                    <span className="font-medium text-themed">Select a campaign</span>
                    {" -- choose which campaign to auto-post for"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">2</span>
                  <div>
                    <span className="font-medium text-themed">Connect Google Drive</span>
                    {" -- link your Google account to grant read-only access to your Drive"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">3</span>
                  <div>
                    <span className="font-medium text-themed">Choose a folder</span>
                    {" -- pick the folder where you'll drop your videos"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">4</span>
                  <div>
                    <span className="font-medium text-themed">Set your schedule</span>
                    {" -- choose even intervals (every X hours) or custom times for each daily post"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">5</span>
                  <div>
                    <span className="font-medium text-themed">Select accounts</span>
                    {" -- pick which Instagram/TikTok/YouTube accounts to post to"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">6</span>
                  <div>
                    <span className="font-medium text-themed">Drop videos in the folder</span>
                    {" -- whenever you add a new video, RippleUGC automatically detects it and downloads it. If the file name matches the caption of a planned post in the Auto Poster, the video fills that post. Otherwise it is scheduled as a new post at the next available time slot, with the file name as the caption"}
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">7</span>
                  <div>
                    <span className="font-medium text-themed">Review before posting</span>
                    {" -- new videos appear as blocks in the Auto Poster above. Click any block to edit the caption, hashtags, or schedule time before it goes live"}
                  </div>
                </li>
              </ol>

              <div className="mt-5">
                <DriveUploaderInstructions />
              </div>

              <div className="mt-2 p-3 rounded-xl bg-blue-600/5 border border-blue-600/10 text-xs text-themed-dim">
                New posts get the file&apos;s name as the caption along with your campaign&apos;s default hashtags.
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
        </>
      )}
    </div>
  );
}

/**
 * Default export wraps the page in Suspense: the inner component reads
 * useSearchParams() for the ?tab deep links, which Next requires under a
 * Suspense boundary for prerendering (same pattern the old Tools page used).
 */
export default function CreatePostPage() {
  return (
    <Suspense
      fallback={
        <div className="relative flex h-[50vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      }
    >
      <CreatePostPageInner />
    </Suspense>
  );
}

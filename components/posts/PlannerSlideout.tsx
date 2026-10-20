"use client";

import { useState, useEffect, useRef } from "react";
import { SnapchatIcon } from "@/components/ui/PlatformIcon";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { ProviderScheduleTimes, ProviderTimeChangeNotice, ScheduleTimingInfo, providerScheduleLabel } from "@/components/posts/ProviderScheduleTimes";
import { usePostDetailRefresh } from "./usePostDetailRefresh";
import dynamic from "next/dynamic";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { ReferenceVideoViewer } from "@/components/posts/ReferenceVideoViewer";
import {
  type ReferenceVideoSnapshot,
  type ReferenceVideoType,
  initialReferenceFromPost,
} from "@/lib/planner/reference-video";
import { getPlatformPostUrl, formatHandle } from "@/lib/platform-display";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";
import { Badge } from "@/components/ui/Badge";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { StatCard } from "@/components/ui/StatCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/shadcn/select";
import { Toggle } from "@/components/ui/Toggle";
import { approvalToggleOffLockReason } from "@/lib/review-link/decision-record";
import { useToast } from "@/lib/toast-context";
import { accountsUpdatedToast } from "@/components/posts/credits-adjustment-toast";
import { previewsFacebookCrosspost } from "@/components/posts/composer/batch-post-settings";
import { VideoCoverPicker } from "@/components/posts/VideoCoverPicker";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { safeJson } from "@/lib/safe-json";
import { isSwelloEditUnconfirmed, SWELLO_EDIT_UNCONFIRMED, SWELLO_EDIT_LOCKED } from "@/lib/swello/edit-response";
import { boostedSaveNotice, heldApproval, WaitingForApprovalChip, type HeldApproval } from "@/components/posts/SwelloSubmissionStatus";
import { summarizePostLogMessage } from "@/lib/posts/failure-summary";
import {
  UploadCloud,
  X,
  Video as VideoIcon,
  Instagram,
  Youtube,
  Facebook,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Hash,
  Clock,
  Link,
  MessageSquare,
  Eye,
  Heart,
  MessageCircle,
  DollarSign,
  CalendarDays,
  Trash2,
  ExternalLink,
  RotateCcw,
  Plus,
  Info,
  Sparkles,
  ChevronDown,
} from "lucide-react";
import { StatusPicker } from "@/components/posts/StatusPicker";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { coerceCreativePhase, type CreativePhase } from "@/lib/planner/creative-phase";
import {
  ATTACH_VIDEO_LABEL,
  CAPTION_DRIVE_MATCH_HINT,
  MANUAL_FILL_HINT,
} from "@/lib/planner/drive-fill";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import {
  PostingPausedNote,
  usePostingPaused,
} from "@/components/PostingPausedGate";
import { PostEditorContact } from "@/components/editing/AssignedEditorContact";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { FINAL_VIDEO_AREA_TITLE } from "@/lib/editor/send-clips-copy";
import { formatContextFor } from "@/lib/planner/format-context";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import { useRouter } from "next/navigation";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { BoostedSlotHint } from "@/components/posts/BoostedSlotHint";
import {
  TikTokPostSettings,
  TikTokDisclaimer,
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
  type TikTokSettings,
  type TikTokPrivacyLevel,
} from "@/components/posts/TikTokPostSettings";
import { TikTokPreviewCard } from "@/components/posts/TikTokPreviewCard";
import { ReviewLinkShare } from "@/components/posts/ReviewLinkShare";
import { BoostedMark, BoostedRailNote } from "@/components/posts/BoostedMark";
import {
  PostRailChoice,
  emptyRailNotice,
  noAccountsSelectedNotice,
  railSwitchNotice,
} from "@/components/posts/PostRailChoice";
import { accountMatchesRail } from "@/lib/connected-account/rails";
import { selectablePlatform } from "@/lib/connected-account/selectable-platform";
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";
import { SNAPCHAT_WARNING } from "@/components/posts/snapchat-warning";
import type { PostRail } from "@/lib/credits/premium-post-cost";
import {
  BOOSTED_MIN_LEAD_MINUTES,
  boostedFreezeLockReason,
  HELD_BOOSTED_MIN_LEAD_MINUTES,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import {
  CAMPAIGN_FULFILMENT,
  isPartnerRailCampaign,
} from "@/lib/plan/boosted-campaigns";
import {
  PremiumPostCostNote,
  PremiumPostCostSuffix,
} from "@/components/credits/ActionCostNote";
// Editing moved INTO this slideout on 2026-08-08 (owner). Everything about it
// — transport, state, pixels — is behind this one component.
import { PostEditRequestSection } from "@/components/posts/PostEditRequestSection";
import { ReviewOutcomePanel } from "@/components/posts/ReviewOutcomePanel";
import type { ReviewLinkSurface } from "@/lib/review-link/types";
import { SetDefaultHashtagsPrompt } from "@/components/posts/SetDefaultHashtagsPrompt";
import {
  YouTubePostSettings,
  DEFAULT_YOUTUBE_SETTINGS,
  isYouTubeSettingsValid,
  type YouTubeSettings,
} from "@/components/posts/YouTubePostSettings";
import {
  InstagramPostSettings,
  DEFAULT_INSTAGRAM_SETTINGS,
  shouldShowInstagramSettings,
  type InstagramSettings,
  type IgTrialReelType,
} from "@/components/posts/InstagramPostSettings";
import { YOUTUBE_ENABLED } from "@/lib/feature-flags";
import { SwelloInstagramSettings } from "@/components/posts/SwelloInstagramSettings";
// Communities (brand orgType === "COMMUNITY") are metrics-only — a creator
// can view them but cannot post into them, so they're excluded from the
// postable "Campaign" picker. The helper imports the COMMUNITY discriminator
// from the client-safe constants leaf (NOT the @/lib/community barrel).
import { excludeCommunityCampaigns } from "@/lib/campaign-categories";
import { useSession } from "next-auth/react";
import { format } from "date-fns";
import { parseDatetimeLocal } from "@/lib/calendar-grid";
import { timeAgo } from "@/lib/relative-time";
import {
  usePlannerDraft,
  buildContextKey,
  readPlannerDraftSync,
} from "@/lib/hooks/usePlannerDraft";
import { usePlannerServerDraft } from "@/lib/hooks/usePlannerServerDraft";
import { SwelloTikTokSettings } from "@/components/posts/SwelloTikTokSettings";
import { manualTikTokSettingsSchema, tikTokSoundUrlSchema } from "@/lib/swello/tiktok-sound-settings";
import { SwelloYouTubeSettings } from "@/components/posts/SwelloYouTubeSettings";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import {
  approveSpendsCreditsCopy,
  premiumApproveCredits,
} from "@/lib/plan/premium-rail";

// ─── Types ──────────────────────────────────────────────────────────────────

interface CampaignAccountInfo {
  /** Required so a page map that drops it fails tsc (the root cause of the
   *  slideout showing Facebook off while the UGC deal had it on). */
  boostedFacebookCrosspost: boolean | null;
  swelloTikTokDefaultsAvailable?: boolean;
  swelloYouTubeDefaultsAvailable?: boolean;
  swelloInstagramAvailable?: boolean;
  swelloFacebookCrosspostAvailable?: boolean;
  swelloTrialReelAvailable?: boolean;
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
  /** Posting provider for this account. Only "YOUTUBE_DIRECT" (reviewer /
   *  direct path) honors the YouTube category field; PFM users ignore it,
   *  so the category selector is hidden for them. */
  provider?: string | null;
}

interface CampaignOption {
  id: string;
  name: string;
  color: string;
  defaultHashtags?: string;
  connectedAccounts: CampaignAccountInfo[];
  /** Set when this campaign belongs to a brand program. */
  brandId?: string | null;
  /** Human-friendly brand label used for badges. */
  brandName?: string | null;
  /**
   * Owning brand's org sub-type. "COMMUNITY" marks a metrics-only program the
   * creator can view but NOT post to — such campaigns are filtered out of the
   * postable "Campaign" picker below. Absent/`null` brand = own or partnered
   * brand campaign (both postable).
   */
  brand?: { orgType?: "BRAND" | "COMMUNITY" | null } | null;
  /** Brand-set required platforms (owner request 2026-07-22). Absent on
   *  stale/cached payloads → treated as no requirement. */
  requiredPlatforms?: string[];
  /**
   * ⛳ IS THIS A BOOSTED CAMPAIGN? The rail belongs to the campaign, not the
   * post. Absent/stale payload ⇒ treated as NOT boosted.
   */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /** ⛳ OWNER 2026-10-19: `false` when the plan no longer covers Boosted posting here. */
  boostedPostingCovered?: boolean | null;
  /** Why it is uncovered: the plan, or an unpaid monthly charge. */
  boostedPostingUncoveredReason?: "PLAN" | "UNPAID" | null;
  /**
   * Set when the creator picked Boosted but the partner call has not happened,
   * so `fulfilment` is still NORMAL and no charge has been made.
   *
   * ⛳ WITHOUT IT THE PICKER LIES. Owner, 2026-08-27: *"on the right of the row
   * of boosted deals it should have the boosted tab"* — a pending deal showed
   * no mark, because every surface tested `fulfilment === "BOOSTED"` on its
   * own. Read through `isPartnerRailCampaign`, never re-spelled locally; this
   * is the fourth surface to have needed it.
   */
  // ⛔ `boostRequestedAt` WAS DECLARED HERE AND WAS REMOVED 2026-08-31.
  // Nothing displays a pending boost any more (owner: *"what is pending
  // boost ... that shoudlnt be a thing"*); `isPartnerRailCampaign` reads
  // `fulfilment` alone. Re-declaring it here is how the false "Boosted"
  // badge comes back. Guarded by __tests__/boosted-label-reads-fulfilment.test.ts.
}

/**
 * Small info icon next to the Caption label: tells Drive auto-uploader users
 * that naming a video file to match this caption fills this planned post
 * (TITLE-to-CAPTION matching in the Drive ingest). Tooltip shows on hover AND
 * keyboard focus; the title/aria-label cover assistive tech.
 */
function CaptionDriveHint() {
  return (
    <span
      tabIndex={0}
      data-testid="caption-drive-hint"
      className="relative group inline-flex items-center text-themed-dim hover:text-themed focus:text-themed outline-none cursor-help"
      title={CAPTION_DRIVE_MATCH_HINT}
      aria-label={CAPTION_DRIVE_MATCH_HINT}
    >
      <Info className="w-3 h-3" />
      <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2.5 rounded-md border border-themed bg-[var(--glass-bg)] text-themed-body text-[11px] leading-relaxed opacity-0 group-hover:opacity-100 group-focus:opacity-100 pointer-events-none transition-opacity z-30 overlay-shadow">
        {CAPTION_DRIVE_MATCH_HINT}
      </span>
    </span>
  );
}

// The reference-video picker (inspiration grid + paste-a-link) is heavy and
// only opens on demand — load it lazily, same as the planner table's cell.
const InspirationPickerPanel = dynamic(
  () =>
    import("@/components/posts/InspirationPickerPanel").then(
      (m) => m.InspirationPickerPanel,
    ),
);

interface PlannerSlideoutProps {
  open: boolean;
  onClose: () => void;
  /** Pre-selected campaign ID. Empty string = let user pick. */
  campaignId: string;
  campaignName: string;
  campaignColor: string;
  campaignDefaultHashtags?: string;
  campaignAccounts: CampaignAccountInfo[];
  /** All campaigns — needed when campaignId is empty so user can pick */
  campaigns?: CampaignOption[];
  prefillDate: string;
  existingPostId?: string;
  /** Slot index within the day — used to key drafts separately for each block */
  slotIndex?: number;
  onPostCreated: () => void;
  /** Called after editing an existing post (caption, accounts, time). Refreshes planner without closing slideout. */
  onPostUpdated?: () => void;
}

interface TargetMetrics {
  viewCount: number;
  likeCount: number;
  commentCount: number;
  mediaUrl: string | null;
  /** Canonical post URL captured at sync time (PlatformPost.permalinkUrl).
   *  Preferred over URL construction — see lib/platform-display (B3).
   *  Optional so older cached payloads still typecheck. */
  permalinkUrl?: string | null;
}

interface ExistingPost {
  id: string;
  description: string | null;
  script: string | null;
  hashtags: string | null;
  status: string;
  rejectionReason: string | null;
  /**
   * Reviewer feedback, ORTHOGONAL to the decision (ScheduledPost.reviewFeedback
   * — returned by GET /api/posts/[id] via the `...post` spread). Unlike
   * `rejectionReason` this is present on an APPROVAL too. Optional so older
   * cached payloads still typecheck.
   */
  reviewFeedback?: string | null;
  /**
   * Decision PROVENANCE. Read ONLY through
   * `lib/review-link/decision-record.ts` — these two columns are what make the
   * "Accepted" tag a recorded fact rather than a guess from `status` (#1173).
   */
  reviewDecidedVia?: string | null;
  reviewDecidedAt?: string | null;
  /**
   * WHICH video that decision was about (`ScheduledPost.reviewDecidedVideoId`).
   * Read ONLY through `lib/review-link/resubmit-gate.ts`, the same predicate
   * `PATCH /api/posts/[id]` enforces — this is what makes "resubmit requires a
   * new cut" one rule instead of two that drift.
   */
  reviewDecidedVideoId?: string | null;
  /** Raw column alongside the joined `video` below; either may be present. */
  videoId?: string | null;
  /** Latest decided ApprovalRecord (who/when), when one exists. */
  approvalDecision?: {
    status: string;
    decidedByName: string | null;
    decidedAt: string | null;
  } | null;
  /** True only for a genuine brand-sponsored post — drives the attribution. */
  isBrandSponsored?: boolean;
  scheduledAt: string;
  publishTransport?: string | null;
  createdAt: string;
  /** True only when warmup jobs were actually enqueued for this post. */
  warmupScheduled: boolean;
  creativePhase?: string;
  editorState?: string;
  footageApprovedAt?: string | null;
  /** Named editor job clocks (lib/posts/editor-hold.ts); the column is a label. */
  editClaimDueAt?: string | null;
  editDeliveryDueAt?: string | null;
  /** GET /api/posts/[id]: a paid pool request is AVAILABLE or CLAIMED. */
  openPaidEditRequest?: boolean;
  video: { id: string; filename: string; sizeBytes: string; mimeType: string } | null;
  videoUrl: string | null;
  /** The editor's delivered cut (ScheduledPost.editedVideoId) — never `video`. */
  editedVideo?: { id: string; filename: string } | null;
  editedVideoUrl?: string | null;
  /**
   * `brandId` decides whether a BRAND owns approval on this post's campaign —
   * the same rule the compose form applies via the `campaigns` prop. Taken from
   * the POST's own campaign (GET /api/posts/[id] selects and returns it) rather
   * than looked up in the campaigns list, because the slide-out is frequently
   * mounted without that list. Optional so older cached payloads still typecheck.
   */
  campaign: {
    id: string;
    name: string;
    color: string;
    brandId?: string | null;
  } | null;
  /**
   * The creator's own per-post pre-publish hold, as PERSISTED. Drives both the
   * `selfHeld` release control and the toggle below — never the compose form's
   * default-ON state, which is about a post that does not exist yet.
   */
  creatorRequireApproval?: boolean | null;
  /** Server-derived readiness, including outstanding paid editor jobs. */
  approvalReady?: boolean;
  /** True when self-approve will debit boosted credits. */
  premiumRail?: boolean;
  /**
   * GET /api/posts/[id], held Boosted post at Swello only (spec §2.3): the
   * instant approval stops being possible, and whether the post was already
   * taken off the schedule for want of one.
   */
  approvalDeadline?: string | null;
  approvalTooLate?: boolean;
  targets: Array<{
    swelloUseAccountDefaults?: boolean | null;
    tiktokSoundUrl?: string | null;
    igFacebookCrosspost?: boolean | null;
    swelloTrialReel?: boolean | null;
    youtubeTitle?: string | null;
    id: string;
    remoteScheduledFor?: string | null;
    providerStatus?: string | null;
    providerPermalink?: string | null;
    status: string;
    publishedAt: string | null;
    viewCount: number | null;
    // External platform post id — GET /api/posts/[id] returns it via `...t`
    // (raw PostTarget column). Set once the target is published; drives the
    // click-through link to the live post on its platform.
    platformPostId: string | null;
    connectedAccount: { id: string; platform: string; username: string };
    metrics: TargetMetrics | null;
    facebookAnalytics?: {
      viewCount: number | null;
      likeCount: number | null;
      commentCount: number | null;
      permalinkUrl: string | null;
    } | null;
    // Per-target TikTok compliance settings — GET /api/posts/[id] returns
    // these via `...t` (raw PostTarget columns). Used to hydrate the edit
    // form so a scheduled post's TikTok settings can be changed before it
    // publishes. Null privacy = never configured (legacy/non-TikTok target).
    tiktokPrivacyLevel: TikTokPrivacyLevel | null;
    tiktokAllowComment: boolean;
    tiktokAllowDuet: boolean;
    tiktokAllowStitch: boolean;
    tiktokIsBrandOrganic: boolean;
    tiktokIsBrandedContent: boolean;
    // Per-target Instagram Trial Reel type (also a raw PostTarget column).
    // null = normal reel; "manual" | "performance" = publish as a Trial Reel
    // with that graduation strategy. Hydrates the edit form below.
    igTrialReelType: IgTrialReelType | null;
  }>;
  totalViews: number;
  // `cpm` is the per-video CPM component folded into `total` (optional so
  // older cached payloads still typecheck).
  revenue: { base: number; bonus: number; cpm?: number; total: number } | null;
  logs: Array<{ id: string; level: string; message: string; createdAt: string }>;
  // Reference-video link fields — returned by GET /api/posts/[id] so a
  // pre-existing reference renders the moment the slideout reopens, not just
  // when one is attached in the current session (codex HIGH-2).
  referenceVideoType?: ReferenceVideoType | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
  // Ultra viral-script P1 provenance — set when this row's script-drop pick
  // matched a currently-published TrendingFormat. P3's format-context
  // section (name + "why this works") renders only when both this AND the
  // joined `trendingFormat` below are present — see
  // lib/planner/format-context.ts.
  trendingFormatId?: string | null;
  /** Joined server-side by GET /api/posts/[id]. */
  trendingFormat?: { name: string; description: string } | null;
  /**
   * Server-derived share view for the anonymous brand-reviewer link
   * (`buildReviewLinkSurface` in GET /api/posts/[id]). `null` = this post may
   * not have a public link; optional so older cached payloads still typecheck.
   *
   * Arrives on the payload the slide-out ALREADY fetches — no second request,
   * and nothing here can mint a token.
   */
  reviewLink?: ReviewLinkSurface | null;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtNumber(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

function fmtMoney(n: number): string {
  return `$${n.toFixed(2)}`;
}

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

/**
 * Platform glyphs ride the PLATFORM tokens, not raw palette values — the same
 * source `.text-instagram` / `--chart-*` already use. Two bugs fell out of the
 * old literals: Instagram was tinted BLUE (it has its own `--color-instagram`),
 * and TikTok was `fill-white`, i.e. invisible on every light-theme chip. The
 * TikTok token is `#010101` in Day and `#ffffff` in Night, which is the flip
 * that mark actually needs.
 */
/** Snapchat isn't reliable yet (Swello, 2026-10-18), so it is offered but never preselected. */
const preselectable = (account: { platform: string }) => account.platform.toUpperCase() !== "SNAPCHAT";

function PlatformGlyph({ platform, className }: { platform: string; className?: string }) {
  const p = platform.toLowerCase();
  if (p === "instagram") {
    return <Instagram className={`${className ?? ""} text-[var(--link)]`} />;
  }
  if (p === "youtube") {
    return <Youtube className={`${className ?? ""} text-[var(--color-danger)]`} />;
  }
  if (p === "facebook") {
    return <Facebook className={`${className ?? ""} text-[var(--chart-facebook)]`} />;
  }
  if (p === "snapchat") return <SnapchatIcon className={`${className ?? ""} text-themed`} />;
  return <TikTokIcon className={`${className ?? ""} fill-[var(--color-tiktok)]`} />;
}

function toLocalDatetimeString(d: Date): string {
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60_000);
  return local.toISOString().slice(0, 16);
}

function getLocalNow(): string {
  return toLocalDatetimeString(new Date());
}

/**
 * Map a PostTarget's stored TikTok columns onto the UI's TikTokSettings shape
 * for the edit form. `disclosureEnabled` is UI-only (the DB stores only the
 * two brand booleans), so we derive it: disclosure is "on" iff either brand
 * flag is set. A target that was never configured (null privacy) falls back to
 * the composer defaults.
 */
export function parsePlannerTikTokDraft(json: string): { native: Record<string, TikTokSettings>; swello: Record<string, boolean>; sound: Record<string, string> } {
  const result: { native: Record<string, TikTokSettings>; swello: Record<string, boolean>; sound: Record<string, string> } = { native: {}, swello: {}, sound: {} };
  let value: unknown;
  try { value = JSON.parse(json); } catch { return result; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  const booleans = ["allowComment", "allowDuet", "allowStitch", "disclosureEnabled", "isBrandOrganic", "isBrandedContent"];
  for (const [id, settings] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(id) || !settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    const entry = settings as Record<string, unknown>;
    if (entry.mode === "SWELLO_ACCOUNT_DEFAULTS" && manualTikTokSettingsSchema.safeParse(entry).success) { result.swello[id] = true; if (typeof entry.soundUrl === "string") result.sound[id] = entry.soundUrl; continue; }
    if (Object.keys(entry).some(key => !["privacyLevel", "privacyLevelOptions", ...booleans].includes(key)) || booleans.some(key => typeof entry[key] !== "boolean") || !["", "PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"].includes(String(entry.privacyLevel)) || (entry.privacyLevelOptions !== undefined && (!Array.isArray(entry.privacyLevelOptions) || entry.privacyLevelOptions.some(item => typeof item !== "string")))) continue;
    result.native[id] = entry as unknown as TikTokSettings;
  }
  return result;
}

export function parsePlannerYouTubeDraft(json: string): { native: Record<string, YouTubeSettings>; swello: Record<string, boolean> } {
  const result: { native: Record<string, YouTubeSettings>; swello: Record<string, boolean> } = { native: {}, swello: {} };
  let value: unknown;
  try { value = JSON.parse(json); } catch { return result; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const [id, settings] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(id) || !settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    const entry = settings as Record<string, unknown>;
    if (entry.mode === "SWELLO_ACCOUNT_DEFAULTS" && entry.madeForKids === false && Object.keys(entry).every(key => ["mode", "title", "madeForKids"].includes(key)) && (entry.title === undefined || typeof entry.title === "string")) {
      // No title = the title follows the caption; only a typed title is restored.
      if (typeof entry.title === "string") result.native[id] = { ...DEFAULT_YOUTUBE_SETTINGS, title: entry.title };
      result.swello[id] = true;
    } else if (Object.keys(entry).every(key => ["title", "privacy", "categoryId", "madeForKids"].includes(key)) && typeof entry.title === "string" && ["public", "unlisted", "private"].includes(String(entry.privacy)) && typeof entry.categoryId === "string" && (entry.madeForKids === null || typeof entry.madeForKids === "boolean")) result.native[id] = entry as unknown as YouTubeSettings;
  }
  return result;
}

export function parsePlannerInstagramDraft(json: string): { native: Record<string, InstagramSettings>; swello: Record<string, boolean> } {
  const result: { native: Record<string, InstagramSettings>; swello: Record<string, boolean> } = { native: {}, swello: {} };
  let value: unknown;
  try { value = JSON.parse(json); } catch { return result; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const [id, item] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(id) || !item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const wrapped = entry.version === 1 && Object.keys(entry).length === 3 && typeof entry.facebookCrosspost === "boolean";
    const native = wrapped ? entry.native : entry;
    if (!native || typeof native !== "object" || Array.isArray(native)) continue;
    const settings = native as Record<string, unknown>;
    if (Object.keys(settings).length !== 2 || typeof settings.trialReel !== "boolean" || !["manual", "performance"].includes(String(settings.trialReelType))) continue;
    result.native[id] = settings as unknown as InstagramSettings;
    if (wrapped) result.swello[id] = entry.facebookCrosspost as boolean;
  }
  return result;
}

function tiktokSettingsFromTarget(t: {
  tiktokPrivacyLevel: TikTokPrivacyLevel | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
}): TikTokSettings {
  if (!t.tiktokPrivacyLevel) return { ...DEFAULT_TIKTOK_SETTINGS };
  return {
    privacyLevel: t.tiktokPrivacyLevel,
    privacyLevelOptions: [],
    allowComment: t.tiktokAllowComment,
    allowDuet: t.tiktokAllowDuet,
    allowStitch: t.tiktokAllowStitch,
    disclosureEnabled: t.tiktokIsBrandOrganic || t.tiktokIsBrandedContent,
    isBrandOrganic: t.tiktokIsBrandOrganic,
    isBrandedContent: t.tiktokIsBrandedContent,
  };
}

const TIKTOK_PRIVACY_SHORT: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: "Public",
  MUTUAL_FOLLOW_FRIENDS: "Friends",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

/** One-line read-only summary of a target's TikTok settings for the collapsed
 *  (non-editing) view. */
function tiktokSummaryLine(t: {
  tiktokPrivacyLevel: TikTokPrivacyLevel | null;
  tiktokAllowComment: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
}): string {
  if (!t.tiktokPrivacyLevel) return "Not set, tap Edit to configure";
  const parts = [TIKTOK_PRIVACY_SHORT[t.tiktokPrivacyLevel] ?? t.tiktokPrivacyLevel];
  parts.push(t.tiktokAllowComment ? "comments on" : "comments off");
  if (t.tiktokIsBrandedContent) parts.push("Paid partnership");
  else if (t.tiktokIsBrandOrganic) parts.push("Promotional");
  return parts.join(" · ");
}

/**
 * Map a PostTarget's stored Instagram column onto the UI's InstagramSettings
 * shape for the edit form. The DB stores a single nullable type — the UI's
 * `trialReel` toggle is derived (on iff a type is set), and a null column
 * keeps "manual" as the inert strategy default so flipping the toggle on
 * starts from the safe choice. Mirrors tiktokSettingsFromTarget above.
 */
function instagramSettingsFromTarget(t: {
  igTrialReelType: IgTrialReelType | null;
}): InstagramSettings {
  return {
    trialReel: !!t.igTrialReelType,
    trialReelType: t.igTrialReelType ?? "manual",
  };
}

/** One-line read-only summary of a target's Instagram settings for the
 *  collapsed (non-editing) view. Mirrors tiktokSummaryLine above. */
function instagramSummaryLine(t: {
  igTrialReelType: IgTrialReelType | null;
}): string {
  if (t.igTrialReelType === "manual") {
    return "Trial reel · you graduate it in the Instagram app";
  }
  if (t.igTrialReelType === "performance") {
    return "Trial reel · Instagram publishes to everyone after ~24h if it performs well";
  }
  return "Normal reel";
}

const MAX_DESC_LENGTH = 2200;
const STATUS_BADGE_VARIANT: Record<string, "default" | "success" | "warning" | "error" | "glass"> = {
  SCHEDULED: "default",
  PUBLISHING: "glass",
  PUBLISHED: "success",
  FAILED: "error",
  REJECTED: "error",
  POSTING: "glass",
  // A held post is WAITING ON SOMEONE, which is neither neutral (the grey
  // "default" it used to fall back to) nor an error. It needs to read as an
  // action item — creators now put their own posts here on purpose.
  PENDING_APPROVAL: "warning",
};

/**
 * User-facing label for a post/target status. PUBLISHING reads as "Finalizing"
 * because a platform processes the upload server-side before it goes live —
 * TikTok in particular can take several minutes, so a PUBLISHING target isn't
 * stuck, it's finalizing. Other statuses just humanise the underscore.
 */
function statusLabel(status: string): string {
  if (status === "PUBLISHING") return "Finalizing";
  return status.replace("_", " ");
}

// ─── Component ──────────────────────────────────────────────────────────────

export function PlannerSlideout({
  open,
  onClose,
  campaignId: initialCampaignId,
  campaignName: initialCampaignName,
  campaignColor: initialCampaignColor,
  campaignDefaultHashtags: initialDefaultHashtags,
  campaignAccounts: initialAccounts,
  campaigns: allCampaigns,
  prefillDate,
  existingPostId,
  slotIndex = 0,
  onPostCreated,
  onPostUpdated,
}: PlannerSlideoutProps) {
  const toast = useToast();
  const router = useRouter();

  // ─── Session ──────────────────────────────────────────────────────────────
  // There is NO posting gate here any more. Every platform's publish
  // permission (Meta `instagram_business_content_publish`, TikTok
  // `video.publish`, …) was approved, so the disabled "Schedule Post" CTA and
  // its explanation were deleted along with the `canPostForUser` shim that
  // could only ever return true (owner directive 2026-08-08 — remove every
  // "coming soon" affordance from v2). Per-account provider routing still
  // happens server-side at publish time; do NOT reintroduce a client-side
  // disabled submit button here.
  const { data: sessionData } = useSession();
  const sessionUserId =
    (sessionData?.user as { id?: string } | undefined)?.id ?? null;

  // ─── SOFTWARE-feature check (reference-video / inspiration picker) ────────
  // ⚠️ 2026-08-14 — a SERVER-COMPUTED field, never `isPro || trial.isTrialing`.
  // That OR treated any active trial as Pro and left this section ungreyed for
  // a control the server would then 403.
  //
  // ⚠️ 2026-08-15 — `softwareFeaturesAvailable`, NOT `proFeaturesAvailable`.
  // The reference-video picker reads the inspiration library, which is now a
  // feature of every SOLD tier including LITE (owner: "give LITE everything
  // except boosted"); its routes moved to `requireSoftwareFeatureUser` in the
  // same commit. Reading the PRO field here would grey the picker out for a
  // paying LITE creator the server would happily serve — the mirror image of
  // the 2026-08-14 bug, and just as invisible.
  //
  // The trial exclusion is UNCHANGED: `isSoftwareFeatureEligible` refuses a
  // trial-funded account exactly as `isProTierFeatureEligible` does.
  const [softwareFeatures, setSoftwareFeatures] = useState(false);
  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setSoftwareFeatures(Boolean(d?.softwareFeaturesAvailable)))
      .catch(() => {});
  }, []);

  // ─── Delete state ──────────────────────────────────────────────────────────
  const [isDeleting, setIsDeleting] = useState(false);
  const [retryingTargetId, setRetryingTargetId] = useState<string | null>(null);

  // ─── Reschedule state ─────────────────────────────────────────────────────
  const [showReschedule, setShowReschedule] = useState(false);
  const [reschedulePending, setReschedulePending] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [isRescheduling, setIsRescheduling] = useState(false);
  const [isSelfApproving, setIsSelfApproving] = useState(false);
  /** In-flight guard for "Resubmit for review" on a denied post. */
  const [isResubmitting, setIsResubmitting] = useState(false);
  const [isSavingRequireApproval, setIsSavingRequireApproval] = useState(false);
  /**
   * The creator just accepted the editor's cut, so the share link is the next
   * thing they want and should not have to go looking for. Reset when the
   * slide-out reopens, because it describes a moment, not a state of the post.
   */
  const [justAcceptedEdit, setJustAcceptedEdit] = useState(false);
  const reviewLinkRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!justAcceptedEdit) return;
    reviewLinkRef.current?.scrollIntoView({ block: "center" });
  }, [justAcceptedEdit]);
  const [isEditingCaption, setIsEditingCaption] = useState(false);
  const [editCaption, setEditCaption] = useState("");
  const [editHashtags, setEditHashtags] = useState("");
  const [isSavingCaption, setIsSavingCaption] = useState(false);
  const [isEditingAccounts, setIsEditingAccounts] = useState(false);
  const [editAccountIds, setEditAccountIds] = useState<Set<string>>(new Set());
  const [isSavingAccounts, setIsSavingAccounts] = useState(false);
  // Edit-mode TikTok settings for an already-scheduled (not-yet-posted) post.
  // Keyed by connectedAccountId. Hydrated from the post's targets when the
  // user opens the editor; saved via PATCH /api/posts/[id] { tiktokSettings }
  // (the route's settings-only path updates targets in place and skips any
  // PUBLISHED/PUBLISHING target).
  const [isEditingTiktok, setIsEditingTiktok] = useState(false);
  const [editTiktokByAccount, setEditTiktokByAccount] = useState<
    Record<string, TikTokSettings>
  >({});
  const [isSavingTiktok, setIsSavingTiktok] = useState(false);
  const [editSwelloDefaults, setEditSwelloDefaults] = useState<Record<string, boolean>>({});
  const [editSwelloSound, setEditSwelloSound] = useState<Record<string, string>>({});
  const existingSwelloAvailable = (accountId: string) => existingPost?.premiumRail === true && (allCampaigns?.find(c => c.id === existingPost.campaign?.id)?.connectedAccounts ?? (existingPost?.campaign?.id === initialCampaignId ? initialAccounts : [])).some(account => account.id === accountId && account.platform === "TIKTOK" && account.swelloTikTokDefaultsAvailable === true);
  const existingUsesSwello = (target: NonNullable<typeof existingPost>["targets"][number]) => existingSwelloAvailable(target.connectedAccount.id) || target.swelloUseAccountDefaults === true || existingPost?.publishTransport === "SWELLO" || existingPost?.publishTransport === "SWELLO_PENDING";
  // Edit-mode Instagram Trial Reel settings for an already-scheduled
  // (not-yet-posted) post. Keyed by connectedAccountId. Hydrated from the
  // post's targets when the user opens the editor; saved via PATCH
  // /api/posts/[id] { instagramSettings } (same settings-only path as
  // TikTok above — the server skips any PUBLISHED/PUBLISHING target).
  const [isEditingInstagram, setIsEditingInstagram] = useState(false);
  const [editInstagramByAccount, setEditInstagramByAccount] = useState<
    Record<string, InstagramSettings>
  >({});
  const [isSavingInstagram, setIsSavingInstagram] = useState(false);
  const [editSwelloInstagram, setEditSwelloInstagram] = useState<Record<string, boolean | null>>({});
  const [editTrialReel, setEditTrialReel] = useState<Record<string, boolean>>({});
  const existingInstagramAccount = (accountId: string) => (allCampaigns?.find(c => c.id === existingPost?.campaign?.id)?.connectedAccounts ?? (existingPost?.campaign?.id === initialCampaignId ? initialAccounts : [])).find(account => account.id === accountId && account.platform === "INSTAGRAM");
  const existingInstagramAvailable = (accountId: string) => existingPost?.premiumRail === true && existingInstagramAccount(accountId)?.swelloInstagramAvailable === true;
  const existingFacebookAvailable = (accountId: string) => existingInstagramAvailable(accountId) && existingInstagramAccount(accountId)?.swelloFacebookCrosspostAvailable === true;
  const [isEditingYouTube, setIsEditingYouTube] = useState(false);
  const [isSavingYouTube, setIsSavingYouTube] = useState(false);
  const [editYouTube, setEditYouTube] = useState<Record<string, { title: string; checked: boolean }>>({});
  const existingYouTubeAvailable = (accountId: string) => existingPost?.premiumRail === true && (allCampaigns?.find(c => c.id === existingPost.campaign?.id)?.connectedAccounts ?? (existingPost?.campaign?.id === initialCampaignId ? initialAccounts : [])).some(account => account.id === accountId && account.platform === "YOUTUBE" && account.swelloYouTubeDefaultsAvailable === true);
  const existingYouTubeUsesSwello = (target: NonNullable<typeof existingPost>["targets"][number]) => target.connectedAccount.platform === "YOUTUBE" && (existingYouTubeAvailable(target.connectedAccount.id) || target.swelloUseAccountDefaults === true);

  // ─── Video replace state ──────────────────────────────────────────────────
  const [showReplace, setShowReplace] = useState(false);
  const [replaceMode, setReplaceMode] = useState<"upload" | "drive">("upload");
  const [replaceDriveUrl, setReplaceDriveUrl] = useState("");
  const [isReplacing, setIsReplacing] = useState(false);
  const [replaceProgress, setReplaceProgress] = useState(0);

  // ─── Expanded logs state ──────────────────────────────────────────────────
  const [showAllLogs, setShowAllLogs] = useState(false);

  // ─── Campaign selection (when no campaign pre-assigned) ───────────────────

  const [selectedCampaignId, setSelectedCampaignId] = useState(initialCampaignId);

  // Derive active campaign props from selection
  const activeCampaign = selectedCampaignId && allCampaigns
    ? allCampaigns.find((c) => c.id === selectedCampaignId)
    : null;

  // The "Campaign" picker lists only campaigns the creator can POST to. A
  // community (owning brand orgType === "COMMUNITY") is a metrics-only program
  // — viewable but not postable — so it's filtered out here. Own + partnered-
  // brand campaigns remain. `CampaignOption` is a structural superset of
  // `CategorizableCampaign` for the fields the filter reads (brandId? + brand),
  // so it satisfies the helper's constraint.
  const postableCampaigns = allCampaigns
    ? excludeCommunityCampaigns(
        allCampaigns.map((c) => ({
          ...c,
          brandId: c.brandId ?? null,
          brand: c.brand ?? null,
        })),
      )
    : undefined;

  const campaignId = selectedCampaignId || initialCampaignId;
  /**
   * ⛳ IS THIS SLIDE-OUT LOOKING AT A BOOSTED CAMPAIGN? (owner, 2026-08-14:
   * "the planner slideout and other surfaces that share the normal post thing
   * are differentiated"). Until now the ONLY thing this component did with
   * `fulfilment` was unused except as a stamp. Rendered as the shared
   * `BoostedMark` in both branches
   * (compose form + existing post), never as a second badge.
   *
   * FAIL-SAFE ABSENT: a caller that passes no `campaigns` array (or a payload
   * from a database where the `fulfilment` migration is not deployed) yields
   * `false` and NO mark — which is right. Claiming "Normal" on a campaign we
   * cannot read would be worse than saying nothing.
   */
  // `isPartnerRailCampaign` is the ONE definition of "on the partner rail",
  // and since 2026-08-31 it is `fulfilment === "BOOSTED"` and nothing else
  // (owner: *"what is pending boost ... that shoudlnt be a thing"*).
  const campaignBoosted = activeCampaign
    ? isPartnerRailCampaign(activeCampaign)
    : false;
  const campaignName = activeCampaign?.name ?? initialCampaignName;
  const campaignColor = activeCampaign?.color ?? initialCampaignColor;
  // Defaults saved through the inline "Set default hashtags" prompt this
  // session — the campaigns prop is a stale snapshot, so freshly-saved values
  // win the empty case until the parent refetches.
  const [savedDefaultHashtags, setSavedDefaultHashtags] = useState<
    Record<string, string>
  >({});
  const campaignDefaultHashtags =
    savedDefaultHashtags[campaignId] ??
    activeCampaign?.defaultHashtags ??
    initialDefaultHashtags;
  const campaignAccounts = activeCampaign?.connectedAccounts ?? initialAccounts;
  // Required platforms (owner request 2026-07-22) — the destination checkboxes
  // below force ON any connected account whose platform is required (the
  // creator can't deselect it); nothing to force for a required platform with
  // no connected account (that gap is surfaced elsewhere — the campaign-page
  // nudge + the join-flow banner), and this NEVER blocks submission.
  const requiredPlatformSet = new Set(
    (activeCampaign?.requiredPlatforms ?? []).map((p) => p.toUpperCase()),
  );
  const isRequiredAccount = (accountId: string): boolean => {
    const acc = validAccounts.find((a) => a.id === accountId);
    return !!acc && requiredPlatformSet.has(acc.platform.toUpperCase());
  };

  // Inline "Set default hashtags for this campaign" touchpoint: only for the
  // creator's OWN campaigns (brand campaigns own defaultHashtags — the
  // campaign PATCH strips it server-side) that have no default yet.
  const hashtagPromptCampaign = allCampaigns?.find((c) => c.id === campaignId);
  // Does a BRAND own approval on the selected campaign? Then the brand's
  // `requireApproval` decides and the creator's per-post flag is inert
  // server-side (lib/approval/gate.ts — the brand branch wins and never even
  // reads it). Rendering a creator toggle there would be a control that does
  // nothing, so hide it. `brandId` is already carried on the campaigns prop
  // (see the producer in app/posts/create/page.tsx) — no plumbing needed.
  const brandApprovalManaged = !!hashtagPromptCampaign?.brandId;
  const canSetCampaignDefaultHashtags =
    !!campaignId &&
    !campaignDefaultHashtags &&
    !!hashtagPromptCampaign &&
    !hashtagPromptCampaign.brandId;

  // Place the campaign-picker gate AFTER `existingPost` is declared so we
  // can read its loaded campaign. See the JSX below for the picker.

  // ─── Existing post view state ───────────────────────────────────────────────

  const [existingPost, setExistingPost] = useState<ExistingPost | null>(null);
  const hasExplicitSwelloConsent = existingPost?.premiumRail === true && existingPost.targets.some(target => target.swelloUseAccountDefaults === true);
  const [loadingPost, setLoadingPost] = useState(false);

  // "Blank-draft mode": the slideout opened on a planner-pre-created draft row
  // (a real ScheduledPost with no targets yet), so we render the full create
  // form. NOT keyed on description — so persisting a caption can't flip the
  // row out of create-form mode. NOT keyed on video either: uploading a video
  // in this form immediately attaches it to the draft (so the public brand
  // review URL can mint), and the creator still needs the Schedule / accounts
  // composer until targets exist. Autosave covers caption / script / hashtags /
  // campaign (see usePlannerServerDraft below).
  const isBlankDraftMode =
    !!existingPostId &&
    !!existingPost &&
    (existingPost.targets?.length ?? 0) === 0;

  const {
    queueSave: queueServerDraft,
    flush: flushServerDraft,
    setBaseline: seedServerDraftBaseline,
  } = usePlannerServerDraft(existingPostId ?? null, {
    enabled: isBlankDraftMode,
  });

  /**
   * ⛳ THE CREATOR'S PER-POST RAIL CHOICE (owner, 2026-08-29: *"for boosted
   * camapigns they should be able to post normally with api or boosted, with
   * boosted posting being defualt on toggle"*). It used to read
   * `const premiumRail = campaignBoosted` — the rail followed the deal and
   * nobody was ever asked.
   *
   * BOOSTED is the initial state, matching the server's own resolution of an
   * absent choice (`stampPremiumRail`'s `?? true`). Reset on open with the rest
   * of the transient form state, so a NORMAL pick does not leak into the next
   * post opened in the same slideout instance.
   */
  const [rail, setRail] = useState<PostRail>("BOOSTED");
  /**
   * Is the boost LIVE — i.e. is there genuinely a choice to make?
   *
   * ⚠️ NOT `campaignBoosted`, which is `isPartnerRailCampaign` and true from
   * the moment a boost is REQUESTED. `POST /api/posts` stamps the rail from
   * `fulfilment === BOOSTED`, so a pending deal posts on the free API rail
   * whatever this form sends; a switch there would be a control with no effect.
   */
  const boostLive = activeCampaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
  // Sent on submit so the finalize PATCH charge sees THIS request's stamp,
  // matching POST /api/posts. A pending deal keeps its previous value (true,
  // downgraded server-side) — only a live boost can be switched off here.
  const premiumRail = campaignBoosted && (!boostLive || rail === "BOOSTED");

  /**
   * ⛳ THE BOOSTED CHANGE FREEZE, AS THE DELETE BUTTON SEES IT.
   *
   * Reads the SAVED row (`existingPost.premiumRail`), never the `premiumRail`
   * form value above — the form value is what a NEW post would be stamped with,
   * and the freeze is about the row the partner already holds. Null on a
   * compose-mode slideout, which has no row to lock.
   */
  const boostedDeleteLock = existingPost
    ? boostedFreezeLockReason(existingPost)
    : null;

  // ─── Reference video (paste-a-link) ────────────────────────────────────────
  // Attaching a reference from a pasted URL is only available on a saved
  // post (it needs a post id), so this lives in the existing-post view. We
  // track the attached reference locally so it renders immediately on attach.
  // GET /api/posts/[id] returns the reference fields, so we ALSO hydrate this
  // from the loaded post on mount (codex HIGH-2) — a reference attached in a
  // prior session must render the moment the slideout reopens. Reset whenever
  // the panel re-opens.
  const [attachedReference, setAttachedReference] = useState<{
    type: ReferenceVideoType;
    referenceVideoId: string;
    snapshot: ReferenceVideoSnapshot;
  } | null>(null);
  // Inspiration reference-video picker (same chooser as the planner table row).
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [referenceViewerOpen, setReferenceViewerOpen] = useState(false);

  // Hydrate the attached-reference chip from a pre-existing link on the loaded
  // post (codex HIGH-2). Only runs when we have a server-side reference and no
  // in-session reference already set — so it never clobbers a just-attached
  // ref (the attach handler sets state directly) and never resurrects one the
  // user just unlinked (the unlink clears the server fields, so the next
  // refetch carries no reference and this stays a no-op). We decode the
  // snapshot the same way the viewer does (decodeSnapshot) so a malformed /
  // legacy JSON value degrades to "no reference" instead of crashing.
  const existingRefType = existingPost?.referenceVideoType ?? null;
  const existingRefId = existingPost?.referenceVideoId ?? null;
  const existingRefSnapshotRaw = existingPost?.referenceVideoSnapshot;
  useEffect(() => {
    if (attachedReference) return;
    const initial = initialReferenceFromPost({
      referenceVideoType: existingRefType,
      referenceVideoId: existingRefId,
      referenceVideoSnapshot: existingRefSnapshotRaw,
    });
    if (initial) setAttachedReference(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingRefType, existingRefId, existingRefSnapshotRaw]);

  // Blank drafts opened from "+ Add to status" come in with `existingPostId`
  // set but no campaign in the underlying ScheduledPost row yet — fall back
  // to the loaded existingPost.campaign once the fetch lands.
  const draftCampaignId = existingPost?.campaign?.id ?? null;
  useEffect(() => {
    // Mirror the loaded draft's campaign into local state so the picker
    // doesn't briefly show "no campaign selected" after the fetch lands.
    if (draftCampaignId && !selectedCampaignId) {
      setSelectedCampaignId(draftCampaignId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftCampaignId]);

  // Per-post warmup toggle. (hidden: auto-warmup feature disabled in UI — the
  // "Run warmup before posting" toggle is commented out below.) Pinned to a
  // constant `false` so the request body still sends `runWarmup: false` and
  // the API contract doesn't break; no warmup runs. Restore the useState line
  // (and the toggle JSX) to re-enable warmup-before-posting.
  // const [runWarmup, setRunWarmup] = useState(false);
  const runWarmup = false;

  // Per-TikTok-account settings keyed by connectedAccountId. Required by
  // TikTok's content sharing guidelines — privacy + interaction settings
  // must be set per-post with no app defaults. The user fills these via
  // the TikTokPostSettings component below.
  const [tiktokSettingsByAccount, setTiktokSettingsByAccount] = useState<
    Record<string, TikTokSettings>
  >({});
  const [swelloDefaultsByAccount, setSwelloDefaultsByAccount] = useState<Record<string, boolean>>({});
  const [swelloSoundByAccount, setSwelloSoundByAccount] = useState<Record<string, string>>({});
  const usesSwelloDefaults = (account: CampaignAccountInfo) => premiumRail && boostLive && account.swelloTikTokDefaultsAvailable === true;

  // Per-YouTube-account settings keyed by connectedAccountId. Required by
  // YouTube + COPPA — title + privacy + made-for-kids must be set per-post.
  // Filled via the YouTubePostSettings component below.
  const [youtubeSettingsByAccount, setYoutubeSettingsByAccount] = useState<
    Record<string, YouTubeSettings>
  >({});
  const [swelloYouTubeByAccount, setSwelloYouTubeByAccount] = useState<Record<string, boolean>>({});
  const youtubeSwelloAvailable = (account: CampaignAccountInfo) => premiumRail && boostLive && account.swelloYouTubeDefaultsAvailable === true;

  // Per-Instagram-account settings keyed by connectedAccountId. Holds the
  // IG Trial Reel toggle + graduation strategy. Unlike TikTok/YouTube these
  // are ALWAYS valid (no required fields — absence/off = a normal reel), so
  // they never block submit. Filled via InstagramPostSettings below.
  const [instagramSettingsByAccount, setInstagramSettingsByAccount] = useState<
    Record<string, InstagramSettings>
  >({});
  const [swelloInstagramByAccount, setSwelloInstagramByAccount] = useState<Record<string, boolean | null>>({});
  // Boosted trial reel per account. Only true is a choice. Every reset of the
  // Instagram choices resets it too (resetSwelloInstagram).
  const [swelloTrialReelByAccount, setSwelloTrialReelByAccount] = useState<Record<string, boolean>>({});
  const resetSwelloInstagram = () => { setSwelloInstagramByAccount({}); setSwelloTrialReelByAccount({}); };
  const instagramSwelloAvailable = (account: CampaignAccountInfo) => premiumRail && boostLive && account.swelloInstagramAvailable === true;

  // ─── Record Warmup state ───────────────────────────────────────────────────
  // (hidden: auto-warmup feature disabled in UI — the "Record Warmup" toggle
  // and its confirm modal are commented out below.) Pinned to a constant
  // `false` so the request body still sends `recordWarmup: false` and the API
  // contract doesn't break. Restore the useState line (and the toggle JSX) to
  // re-enable warmup recording.
  // const [recordWarmup, setRecordWarmup] = useState(false);
  const recordWarmup = false;
  // True after the user clicks "Post now" — tells the backend to use the
  // 10 s minimum buffer instead of 30 s. Cleared if the user manually
  // edits scheduledAt after clicking Post now.
  const [postNowMode, setPostNowMode] = useState(false);
  /**
   * "Require approval before publishing" — the creator's own pre-publish hold,
   * for a post that DOES NOT EXIST YET.
   *
   * DEFAULT ON, and this `useState(true)` is the ONLY place that default lives.
   * Owner directive 2026-07-29: a creator on an open campaign is still working
   * to a campaign manager who approves their videos before they go out, so the
   * hold is the expected shape of the workflow rather than an opt-in extra.
   *
   * Deliberately NOT defaulted server-side (neither the Prisma column nor the
   * zod schemas on POST /api/posts and PATCH /api/posts/[id] default it): the
   * blank-draft creator, the Drive batch import, AddToPlannerSlideout, and
   * every script post through those same routes with no human standing by to
   * release anything.
   *
   * ⚠️ NEVER read this directly for a post that already exists — read
   * `effectiveRequireApproval` below. This state has exactly one writer (the
   * new-post branch of `handleRequireApprovalChange`) and is reset to `true` by
   * the open-effect, so it can only ever describe a brand-new compose session.
   */
  const [requireApproval, setRequireApproval] = useState(true);
  /**
   * ─── The SINGLE source of truth for the creator hold ──────────────────────
   *
   * Owner bug, reported THREE times (#1198, #1199, and again on 2026-07-30):
   * the composer's toggle rendered ON regardless of what the row actually
   * stored, because `requireApproval` above had no writer other than the user's
   * click. Opening the slide-out on a post the planner had already created
   * therefore showed green while the column said `null` — and the review page
   * correctly reported "no approval needed". The control and the data were two
   * different things wearing the same label.
   *
   * They are now ONE thing. Whenever a row exists, the PERSISTED column decides
   * what every consumer sees and sends — the toggle's `checked`, the "Publish
   * no earlier than" relabel, the Post Now lock-out, and the submit body. The
   * local default-ON state is consulted ONLY for a post that has no row yet.
   *
   * `null` and `false` both mean "no hold" (see `creatorRequireApproval` in
   * prisma/schema.prisma), so `=== true` is the only correct read — the same
   * comparison lib/approval/gate.ts, /self-approve, and the existing-post
   * toggle all make.
   *
   * Deriving rather than syncing-with-an-effect is deliberate: there is no
   * render in which a stale local value can be observed, so the regression
   * cannot come back through a missed dependency or an effect ordering change.
   */
  const persistedRequireApproval: boolean | null = existingPost
    ? existingPost.creatorRequireApproval === true
    : null;
  const effectiveRequireApproval = persistedRequireApproval ?? requireApproval;
  /**
   * Will THIS post actually be held? The toggle alone is not enough — on a
   * brand-owned campaign the flag is inert (the brand's setting wins), so the
   * schedule copy and the Post Now lock-out must key off both.
   */
  const creatorHoldActive = effectiveRequireApproval && !brandApprovalManaged;
  /** POSTING_PAUSED, read from the shell provider. Planning stays open; only
   * the controls that actually publish are closed. */
  const postingPausedNow = usePostingPaused();
  // (hidden: auto-warmup feature disabled in UI — Record Warmup confirm modal removed)
  // const [showRecordConfirm, setShowRecordConfirm] = useState(false);

  // ─── Draft persistence ──────────────────────────────────────────────────────
  // Local-storage backed draft per (user × slideout-instance). See the hook
  // for the full storage contract (TTL, version guard, debounced writes).
  //
  // contextKey shape:
  //   - new post:  "new:<initialCampaignId>:<prefillDate>:<slotIndex>"
  //   - edit:      "edit:<postId>"  (only used when an existing post id is set)
  //
  // We use initialCampaignId — not the derived `campaignId` that follows the
  // user's picker selection — so the storage key stays stable even when the
  // user switches campaigns inside the slideout. Same reasoning as the
  // previous string-key implementation this replaces.
  const contextKey = existingPostId
    ? buildContextKey({ mode: "edit", postId: existingPostId })
    : buildContextKey({
        mode: "new",
        campaignId: initialCampaignId,
        prefillDate,
        slotIndex,
      });

  // The hook handles the read-on-mount + debounced write. We do an extra
  // synchronous read inside the open-effect (see `readPlannerDraftSync`
  // above) to avoid a React-state-flush race when contextKey changes; the
  // hook-managed `draft`/`staleness` from the destructure are intentionally
  // not used directly in the slideout because of that race.
  const { saveDraft: persistDraftFields, clearDraft, flushDraft } =
    usePlannerDraft(sessionUserId, contextKey, {
      // Edit-mode persistence isn't useful — the form for existing posts is
      // mostly read-only and the few editable fields hit the server directly
      // via PATCH. Disabling avoids accidental drafts that confuse the user.
      enabled: !existingPostId,
    });

  // Banner control: when the loaded draft is `old` (>1h), show a dismissible
  // "Restored from your last edit" toast inside the form. Initialised from
  // the hook's staleness; user-controlled afterwards (Discard hides it).
  const [showRestoredBanner, setShowRestoredBanner] = useState<boolean>(false);
  const [restoredAt, setRestoredAt] = useState<string | null>(null);
  // When true, the user previously picked a file but never finished
  // uploading. On reload we can't restore the binary — surface a banner
  // asking them to re-attach.
  const [needsReattachVideo, setNeedsReattachVideo] = useState<boolean>(false);

  const submittedRef = useRef(false);

  // ─── Create form state ──────────────────────────────────────────────────────

  const [uploadMode, setUploadMode] = useState<"file" | "drive">("file");
  const [file, setFile] = useState<File | null>(null);
  // Persisted video reference — populated either from a restored draft (so
  // the user doesn't re-upload after refresh) or from a successful upload.
  // When set, the schedule submit reuses this videoId instead of presigning
  // a new one. Cleared when the user removes the attached file.
  const [persistedVideoId, setPersistedVideoId] = useState<string | null>(null);
  const [persistedVideoFilename, setPersistedVideoFilename] = useState<string | null>(null);
  const [driveUrl, setDriveUrl] = useState("");
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  // Uploaded-video duration in seconds, captured from the <video> element's
  // metadata. Passed into TikTokPostSettings for CSG Point 1 enforcement
  // (block submit if any selected TikTok account's
  // max_video_post_duration_sec is exceeded).
  const [videoDurationSec, setVideoDurationSec] = useState<number | null>(null);
  // Per-account "this TikTok account would reject the uploaded video as too
  // long" map. Populated by TikTokPostSettings via its onValidityChange
  // callback. The Submit button's disable logic ORs over this.
  const [tiktokTooLongByAccount, setTiktokTooLongByAccount] = useState<
    Record<string, boolean>
  >({});
  // Per-account "we could not read this account's TikTok capabilities" map.
  // Separate from the too-long map because it is a DIFFERENT failure with a
  // different remedy: trim the video vs reconnect the account. Blocks submit,
  // because the persisted privacyLevelOptions may be stale — see the
  // capabilityUnavailable docblock in TikTokPostSettings.
  const [tiktokCapabilityUnavailable, setTiktokCapabilityUnavailable] =
    useState<Record<string, boolean>>({});
  const [videoThumbUrl, setVideoThumbUrl] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [script, setScript] = useState("");
  const [hashtags, setHashtags] = useState(campaignDefaultHashtags ?? "");
  const [scheduledAt, setScheduledAt] = useState("");
  useEffect(() => {
    if (premiumRail && postNowMode) {
      setPostNowMode(false);
      // The immediate time was generated by the Native toggle, not chosen as
      // a Boosted schedule. Require a fresh choice rather than shifting it.
      setScheduledAt("");
    }
  }, [premiumRail, postNowMode]);
  /**
   * ⛳ THE BOOSTED RAIL'S 3-HOUR FLOOR (owner, 2026-08-31). A boosted post is
   * posted BY HAND by a partner off the Google Sheet, so it needs three hours
   * of lead time. DERIVED from `premiumRail`, never its own state — flipping
   * the rail toggle re-derives it in the same render, so the picker's floor
   * moves with the toggle and `leadTimeWarning` below appears the moment a
   * time that was fine on the normal rail stops being fine on the boosted one.
   * The number is the server's constant; the two cannot disagree.
   */
  // A HELD Boosted post needs 4 hours (approval closes 3h before it goes out,
  // lead-time.ts HELD_BOOSTED_MIN_LEAD_MS). A brand gate on a post that does
  // not exist yet is not known here; the server refuses it with the same rule.
  const heldBoosted = premiumRail && (existingPost?.status === "PENDING_APPROVAL" || creatorHoldActive);
  const minLeadMinutes = premiumRail
    ? heldBoosted ? HELD_BOOSTED_MIN_LEAD_MINUTES : BOOSTED_MIN_LEAD_MINUTES
    : runWarmup
      ? 5
      : 0;
  /**
   * Non-null when the CURRENTLY PICKED time is inside the lead-time window.
   * ⚠️ Shown, never auto-corrected: silently pushing the creator's chosen time
   * three hours forward is exactly the silent rewrite the ruling forbids.
   * Recomputed every render (two `Date` reads — cheaper than memoising), so a
   * rail flip surfaces it immediately.
   */
  const leadTimeWarning = (() => {
    if (!scheduledAt) return null;
    const when = new Date(scheduledAt).getTime();
    if (Number.isNaN(when)) return null;
    const lead = scheduleLeadTime({ boosted: premiumRail, needsApproval: heldBoosted });
    const nowMs = Date.now();
    if (when - nowMs >= lead.ms) return null;
    return leadTimeRefusal(lead, nowMs, (ms) =>
      new Date(ms).toLocaleString(undefined, {
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
        month: "short",
        day: "numeric",
      }),
    );
  })();
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(
    new Set()
  );
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  // Detaching the already-attached (early-attach) video via the "Remove
  // uploaded video" button below — a real server round trip now, since the
  // video is attached and a public review URL minted the moment the upload
  // finishes, not deferred to Schedule submit.
  const [isRemovingVideo, setIsRemovingVideo] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inspirationVideoId, setInspirationVideoId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Holds the in-flight upload so the X can actually cancel it. Aborting this
  // kills every in-flight part XHR at once and triggers the S3
  // AbortMultipartUpload call (abandoned parts are billed until aborted).
  const uploadAbortRef = useRef<AbortController | null>(null);
  const cancelUpload = () => {
    uploadAbortRef.current?.abort();
  };
  // Abort on unmount too: closing the slideout mid-upload would otherwise leave
  // the request running with nothing listening, and the multipart upload
  // uncancelled.
  useEffect(() => {
    return () => uploadAbortRef.current?.abort();
  }, []);

  // ─── Filter valid accounts ──────────────────────────────────────────────────

  /**
   * ⛳ THE ACCOUNTS THIS RAIL CAN ACTUALLY POST TO (owner, 2026-08-31: *"The
   * account list should switch because boosted campaigns could have a
   * different amount of accounts or different accounts connected than the
   * normal posting"*).
   *
   * ⚠️ FILTERED ONLY WHERE THERE IS A CHOICE. `rail` is state that exists on
   * every deal but only MEANS anything when `boostLive` — it initialises to
   * "BOOSTED" and a normal deal renders no switch, so keying the list off it
   * unconditionally would show a normal deal only the partner handles it does
   * not have and hide every account it does. `listRail` is that guard: null on
   * a deal with no switch, and the list is then exactly what it always was.
   */
  const listRail = boostLive ? rail : null;
  const validAccounts = campaignAccounts.filter((a) => {
    if (!selectablePlatform(a.platform, listRail)) return false;
    if (!YOUTUBE_ENABLED && a.platform === "YOUTUBE") return false;
    // DISPLAY predicate on the display marker — the client never holds
    // `accessToken`. `assertApiRail` is still what stops a publish.
    if (listRail && !accountMatchesRail(a, listRail)) return false;
    if (!a.tokenExpiresAt) return true;
    return new Date(a.tokenExpiresAt) > new Date();
  });
  // Facebook shares Instagram's remote target but adds one billable platform.
  // Billable Boosted targets (every platform today, Snapchat included).
  const scheduleBillablePlatforms = billableBoostedTargetCount([...selectedAccounts].map(id => validAccounts.find(a => a.id === id)?.platform ?? "")) + (premiumRail ? validAccounts.filter(a => selectedAccounts.has(a.id) && a.provider === "PARTNER" && a.platform === "INSTAGRAM" && previewsFacebookCrosspost(swelloInstagramByAccount[a.id], a)).length : 0);
  // A target not yet authorized follows the UGC deal while its value is null;
  // once the post is authorized (publishTransport "SWELLO") the server never
  // stamps again, so only what was stored shows. Display only: the server
  // decides at authorization.
  const isPreSend = (t: { status: string }) => (existingPost?.publishTransport == null || existingPost.publishTransport === "SWELLO_PENDING") && (t.status === "SCHEDULED" || t.status === "PENDING_APPROVAL");
  const fbOn = (t: NonNullable<typeof existingPost>["targets"][number]) => isPreSend(t)
    ? previewsFacebookCrosspost(t.igFacebookCrosspost, existingInstagramAccount(t.connectedAccount.id) ?? { boostedFacebookCrosspost: null, swelloFacebookCrosspostAvailable: false })
    : t.igFacebookCrosspost === true;
  const existingBillablePlatforms = billableBoostedTargetCount((existingPost?.targets ?? []).map(t => t.connectedAccount.platform)) + (existingPost?.premiumRail ? existingPost.targets.filter(t => t.connectedAccount.platform === "INSTAGRAM" && fbOn(t)).length : 0);
  // Boosted YouTube title: the caption-derived title (the server's own rule)
  // until the creator types one. An empty box also follows the caption.
  const derivedYouTubeTitle = resolveYouTubeTitle({ caption: description, videoName: file?.name ?? persistedVideoFilename });
  const swelloYouTubeTitle = (accountId: string) => youtubeSettingsByAccount[accountId]?.title ?? derivedYouTubeTitle;

  /**
   * ⛳ FLIPPING THE TOGGLE MUST NOT KEEP A SELECTION FROM THE OTHER RAIL.
   *
   * The two rails are DISJOINT — an account is a partner handle or it is one of
   * the creator's own — so there is never an intersection to carry over. Three
   * API handles chosen, then boosted turned on, are not targets any more, and a
   * post that publishes to an account the creator can no longer SEE is the
   * exact bug this feature exists to prevent.
   *
   * So the picks are replaced with the new rail's accounts, matching what
   * opening the slide-out and switching deal already do, and the swap is
   * ANNOUNCED. Silent is the one thing it must not be.
   */
  const railSeedRef = useRef(rail);
  /** True while the rail was moved to Normal for the creator (a paused deal). */
  const autoRailRef = useRef(false);
  useEffect(() => {
    setSwelloSoundByAccount(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => selectedAccounts.has(id) && validAccounts.some(account => account.id === id && usesSwelloDefaults(account))));
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
    setSwelloDefaultsByAccount(previous => {
      const next = Object.fromEntries(Object.entries(previous).filter(([id]) => selectedAccounts.has(id) && validAccounts.some(account => account.id === id && usesSwelloDefaults(account))));
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }, [selectedAccounts, validAccounts, premiumRail, boostLive]);
  useEffect(() => {
    if (!open || !premiumRail || existingPost) return;
    setSwelloDefaultsByAccount(previous => {
      const next = { ...previous };
      let changed = false;
      for (const account of validAccounts) {
        if (!selectedAccounts.has(account.id)) continue;
        const eligible = account.platform === "TIKTOK" && account.swelloTikTokDefaultsAvailable === true;
        if (eligible && !(account.id in next)) { next[account.id] = true; changed = true; }
      }
      return changed ? next : previous;
    });
    setSwelloYouTubeByAccount(previous => {
      const next = { ...previous };
      let changed = false;
      for (const account of validAccounts) {
        if (selectedAccounts.has(account.id) && account.platform === "YOUTUBE" && account.swelloYouTubeDefaultsAvailable === true && !(account.id in next)) {
          next[account.id] = true;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    // Instagram is NOT seeded: null follows the UGC deal, and the switch shows
    // the deal's value. Seeding a boolean here froze an explicit false.
  }, [open, premiumRail, existingPost, selectedAccounts, validAccounts]);
  useEffect(() => {
    if (!open || !boostLive) return;
    if (railSeedRef.current === rail) return;
    railSeedRef.current = rail;
    setSwelloSoundByAccount({});
    setSwelloDefaultsByAccount({});
    resetSwelloInstagram();
    setSelectedAccounts(new Set(validAccounts.filter(preselectable).map((a) => a.id)));
    if (!autoRailRef.current) toast.info(railSwitchNotice(rail));
    autoRailRef.current = false;
    // `validAccounts` is a fresh array each render; the ref guard above is what
    // makes this fire once per actual flip rather than once per render.
  }, [open, boostLive, rail, validAccounts, toast]);

  // ─── Initialize form when panel opens ───────────────────────────────────────

  useEffect(() => {
    if (!open) return;

    submittedRef.current = false;

    // Reset transient state
    // The rail choice is per POST, so it goes back to the boosted default on
    // every open — a NORMAL pick must not follow the creator to the next post.
    setRail("BOOSTED");
    // Keep the flip detector in step with the reset, so reopening a slide-out
    // that was left on NORMAL is not read as a creator flipping the switch.
    railSeedRef.current = "BOOSTED";
    setFile(null);
    setIsUploading(false);
    setUploadProgress(0);
    setIsSubmitting(false);
    setExistingPost(null);
    setReschedulePending(false);
    // Reset the TikTok editor so a half-open edit on a prior post never
    // leaks into the next one opened in the same slideout instance.
    setIsEditingTiktok(false);
    setEditTiktokByAccount({});
    setEditSwelloDefaults({});
    setEditSwelloSound({});
    setSwelloSoundByAccount({});
    setSwelloDefaultsByAccount({});
    setTiktokSettingsByAccount({});
    // Same guard for the Instagram Trial Reel editor.
    setIsEditingInstagram(false);
    setEditInstagramByAccount({});
    // Reset Instagram per-account settings BEFORE the draft restore below.
    // The restore only SETS this map when the draft carries IG settings —
    // without this reset, a stale Trial Reel flag from a previous composer
    // session in the same slideout instance leaks into a new post (and a
    // draft without IG settings would keep the stale map too). Codex review.
    setInstagramSettingsByAccount({});
    resetSwelloInstagram();
    setEditSwelloInstagram({});
    setPersistedVideoId(null);
    setPersistedVideoFilename(null);
    // Back to the default-ON new-post state. Without this, a slide-out instance
    // reused for a second compose session inherits whatever the previous one was
    // left on. It cannot leak into an EXISTING post either way —
    // `effectiveRequireApproval` ignores this state once a row is loaded — but a
    // brand-new post must always start from the documented default.
    setRequireApproval(true);
    setShowRestoredBanner(false);
    setRestoredAt(null);
    setNeedsReattachVideo(false);
    setAttachedReference(null);
    setReferenceViewerOpen(false);

    // Try restoring a saved draft for this slot. We use the synchronous
    // read helper (not the React state from the hook) because contextKey
    // may have just changed in this same render and the hook's state
    // update for the new key hasn't flushed yet. Edit-mode skips entirely.
    const syncRead = !existingPostId
      ? readPlannerDraftSync(sessionUserId, contextKey)
      : null;
    const draft = syncRead?.draft ?? null;
    const syncStaleness = syncRead?.staleness ?? null;

    if (draft) {
      setDriveUrl(""); // drive url is not persisted; user re-enters if needed
      setUploadMode("file");
      setDescription(draft.caption ?? "");
      setHashtags(draft.hashtags ?? campaignDefaultHashtags ?? "");
      setScheduledAt(draft.scheduledAt ?? "");
      setSelectedCampaignId(draft.campaignId ?? initialCampaignId);
      setInspirationVideoId(draft.inspirationVideoId ?? null);
      if (draft.selectedAccountIds.length > 0) {
        setSelectedAccounts(new Set(draft.selectedAccountIds));
      } else {
        setSelectedAccounts(new Set(validAccounts.filter(preselectable).map((a) => a.id)));
      }

      // Restore uploaded-video reference when the upload completed before
      // the refresh. We can't rehydrate the File object — the schedule
      // submit handler skips presigning when persistedVideoId is set.
      if (draft.videoUploadedPath) {
        setPersistedVideoId(draft.videoUploadedPath);
        setPersistedVideoFilename(draft.videoFilename ?? null);
      } else if (
        // Heuristic: form data present but no video reference means the
        // user was composing and lost the attachment on refresh. Show a
        // banner so they re-attach. Driveurl-only drafts skip the warning
        // (drive uploads happen at submit time only).
        draft.caption.trim().length > 0 ||
        draft.hashtags.trim().length > 0 ||
        draft.scheduledAt
      ) {
        setNeedsReattachVideo(true);
      }

      // Restore TikTok per-account settings if any were saved.
      if (draft.tiktokSettingsByAccountJson) {
        try {
          const restored = parsePlannerTikTokDraft(draft.tiktokSettingsByAccountJson);
          setTiktokSettingsByAccount(restored.native);
          setSwelloDefaultsByAccount(restored.swello);
          setSwelloSoundByAccount(restored.sound);
        } catch {
          /* corrupt entry — ignore, defaults stay */
        }
      }
      // Restore YouTube per-account settings if any were saved.
      if (draft.youtubeSettingsByAccountJson) {
        try {
          const parsed = parsePlannerYouTubeDraft(draft.youtubeSettingsByAccountJson);
          setYoutubeSettingsByAccount(parsed.native);
          setSwelloYouTubeByAccount(parsed.swello);
        } catch {
          /* corrupt entry — ignore */
        }
      }
      // Restore Instagram per-account settings (Trial Reel toggle) if saved.
      if (draft.instagramSettingsByAccountJson) {
        try {
          const parsed = parsePlannerInstagramDraft(draft.instagramSettingsByAccountJson);
          setInstagramSettingsByAccount(parsed.native);
          setSwelloInstagramByAccount(parsed.swello);
        } catch {
          /* corrupt entry — ignore, defaults (trial off) stay */
        }
      }

      // Only show the "restored from earlier" banner for drafts > 1h old.
      // Fresh drafts (the common case — user opened, edited, refreshed
      // within minutes) should not surface UI noise.
      if (syncStaleness === "old") {
        setShowRestoredBanner(true);
        setRestoredAt(draft.updatedAt);
      }
    } else {
      setUploadMode("file");
      setDriveUrl("");
      setDescription("");
      setScript("");
      setHashtags(campaignDefaultHashtags ?? "");
      // (hidden: auto-warmup feature disabled in UI — recordWarmup is now a const false)
      // setRecordWarmup(false);
      setSelectedCampaignId(initialCampaignId);
      setInspirationVideoId(null);

      // Pre-fill schedule with the day at 9:00 AM.
      // parseDatetimeLocal("yyyy-MM-dd") returns local midnight — using new
      // Date("yyyy-MM-dd") parses as UTC midnight and shifts the day one day
      // backward in any negative-offset locale (e.g. UTC-5 sees "2026-05-15"
      // as May 14 19:00 local → setHours(9) → May 14 09:00 → wrong cell).
      if (prefillDate) {
        const d = parseDatetimeLocal(prefillDate);
        if (d) {
          d.setHours(9, 0, 0, 0);
          setScheduledAt(toLocalDatetimeString(d));
        }
      }

      // Pre-select all valid accounts
      setSelectedAccounts(new Set(validAccounts.filter(preselectable).map((a) => a.id)));
    }

    // Fetch existing post if editing
    if (existingPostId) {
      let active = true;
      const controller = new AbortController();
      setLoadingPost(true);
      fetch(`/api/posts/${existingPostId}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error("Failed to load post");
          return res.json();
        })
        .then((data: ExistingPost) => {
          if (!active) return;
          setExistingPost(data);
          // Blank-draft hydration: a target-less draft renders the create form
          // (video may already be attached — early-attach mints the review
          // link before Schedule). Rehydrate any previously-autosaved fields
          // so reopening shows them, and SEED the server-draft baseline
          // (synchronously, in this same load batch) so the hydration can't
          // trigger a redundant PATCH or accidentally detach the campaign on
          // the first render.
          const blankDraft = (data.targets?.length ?? 0) === 0;
          if (blankDraft) {
            // Functional updates: only fill a field the user hasn't started
            // editing in this session (don't clobber active typing).
            if (data.description)
              setDescription((cur) => (cur ? cur : data.description ?? ""));
            if (data.script)
              setScript((cur) => (cur ? cur : data.script ?? ""));
            if (data.hashtags) setHashtags(data.hashtags);
            if (data.campaign?.id)
              setSelectedCampaignId((cur) =>
                cur ? cur : data.campaign?.id ?? "",
              );
            // Video already on the draft (early-attach, or reopen after one):
            // schedule submit must reuse it instead of re-uploading.
            if (data.video) {
              setPersistedVideoId(data.video.id);
              setPersistedVideoFilename(data.video.filename);
            }
            seedServerDraftBaseline({
              description: data.description ?? "",
              script: data.script ?? null,
              hashtags: data.hashtags ?? null,
              campaignId: data.campaign?.id ?? null,
            });
          }
        })
        .catch((err) => {
          if (!active) return;
          console.error(err);
          toast.error("Failed to load post details.");
        })
        .finally(() => { if (active) setLoadingPost(false); });
      return () => { active = false; controller.abort(); };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existingPostId, prefillDate, initialCampaignId]);

  /**
   * ⛳ ON A PAUSED DEAL THE RAIL STARTS ON NORMAL (owner 2026-10-19). A Boosted
   * default there is a submit that can only fail. Declared AFTER the open
   * reset so it wins over its BOOSTED default; runs on open and when the deal
   * changes, never on a rail change, so the creator can still pick Boosted and
   * read why it is paused. `autoRailRef` keeps the flip effect from announcing
   * a swap the creator did not make.
   */
  const dealUncovered = boostLive && activeCampaign?.boostedPostingCovered === false;
  useEffect(() => {
    if (!open || !dealUncovered || existingPostId) return;
    setRail((prev) => {
      if (prev !== "NORMAL") autoRailRef.current = true;
      return "NORMAL";
    });
  }, [open, dealUncovered, activeCampaign?.id, existingPostId]);

  // ─── Auto-save draft on every meaningful state change ─────────────────────
  // The hook debounces writes by 500ms so a heavy-typing session doesn't
  // hammer localStorage. We skip:
  //   - when the panel is closed,
  //   - when editing an existing post (no draft for that mode),
  //   - after a successful submit (clearDraft removed the row),
  //   - when the form is still in its initial empty state (caption blank,
  //     no accounts selected explicitly, no schedule time, no uploaded
  //     video) — otherwise we'd write a no-op row on every open.
  useEffect(() => {
    if (!open || existingPostId || submittedRef.current) return;
    const hasMeaningfulContent =
      description.trim().length > 0 ||
      hashtags.trim().length > 0 ||
      !!persistedVideoId ||
      Object.keys(tiktokSettingsByAccount).length > 0 || Object.keys(swelloDefaultsByAccount).length > 0 ||
      Object.keys(youtubeSettingsByAccount).length > 0 ||
      Object.keys(instagramSettingsByAccount).length > 0 || Object.keys(swelloInstagramByAccount).length > 0;
    if (!hasMeaningfulContent) return;

    persistDraftFields({
      caption: description,
      hashtags,
      scheduledAt: scheduledAt || null,
      selectedAccountIds: Array.from(selectedAccounts),
      campaignId: selectedCampaignId || null,
      inspirationVideoId: inspirationVideoId ?? null,
      videoUploadedPath: persistedVideoId,
      videoFilename: persistedVideoFilename,
      tiktokSettingsByAccountJson:
        Object.keys(tiktokSettingsByAccount).length > 0 || Object.keys(swelloDefaultsByAccount).length > 0
          ? JSON.stringify({ ...tiktokSettingsByAccount, ...Object.fromEntries(Object.keys(swelloDefaultsByAccount).filter(id => swelloDefaultsByAccount[id] && selectedAccounts.has(id) && validAccounts.some(a => a.id === id && usesSwelloDefaults(a))).map(id => [id, { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: swelloSoundByAccount[id] || null }])) })
          : undefined,
      youtubeSettingsByAccountJson:
        Object.keys(youtubeSettingsByAccount).length > 0 || Object.values(swelloYouTubeByAccount).some(Boolean)
          ? JSON.stringify(Object.fromEntries([...new Set([...Object.keys(youtubeSettingsByAccount), ...Object.keys(swelloYouTubeByAccount).filter(id => swelloYouTubeByAccount[id] === true)])].map(id => {
              const settings = youtubeSettingsByAccount[id];
              return [id, swelloYouTubeByAccount[id] === true ? { mode: "SWELLO_ACCOUNT_DEFAULTS", ...(settings ? { title: settings.title } : {}), madeForKids: false } : settings];
            })))
          : undefined,
      instagramSettingsByAccountJson:
        Object.keys(instagramSettingsByAccount).length > 0 || Object.keys(swelloInstagramByAccount).length > 0
          ? JSON.stringify(Object.fromEntries([...new Set([...Object.keys(instagramSettingsByAccount), ...Object.keys(swelloInstagramByAccount)])].map(id => {
              const native = instagramSettingsByAccount[id] ?? DEFAULT_INSTAGRAM_SETTINGS;
              const choice = swelloInstagramByAccount[id];
              return [id, typeof choice === "boolean" ? { version: 1, native, facebookCrosspost: choice } : native];
            })))
          : undefined,
    });
  }, [
    open,
    existingPostId,
    description,
    hashtags,
    scheduledAt,
    selectedAccounts,
    selectedCampaignId,
    inspirationVideoId,
    persistedVideoId,
    persistedVideoFilename,
    tiktokSettingsByAccount,
    swelloSoundByAccount,
    swelloDefaultsByAccount,
    youtubeSettingsByAccount,
    swelloYouTubeByAccount,
    instagramSettingsByAccount,
    swelloInstagramByAccount,
    persistDraftFields,
  ]);

  // ─── Server autosave for the blank-draft create form ──────────────────────
  // The localStorage net above is hard-disabled once existingPostId is set, so
  // a planner-pre-created draft's create-form fields would otherwise be lost on
  // close. Persist the safe fields to the draft ROW via PATCH /api/posts/[id]
  // (the reference video already PATCHes on pick; this covers caption / script
  // / hashtags / campaign). queueServerDraft diffs against the hydrated baseline
  // so no PATCH fires until the user actually changes something. scheduledAt
  // (past-date 400) and accounts (need targets + compliance) are intentionally
  // excluded — they persist on the explicit "Schedule" submit.
  useEffect(() => {
    if (!isBlankDraftMode) return;
    queueServerDraft({
      description,
      script: script.trim() ? script.trim() : null,
      hashtags: hashtags.trim() ? hashtags.trim() : null,
      campaignId: selectedCampaignId || null,
    });
  }, [
    isBlankDraftMode,
    description,
    script,
    hashtags,
    selectedCampaignId,
    queueServerDraft,
  ]);

  // ─── Real-time updates via SSE ─────────────────────────────────────────────

  const prevStatusRef = useRef(existingPost?.status);
  const { readPost, invalidateReads } = usePostDetailRefresh<ExistingPost>({
    open, postId: existingPostId,
    enabled: !!existingPost && !isRescheduling && ["PUBLISHING", "SCHEDULED", "PENDING_APPROVAL", "REJECTED"].includes(existingPost.status),
    onData: post => {
      setExistingPost(post);
      if (prevStatusRef.current && post.status !== prevStatusRef.current) window.dispatchEvent(new CustomEvent("ripple:planner-refresh"));
      prevStatusRef.current = post.status;
    },
  });

  // Post-mutation refetch used by every save/reschedule/retry/replace handler
  // below. The mutation these follow has ALREADY succeeded — this only reloads
  // the row for display — so a failed or empty-bodied refetch must degrade
  // gracefully (skip the state update, mild toast) instead of throwing
  // "Unexpected end of JSON input" into the handler's own catch block, which
  // used to surface that raw parser text as the user-facing error toast.
  const refetchExistingPost = async (postId: string): Promise<ExistingPost | null> => {
    const data = await readPost(postId);
    if (data === null) {
      toast.error(
        "Saved, but refreshing the post failed. Reload the page to see the latest.",
      );
      return null;
    }
    return data;
  };

  // ─── Phase (the planner column) ───────────────────────────────────────────
  // Owner, 2026-10-17: "Once a post has gone up move the post to posted status
  // but dont force to be there, if the user tries to move it out that should
  // be allowed also on the slideout when you click on a post row". A label
  // only: PATCH { creativePhase } never touches publishing, Swello or credits,
  // so it is offered on every post, published ones included — and on a
  // planned row (a draft with no targets yet, rendered by the create form):
  // owner, 2026-10-17, "why am i not able to chnage the status of a row in the
  // slideout". A brand-new compose has no row yet, so no phase to change.
  // Locked while its PATCH is in flight, as the planner row's pill is.
  const [phaseSaving, setPhaseSaving] = useState(false);
  const handlePhaseChange = async (next: CreativePhase) => {
    if (!existingPost) return;
    const previous = existingPost.creativePhase;
    setExistingPost((p) => (p ? { ...p, creativePhase: next } : p));
    setPhaseSaving(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creativePhase: next }),
      });
      if (!res.ok) {
        const err = (await safeJson(res)) as { error?: string } | null;
        throw new Error(err?.error ?? "Failed to change the phase");
      }
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      setExistingPost((p) => (p ? { ...p, creativePhase: previous } : p));
      toast.error(err instanceof Error ? err.message : "Failed to change the phase");
    } finally {
      setPhaseSaving(false);
    }
  };

  // The ONE phase control, rendered by both the existing-post header and the
  // planned-row (create form) view. Null when there is no row yet.
  const renderPhasePicker = () => {
    if (!existingPost) return null;
    const phase = coerceCreativePhase(existingPost.creativePhase);
    return (
      <StatusPicker current={phase} onSelect={(next) => void handlePhaseChange(next)} disabled={phaseSaving}>
        <span
          data-testid="slideout-phase-pill"
          className={`inline-flex items-center gap-0.5 rounded-sm px-2 py-0.5 text-micro ring-1 ring-inset ring-transparent transition-[box-shadow] duration-state ease-state ${PHASE_PILL_STYLES[phase].className} ${
            phaseSaving ? "opacity-60" : "group-hover/phase:ring-current/50 group-focus-visible/phase:ring-current/50"
          }`}
        >
          {PHASE_PILL_STYLES[phase].label}
          {!phaseSaving && <ChevronDown aria-hidden="true" className="-mr-0.5 h-2.5 w-2.5 opacity-70" />}
        </span>
      </StatusPicker>
    );
  };

  // ─── Save caption/hashtags handler ────────────────────────────────────────

  const handleSaveCaption = async () => {
    if (!existingPost) return;
    setIsSavingCaption(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: editCaption,
          hashtags: editHashtags || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(res.status === 423 ? SWELLO_EDIT_LOCKED : err.error ?? "Failed to update");
      }
      if (isSwelloEditUnconfirmed(res.status, await safeJson(res))) {
        toast.warning(SWELLO_EDIT_UNCONFIRMED);
        return;
      }
      toast.success("Caption updated!");
      setIsEditingCaption(false);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update");
    } finally {
      setIsSavingCaption(false);
    }
  };

  // ─── Save accounts handler ────────────────────────────────────────────────

  const handleSaveAccounts = async () => {
    if (!existingPost || editAccountIds.size === 0) return;
    setIsSavingAccounts(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postToAccountIds: Array.from(editAccountIds),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update accounts");
      }
      const body = await res.json().catch(() => ({} as { creditsAdjustment?: { charged?: number; refunded?: number } }));
      // ⛳ A RETARGET MOVES MONEY — that is what `creditsAdjustment` on the very
      // next line IS. Adding or dropping a platform target reprices the
      // `PREMIUM_POST` charge (0.5/platform, rate table v3), so every credit
      // readout on the page has to re-read. See credits-changed.ts.
      notifyCreditsChanged();
      toast.success(accountsUpdatedToast(body.creditsAdjustment));
      setIsEditingAccounts(false);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update accounts");
    } finally {
      setIsSavingAccounts(false);
    }
  };

  // ─── Save TikTok settings handler ─────────────────────────────────────────
  const handleSaveYouTube = async () => {
    if (!existingPost) return;
    const targets = existingPost.targets.filter(target => existingYouTubeUsesSwello(target) && !["PUBLISHED", "PUBLISHING"].includes(target.status));
    for (const target of targets) {
      if (!existingYouTubeAvailable(target.connectedAccount.id)) return toast.error("Boosted YouTube settings are unavailable for this account. Refresh or choose an eligible account.");
      const settings = editYouTube[target.connectedAccount.id];
      if (!settings?.checked) return toast.error("Confirm the video is public and not made for kids.");
      if (settings.title.trim().length > 100) return toast.error("Keep the YouTube title to 100 characters or fewer.");
    }
    setIsSavingYouTube(true);
    try {
      const response = await fetch(`/api/posts/${existingPost.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ youtubeSettings: Object.fromEntries(targets.map(target => [target.connectedAccount.id, { mode: "SWELLO_ACCOUNT_DEFAULTS", ...(editYouTube[target.connectedAccount.id].title.trim() ? { title: editYouTube[target.connectedAccount.id].title.trim() } : {}), madeForKids: false }])) }) });
      if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error ?? "Failed to update YouTube settings"); }
      toast.success("YouTube settings updated."); setIsEditingYouTube(false);
      const updated = await refetchExistingPost(existingPost.id); if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Failed to update YouTube settings"); }
    finally { setIsSavingYouTube(false); }
  };
  // Persists per-target TikTok settings on an already-scheduled post via the
  // PATCH route's settings-only path (postToAccountIds omitted). The server
  // skips any PUBLISHED/PUBLISHING target, so live posts are never rewritten.

  const handleSaveTikTok = async () => {
    if (!existingPost) return;
    const editableTargets = existingPost.targets.filter(t => t.connectedAccount.platform === "TIKTOK" && !["PUBLISHED", "PUBLISHING"].includes(t.status));
    for (const target of editableTargets.filter(existingUsesSwello)) {
      if (!existingSwelloAvailable(target.connectedAccount.id)) { toast.error("Boosted posting defaults are unavailable for this account. Refresh or choose an eligible account."); return; }
      if (editSwelloDefaults[target.connectedAccount.id] !== true) { toast.error("Confirm each TikTok account’s posting defaults."); return; }
      const sound = editSwelloSound[target.connectedAccount.id] ?? "";
      if (sound !== "" && !tikTokSoundUrlSchema.safeParse(sound).success) { toast.error("Use a canonical HTTPS TikTok music link, or leave this empty."); return; }
    }
    // Validate every account's settings with the same rules the composer uses.
    for (const [accountId, s] of Object.entries(editTiktokByAccount).filter(([id]) => !editableTargets.some(t => t.connectedAccount.id === id && existingUsesSwello(t)))) {
      if (!isTikTokSettingsValid(s)) {
        const t = existingPost.targets.find(
          (x) => x.connectedAccount.id === accountId,
        );
        toast.error(
          `Finish the TikTok settings for ${formatHandle(t?.connectedAccount.username ?? "account")}: pick who can view, and if disclosure is on choose at least one content type.`,
        );
        return;
      }
    }
    setIsSavingTiktok(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tiktokSettings: Object.fromEntries(editableTargets.map(t => [t.connectedAccount.id, existingUsesSwello(t) ? { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: editSwelloSound[t.connectedAccount.id] || null } : editTiktokByAccount[t.connectedAccount.id]])) }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update TikTok settings");
      }
      toast.success("TikTok settings updated!");
      setIsEditingTiktok(false);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update TikTok settings");
    } finally {
      setIsSavingTiktok(false);
    }
  };

  // ─── Save Instagram settings handler ──────────────────────────────────────
  // Persists per-target Instagram Trial Reel settings on an already-scheduled
  // post via the same PATCH settings-only path as TikTok above. No client
  // validation needed — IG settings are ALWAYS valid (trialReel=false is an
  // explicit "normal reel", which the server persists as a NULL column).

  const handleSaveInstagram = async () => {
    if (!existingPost) return;
    for (const [id, choice] of Object.entries(editSwelloInstagram)) {
      if (typeof choice !== "boolean") continue;
      if (!existingInstagramAvailable(id)) return toast.error("Boosted Instagram settings are unavailable for this account. Refresh or choose an eligible account.");
      if (choice && !existingFacebookAvailable(id)) return toast.error("Facebook crossposting is unavailable for this account. Your saved choice has not changed.");
    }
    for (const [id, on] of Object.entries(editTrialReel)) {
      if (on && !(existingInstagramAvailable(id) && existingInstagramAccount(id)?.swelloTrialReelAvailable === true)) return toast.error("Trial reels aren't available for this account. Turn it off to continue.");
    }
    // A trial reel (or turning one off) needs the explicit Facebook value the
    // card shows (C1); only a target whose trial-reel state matters sends it.
    const savedTrialReel = (id: string) => existingPost.targets.some(t => t.connectedAccount.id === id && t.swelloTrialReel === true);
    const instagramBody = (id: string, native: InstagramSettings) => {
      const choice = editSwelloInstagram[id];
      const trial = editTrialReel[id] === true;
      if (trial || savedTrialReel(id)) {
        const account = existingInstagramAccount(id) ?? { boostedFacebookCrosspost: null, swelloFacebookCrosspostAvailable: false };
        return { mode: "SWELLO", facebookCrosspost: previewsFacebookCrosspost(choice, account), ...(trial ? { trialReel: true } : {}) };
      }
      return typeof choice === "boolean" ? { mode: "SWELLO", facebookCrosspost: choice } : native;
    };
    setIsSavingInstagram(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instagramSettings: Object.fromEntries(Object.entries(editInstagramByAccount).map(([id, native]) => [id, instagramBody(id, native)])) }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update Instagram settings");
      }
      toast.success("Instagram settings updated!");
      setIsEditingInstagram(false);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update Instagram settings");
    } finally {
      setIsSavingInstagram(false);
    }
  };

  // ─── Reschedule handler ───────────────────────────────────────────────────

  const handleReschedule = async () => {
    if (!rescheduleDate || !existingPost) return;
    invalidateReads();
    setIsRescheduling(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduledAt: new Date(rescheduleDate).toISOString() }),
      });
      const result = await safeJson<{ error?: string; swello?: string; swelloEdit?: { status?: string; results?: { status?: string }[] } }>(res);
      if (!res.ok) {
        // A refusal can still have saved the new time (held / blocked / refused
        // at Swello): re-read, so the screen shows what is true.
        if (result?.swello) {
          const saved = await refetchExistingPost(existingPost.id);
          if (saved) setExistingPost(saved);
          (onPostUpdated ?? onPostCreated)();
        }
        throw new Error(res.status === 423 ? SWELLO_EDIT_LOCKED : result?.error ?? "Failed to reschedule");
      }
      if (result?.swelloEdit?.status === "DISABLED" || (result?.swelloEdit?.results?.length && result.swelloEdit.results.every(row => row.status === "REFUSED"))) {
        setReschedulePending(false);
        throw new Error("The scheduling service refused this time change. Check the post status before trying again.");
      }
      // A remote edit of a post at Swello is only a request until every result
      // is a confirmed receipt. A first send of a never-sent post (`swello`) is
      // not an edit: its time is saved, and the notice below says what happened.
      const isRemoteEdit = !!result?.swelloEdit || (existingPost.publishTransport === "SWELLO" && !result?.swello);
      const editBody = isRemoteEdit && !result?.swelloEdit ? { ...result, swelloEdit: null } : result;
      const pending = isRemoteEdit && isSwelloEditUnconfirmed(res.status, editBody);
      setReschedulePending(pending);
      // B8: never "rescheduled!" for a held, blocked, refused or unconfirmed save.
      const notice = boostedSaveNotice(res.status, editBody, "Post rescheduled!");
      toast[notice.tone](notice.message);
      if (!pending) setShowReschedule(false);
      // Re-fetch post data
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reschedule");
    } finally {
      setIsRescheduling(false);
    }
  };

  // ─── Self-approve (release a post the creator held themselves) ────────────
  //
  // The counterpart of the brand's Approve button. `/self-approve` refuses
  // anything that is not the caller's OWN post carrying
  // `creatorRequireApproval = true`, and 403s if a brand currently gates it —
  // so this button can never release a brand-held post no matter what the
  // client sends.
  const handleSelfApprove = async () => {
    if (!existingPost) return;
    setIsSelfApproving(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}/self-approve`, {
        method: "POST",
      });
      const body = await safeJson<{ error?: string; code?: string; earliestAt?: string; swello?: string; scheduleWarning?: string; held?: boolean }>(res);
      if (!res.ok) {
        // Too late (taken off the schedule) or under 3 hours out: the post is
        // still held. Say so, and open the time picker so the next step is one
        // click away instead of a dead end.
        if (body?.code === "BOOSTED_APPROVAL_TOO_LATE" || body?.code === "BOOSTED_MIN_LEAD_TIME") {
          const earliest = body.earliestAt ? new Date(body.earliestAt) : null;
          setRescheduleDate(format(earliest && Number.isFinite(earliest.getTime()) ? earliest : new Date(existingPost.scheduledAt), "yyyy-MM-dd'T'HH:mm"));
          setShowReschedule(true);
          const reread = await refetchExistingPost(existingPost.id);
          if (reread) setExistingPost(reread);
          (onPostUpdated ?? onPostCreated)();
        }
        throw new Error(body?.error ?? "Failed to approve");
      }
      // Approving a post already at Swello sends nothing new: it only opens the
      // posting gate. Anything else the approval sent is reported as it is.
      const notice = boostedSaveNotice(
        res.status,
        body,
        body?.swello === "AT_SWELLO"
          ? "Approved. Your post stays scheduled with the posting partner and posts at its scheduled time."
          : hasExplicitSwelloConsent ? "Approved. Scheduling status will update here." : "Approved. This post is scheduled to publish.",
      );
      toast[notice.tone](notice.message);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to approve");
    } finally {
      setIsSelfApproving(false);
    }
  };

  // ─── Resubmit a DENIED post for review ───────────────────────────────────
  //
  // Owner 2026-07-30: "The user can resubmit the video through the post planner
  // slide out and then resubmit the video, re-copy the link of the video and
  // send it again for review."
  //
  // ONE PATCH, carrying ONE field: `{ resubmitForReview: true }`.
  //
  // ── WHAT THIS USED TO SEND, AND WHY IT WAS WRONG (owner, 2026-07-31) ──────
  // It used to send `{ status: "SCHEDULED", creatorRequireApproval: true }` and
  // lean on the SECOND field to make `postNeedsApproval` bounce the post back
  // to PENDING_APPROVAL. The re-hold was therefore EMERGENT — a side effect of
  // a flag the client chose to include — and the door it left open was the
  // owner's second bug: any plain `{ status: "SCHEDULED" }` PATCH moved a
  // DENIED post straight onto the schedule with nobody re-reviewing it.
  //
  // `REJECTED → SCHEDULED` is no longer in `USER_TRANSITIONS` at all. The route
  // now owns all three rules, so the client cannot get them wrong and a crafted
  // request cannot skip them:
  //   1. it REFUSES (409) unless the video actually changed — the button below
  //      is disabled with the same predicate, so this is the backstop;
  //   2. it lands the post at PENDING_APPROVAL unconditionally;
  //   3. it guarantees an exit from that hold — persisting
  //      `creatorRequireApproval: true` itself when no brand owns the gate
  //      (a row parked at PENDING_APPROVAL with that column null is the
  //      stranded shape: /self-approve 404s on it), and writing nothing when a
  //      brand does, so the brand's /approve stays the only door.
  const handleResubmitForReview = async () => {
    if (!existingPost || isResubmitting) return;
    setIsResubmitting(true);
    try {
      const brandGated = !!existingPost.campaign?.brandId;
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resubmitForReview: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to resubmit");
      }
      // Re-read rather than trusting the PATCH echo: whether the row landed at
      // PENDING_APPROVAL or SCHEDULED is the GATE's decision, and the copy the
      // creator sees next must reflect what was actually persisted.
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      toast.success(
        brandGated
          ? "Sent back to the brand for review."
          : "Sent back for review. Share the review link again.",
      );
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to resubmit");
    } finally {
      setIsResubmitting(false);
    }
  };

  // ─── Change the creator hold on an EXISTING post ──────────────────────────
  //
  // The compose form's toggle only ever decided the hold for a post being
  // CREATED. This is its counterpart for a post that already exists, and it is
  // the whole owner bug: turning approval on afterwards used to be impossible,
  // so the post's review page kept reporting "No approval needed".
  //
  // One field, one PATCH. The route owns every consequence — holding a
  // SCHEDULED post and cancelling its live publish job, or releasing a self-held
  // one and re-enqueueing it — and refuses (403) if a BRAND currently gates the
  // post. Nothing is decided client-side; we re-read the row afterwards and
  // render whatever the server persisted, so a refusal leaves the control
  // showing the true state rather than an optimistic lie.
  const handleToggleRequireApproval = async (next: boolean) => {
    if (!existingPost || isSavingRequireApproval) return;
    setIsSavingRequireApproval(true);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorRequireApproval: next }),
      });
      const body = await safeJson<{ error?: string; code?: string; swello?: string; scheduleWarning?: string; held?: boolean }>(res);
      if (!res.ok) {
        throw new Error(body?.error ?? "Failed to update approval setting");
      }
      // Spec §2.8: the toggle is a Ripple setting. On a post at Swello it only
      // holds or releases the posting gate; it never touches the schedule.
      const notice = boostedSaveNotice(
        res.status,
        body,
        next
          ? "Approval required. This post is held until you approve it."
          : body?.swello === "AT_SWELLO"
          ? "Approval no longer required. Your post stays scheduled with the posting partner and posts at its scheduled time."
          : hasExplicitSwelloConsent ? "Approval no longer required. Scheduling status will update here." : "Approval no longer required. This post is scheduled to publish.",
      );
      toast[notice.tone](notice.message);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update approval setting",
      );
      // Re-read so the control snaps back to the persisted value after a
      // refusal instead of keeping the state the user just clicked.
      const reverted = await refetchExistingPost(existingPost.id);
      if (reverted) setExistingPost(reverted);
    } finally {
      setIsSavingRequireApproval(false);
    }
  };

  /**
   * The ONE onChange behind BOTH renderings of the creator hold.
   *
   * A post that already exists persists immediately, through
   * `handleToggleRequireApproval` above — there is deliberately no second PATCH
   * implementation here. That matters most for the shape the owner actually
   * hit: a planner-created draft row (targets 0) renders the COMPOSE form, so
   * before this change the only control on screen was the local-state one, and
   * flipping it then closing the slide-out without pressing Schedule threw the
   * change away silently.
   *
   * The server handles a flag-only PATCH on a target-less draft correctly in
   * both directions: raising it holds the row (nothing to demote, no job to
   * cancel), and dropping it releases the row WITHOUT minting a publish job —
   * `releaseEligible` in PATCH /api/posts/[id] requires `targets > 0`, so a
   * draft just drops the hold.
   *
   * A post with no row yet has nothing to PATCH; it writes local state, and the
   * submit body carries the value.
   */
  const handleRequireApprovalChange = (next: boolean) => {
    if (existingPost) {
      void handleToggleRequireApproval(next);
      return;
    }
    setRequireApproval(next);
  };

  // ─── Retry single target handler ──────────────────────────────────────────

  const handleRetryTarget = async (targetId: string) => {
    if (!existingPost) return;
    setRetryingTargetId(targetId);
    try {
      const res = await fetch(`/api/posts/${existingPost.id}/retry-target`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Retry failed");
      }
      // The retry is ENQUEUED to the worker (202), not published inline — the
      // target moves to PUBLISHING and settles to PUBLISHED/FAILED in the
      // background. Refetch shows PUBLISHING; the terminal status lands on a
      // later refetch / SSE event.
      toast.success("Posting… we'll update the status here shortly.");
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Retry failed");
      // Re-fetch to get updated logs
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
    } finally {
      setRetryingTargetId(null);
    }
  };

  // ─── Video replace handlers ───────────────────────────────────────────────

  const handleReplaceFile = async (replaceFile: File) => {
    if (!existingPost) return;
    // Same transport for both, but a post that had no video is being
    // ATTACHED to, not replaced — "Video replaced!" on a first attach reads
    // like something was overwritten.
    const wasAttach = !existingPost.video;
    setIsReplacing(true);
    setReplaceProgress(0);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    try {
      // Multipart + concurrency for large files, single PUT for small ones —
      // the shared uploader picks. Byte progress maps to 0-98 and the last 2%
      // covers the PATCH below, so the bar can't sit at 100% while the post is
      // still being updated.
      const { videoId } = await uploadVideoFile(
        replaceFile,
        {
          signal: controller.signal,
          onProgress: (pct) => setReplaceProgress(Math.round(pct * 0.98)),
        },
      );

      const patchRes = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      if (!patchRes.ok) throw new Error("Failed to update post");
      setReplaceProgress(100);

      toast.success(wasAttach ? "Video attached!" : "Video replaced!");
      setShowReplace(false);
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
    } catch (err) {
      // A cancel is a user action, not a failure — never toast it as an error.
      if (!isUploadCancelled(err)) {
        toast.error(
          err instanceof Error
            ? err.message
            : wasAttach
              ? "Failed to attach video"
              : "Failed to replace video",
        );
      }
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setIsReplacing(false);
      setReplaceProgress(0);
    }
  };

  const handleReplaceDrive = async () => {
    if (!replaceDriveUrl.trim() || !existingPost) return;
    const wasAttach = !existingPost.video;
    setIsReplacing(true);
    try {
      const driveRes = await fetch("/api/videos/from-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driveUrl: replaceDriveUrl }),
      });
      if (!driveRes.ok) throw new Error("Failed to download from Drive");
      const { videoId } = await driveRes.json();

      const patchRes = await fetch(`/api/posts/${existingPost.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      if (!patchRes.ok) throw new Error("Failed to update post");

      toast.success(
        wasAttach ? "Video attached from Drive!" : "Video replaced from Drive!",
      );
      setShowReplace(false);
      setReplaceDriveUrl("");
      const updated = await refetchExistingPost(existingPost.id);
      if (updated) setExistingPost(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to replace video");
    } finally {
      setIsReplacing(false);
    }
  };

  // ─── Blank-draft early attach (mint review link under the upload) ─────────
  // Create-form file pick used to keep the File local until Schedule submit,
  // so syncReviewLinkForPost never ran and ReviewLinkShare had nothing to show.
  // Mirror the replace path: upload + PATCH videoId immediately, then refetch
  // so existingPost.reviewLink lands under the video (owner: "right underneath
  // the video upload"). Stay in create form (isBlankDraftMode keys on targets,
  // not video) so Schedule / accounts remain available.
  const patchBlankDraftVideoId = async (videoId: string, filename: string | null) => {
    if (!existingPostId) throw new Error("Missing draft post");
    const patchRes = await fetch(`/api/posts/${existingPostId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId }),
    });
    if (!patchRes.ok) {
      const err = await patchRes.json().catch(() => ({}));
      throw new Error(
        typeof err.error === "string" ? err.error : "Failed to attach video",
      );
    }
    const patchBody = (await patchRes.json().catch(() => ({}))) as {
      reviewLink?: ExistingPost["reviewLink"];
    };
    setPersistedVideoId(videoId);
    setSwelloSoundByAccount({});
    setPersistedVideoFilename(filename);
    setFile(null);
    // Show the minted public URL under the upload immediately from the PATCH
    // payload (GET strips raw columns and returns the same derived surface).
    // Refetch still runs to hydrate full video metadata; if it fails, this
    // optimistic state keeps ReviewLinkShare visible.
    setExistingPost((prev) =>
      prev
        ? {
            ...prev,
            video: {
              id: videoId,
              filename: filename ?? prev.video?.filename ?? "Video",
              sizeBytes: prev.video?.sizeBytes ?? "0",
              mimeType: prev.video?.mimeType ?? "video/mp4",
            },
            reviewLink: patchBody.reviewLink ?? prev.reviewLink,
          }
        : prev,
    );
    const updated = await refetchExistingPost(existingPostId);
    if (updated) setExistingPost(updated);
    (onPostUpdated ?? onPostCreated)();
  };

  // "Remove uploaded video" (the rehydrated-upload card's X) used to only
  // clear local state (setPersistedVideoId(null) / setPersistedVideoFilename
  // (null)) — the video stayed attached server-side and, since the early
  // attach above mints a public review link the moment the upload finishes,
  // the review URL kept resolving live even though the UI showed no video.
  // Actually detach: PATCH videoId:null so the server nulls
  // ScheduledPost.videoId — resolveReviewLink re-checks videoId at request
  // time (see lib/review-link/resolve.ts), so nulling it here is sufficient
  // to make the public URL dead immediately; no lib/review-link/** change
  // needed. Mirrors patchBlankDraftVideoId's request/refetch shape above.
  const handleRemoveUploadedVideo = async () => {
    if (!existingPostId || isRemovingVideo) return;
    setIsRemovingVideo(true);
    try {
      const patchRes = await fetch(`/api/posts/${existingPostId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: null }),
      });
      if (!patchRes.ok) {
        const err = await patchRes.json().catch(() => ({}));
        throw new Error(
          typeof err.error === "string" ? err.error : "Failed to remove video",
        );
      }
      const patchBody = (await patchRes.json().catch(() => ({}))) as {
        reviewLink?: ExistingPost["reviewLink"];
      };
      setPersistedVideoId(null);
      setSwelloSoundByAccount({});
      setPersistedVideoFilename(null);
      resetSwelloInstagram();
      setExistingPost((prev) =>
        prev
          ? { ...prev, video: null, reviewLink: patchBody.reviewLink ?? null }
          : prev,
      );
      const updated = await refetchExistingPost(existingPostId);
      if (updated) setExistingPost(updated);
      (onPostUpdated ?? onPostCreated)();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove video");
    } finally {
      setIsRemovingVideo(false);
    }
  };

  const handleBlankDraftFileUpload = async (uploadFile: File) => {
    if (!existingPostId || !existingPost) return;
    // Guard against a second pick/drop landing mid-upload (e.g. two rapid
    // file selections before the dropzone/input below re-render disabled) —
    // without this, both calls interleave their own
    // presign+PUT+patchBlankDraftVideoId sequences against the same draft.
    if (isUploading) return;
    setFile(uploadFile);
    setPersistedVideoId(null);
    setPersistedVideoFilename(null);
    setNeedsReattachVideo(false);
    setIsUploading(true);
    setUploadProgress(0);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    try {
      // Large files go out as concurrent multipart parts; the bar below now
      // tracks real aggregated bytes. Byte progress maps to 0-98 (it used to be
      // scaled by `* 90`, so a fully-transferred file showed 90%) and the last
      // 2% is the draft PATCH that follows.
      const { videoId } = await uploadVideoFile(
        uploadFile,
        {
          signal: controller.signal,
          onProgress: (pct) => setUploadProgress(Math.round(pct * 0.98)),
        },
      );

      await patchBlankDraftVideoId(videoId, uploadFile.name);
      setUploadProgress(100);
      toast.success("Video attached");
    } catch (err) {
      setFile(null);
      // Cancelling is a user action — show a neutral acknowledgement, never an
      // error toast claiming the upload failed.
      if (isUploadCancelled(err)) {
        toast.info("Upload cancelled");
      } else {
        toast.error(err instanceof Error ? err.message : "Failed to attach video");
      }
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleBlankDraftDriveAttach = async () => {
    if (!driveUrl.trim() || !existingPostId || !existingPost) return;
    setIsUploading(true);
    setUploadProgress(10);
    const progressInterval = setInterval(() => {
      setUploadProgress((prev) => Math.min(prev + 8, 85));
    }, 500);
    try {
      const driveRes = await fetch("/api/videos/from-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driveUrl }),
      });
      if (!driveRes.ok) {
        const d = await driveRes.json().catch(() => ({}));
        throw new Error(d.error || "Failed to download from Google Drive");
      }
      const { videoId, filename } = await driveRes.json();
      setUploadProgress(95);
      await patchBlankDraftVideoId(
        videoId,
        typeof filename === "string" ? filename : "Drive video",
      );
      setUploadProgress(100);
      setDriveUrl("");
      toast.success("Video attached from Drive");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to attach video");
    } finally {
      clearInterval(progressInterval);
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  // ─── Video preview URL management ──────────────────────────────────────────

  useEffect(() => {
    if (!file) {
      setVideoPreviewUrl(null);
      setVideoThumbUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setVideoPreviewUrl(url);
    setVideoThumbUrl(null);

    const vid = document.createElement("video");
    vid.preload = "auto";
    vid.muted = true;
    vid.playsInline = true;
    vid.src = url;

    const handleLoaded = () => { vid.currentTime = 0.1; };
    const handleSeeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        canvas.getContext("2d")?.drawImage(vid, 0, 0);
        setVideoThumbUrl(canvas.toDataURL("image/jpeg", 0.8));
      } catch { /* no thumbnail */ }
    };
    vid.addEventListener("loadeddata", handleLoaded);
    vid.addEventListener("seeked", handleSeeked);

    return () => {
      vid.removeEventListener("loadeddata", handleLoaded);
      vid.removeEventListener("seeked", handleSeeked);
      vid.src = "";
      URL.revokeObjectURL(url);
    };
  }, [file]);

  // ─── Handlers ─────────────────────────────────────────────────────────────

  const toggleAccount = (id: string) => {
    const next = new Set(selectedAccounts);
    if (next.has(id)) {
      // Required platforms (owner request 2026-07-22): forced ON — the
      // creator can't deselect a connected account whose platform this
      // campaign requires. Visibility-only elsewhere; THIS is the one place
      // enforcement is a real (soft) lock, matching the brief's "forced-on
      // with clear UI" instruction for a per-creator-configurable picker.
      if (isRequiredAccount(id)) return;
      if (next.size <= 1) return; // Must keep at least one
      next.delete(id);
      setSwelloSoundByAccount(prev => { const copy = { ...prev }; delete copy[id]; return copy; });
      setSwelloDefaultsByAccount(prev => { const copy = { ...prev }; delete copy[id]; return copy; });
      setSwelloYouTubeByAccount(prev => { const copy = { ...prev }; delete copy[id]; return copy; });
      setSwelloInstagramByAccount(prev => { const copy = { ...prev }; delete copy[id]; return copy; });
      setSwelloTrialReelByAccount(prev => { const copy = { ...prev }; delete copy[id]; return copy; });
      // Drop TikTok settings for an account that's no longer selected
      setTiktokSettingsByAccount((prev) => {
        if (!(id in prev)) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
      // Drop Instagram settings too — deselect + reselect must re-seed the
      // defaults (trial OFF), never retain a stale trial flag.
      setInstagramSettingsByAccount((prev) => {
        if (!(id in prev)) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    } else {
      next.add(id);
      // Seed default settings if it's a TikTok account
      const acc = validAccounts.find((a) => a.id === id);
      if (acc?.platform === "TIKTOK") {
        setTiktokSettingsByAccount((prev) =>
          id in prev ? prev : { ...prev, [id]: { ...DEFAULT_TIKTOK_SETTINGS } },
        );
      }
      // Seed Instagram defaults (trial reel OFF — a normal reel) so the IG
      // card renders with explicit state. Pre-selected accounts that never
      // pass through here fall back to the same defaults at render/submit.
      if (acc && shouldShowInstagramSettings(acc.platform)) {
        setInstagramSettingsByAccount((prev) =>
          id in prev
            ? prev
            : { ...prev, [id]: { ...DEFAULT_INSTAGRAM_SETTINGS } },
        );
      }
    }
    setSelectedAccounts(next);
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile?.type.startsWith("video/")) {
      resetSwelloInstagram();
      // Blank-draft: attach immediately so the public review URL mints under
      // the upload. Brand-new composer (no draft id) keeps the File local
      // until Schedule submit, unchanged.
      if (isBlankDraftMode) {
        void handleBlankDraftFileUpload(droppedFile);
        return;
      }
      // Re-attaching a file invalidates the previously-uploaded reference —
      // the new file becomes the source of truth on submit.
      setPersistedVideoId(null);
      setPersistedVideoFilename(null);
      setNeedsReattachVideo(false);
      setFile(droppedFile);
      setSwelloSoundByAccount({});
    } else {
      toast.error("Please drop a valid video file.");
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile?.type.startsWith("video/")) {
      resetSwelloInstagram();
      if (isBlankDraftMode) {
        void handleBlankDraftFileUpload(selectedFile);
        return;
      }
      setPersistedVideoId(null);
      setPersistedVideoFilename(null);
      setNeedsReattachVideo(false);
      setFile(selectedFile);
      setSwelloSoundByAccount({});
    } else {
      toast.error("Please select a valid video file.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Codex HIGH 7: when the slideout opened with `existingPostId` set
    // but the GET hasn't resolved yet, `existingPost` is null → the
    // blankDraftId branch below evaluates falsy and the submit takes
    // the POST path, creating a SECOND row for one user action. Block
    // submit until the draft finishes loading.
    if (existingPostId && !existingPost) {
      toast.info("Loading the existing draft. Try saving again in a second.");
      return;
    }

    // Codex stop-gate: the submit must not RACE the creator-hold PATCH.
    //
    // On a row that already exists, the toggle persists through its own
    // `handleToggleRequireApproval` PATCH and only refreshes `existingPost`
    // AFTER that round-trip resolves. For the whole in-flight window
    // `persistedRequireApproval` — and therefore `effectiveRequireApproval`,
    // which the submit body carries — still reads the PRE-flip value. Saving in
    // that window writes the stale flag and clobbers the flip that is still in
    // flight, silently un-holding a post the creator had just held.
    //
    // That is the exact defect this feature has now been fixed for three times
    // (#1198 → #1199 → #1201), reachable again through timing alone, so this
    // refuses rather than races. The two toggles were already gated on
    // `isSavingRequireApproval` (their `disabled` props); the submit was not.
    //
    // Guarded in the HANDLER, and deliberately NOT by disabling the submit
    // button. Two reasons. The button's own comment (see its `disabled` prop)
    // records a prior decision to keep it clickable so every refusal arrives as
    // a specific toast rather than a dead control with no explanation — a
    // silently-disabled button had left users stuck "after entering all their
    // info". And a `<form>` submits on Enter from a focused input regardless of
    // the button's state, so disabling it would not close the window anyway.
    // The PATCH is one round-trip, so this is a brief and self-explaining wait.
    if (isSavingRequireApproval) {
      toast.info("Saving the approval setting. Try again in a moment.");
      return;
    }

    if (uploadMode === "file" && !file && !persistedVideoId) {
      return toast.error("Please select a video file.");
    }
    if (uploadMode === "drive" && !driveUrl.trim()) {
      return toast.error("Please enter a Google Drive link.");
    }
    if (selectedAccounts.size === 0) {
      // ⛳ SAYS WHICH RAIL IS EMPTY when there was nothing to select. The
      // server refuses this either way (`accountIds` is `.min(1)` in
      // app/api/posts/route.ts's `createSchema`), so this is the advice, not
      // the enforcement — and "select at least one account" is impossible
      // advice on a boosted deal with no partner handles.
      return toast.error(
        noAccountsSelectedNotice({
          rail: listRail,
          railEmpty: validAccounts.length === 0,
        }),
      );
    }
    if (!scheduledAt) {
      return toast.error("Please select a schedule time.");
    }

    const scheduleDate = new Date(scheduledAt);
    if (isNaN(scheduleDate.getTime()) || scheduleDate <= new Date()) {
      return toast.error("Schedule time must be in the future.");
    }
    // The boosted floor, said before the round trip. The server enforces the
    // same rule from the same constant — this is convenience, not enforcement.
    if (leadTimeWarning) {
      return toast.error(leadTimeWarning);
    }

    // TikTok compliance: every selected TikTok account must have all
    // required settings filled in (privacy + interaction + disclosure).
    // Per TikTok content sharing guidelines, no field has a default value.
    const tiktokAccountIds = Array.from(selectedAccounts).filter((id) => {
      const acc = validAccounts.find((a) => a.id === id);
      return acc?.platform === "TIKTOK";
    });
    for (const id of tiktokAccountIds) {
      const s = tiktokSettingsByAccount[id];
      const acc = validAccounts.find((a) => a.id === id);
      if (acc && usesSwelloDefaults(acc)) {
        if (swelloDefaultsByAccount[id] !== true) return toast.error(`TikTok ${formatHandle(acc.username)}: confirm this account’s posting defaults.`);
        if (swelloSoundByAccount[id] && !tikTokSoundUrlSchema.safeParse(swelloSoundByAccount[id]).success) return toast.error("Use a canonical HTTPS TikTok music link, or leave this empty.");
        continue;
      }
      if (!s || !isTikTokSettingsValid(s)) {
        return toast.error(
          `TikTok ${formatHandle(acc?.username ?? id)}: please pick a privacy level for this account.`,
        );
      }
      // CSG Point 1: a video longer than the creator's
      // max_video_post_duration_sec can't be posted to that TikTok account.
      if (tiktokTooLongByAccount[id]) {
        return toast.error(
          `TikTok ${formatHandle(acc?.username ?? id)}: this video is longer than the account allows. Trim it or deselect this account.`,
        );
      }
      // Capabilities could not be read, so any privacyLevelOptions still on
      // this post are STALE — they were written by an earlier successful
      // fetch. Refuse rather than publish against them, and name the real
      // remedy: this is a reconnect, not a privacy choice.
      if (tiktokCapabilityUnavailable[id]) {
        return toast.error(
          `TikTok ${formatHandle(acc?.username ?? id)}: couldn't load this account's settings. Reconnect it, or deselect it for now.`,
        );
      }
    }

    // YouTube compliance — every YouTube account needs title, privacy,
    // and an explicit made-for-kids choice (COPPA). Same pattern as
    // TikTok above; the server-side validator in /api/posts mirrors
    // these rules so a crafted request can't bypass them.
    const youtubeAccountIds = Array.from(selectedAccounts).filter((id) => {
      const acc = validAccounts.find((a) => a.id === id);
      return acc?.platform === "YOUTUBE";
    });

    // Instagram — no validation loop needed (IG settings are always valid;
    // a missing entry simply publishes a normal reel). The id list is only
    // used to decide whether to send `instagramSettings` in the body.
    const instagramAccountIds = Array.from(selectedAccounts).filter((id) => {
      const acc = validAccounts.find((a) => a.id === id);
      return !!acc && shouldShowInstagramSettings(acc.platform);
    });
    for (const id of instagramAccountIds) {
      const choice = swelloInstagramByAccount[id];
      const account = validAccounts.find(a => a.id === id)!;
      if (typeof choice !== "boolean") continue;
      if (!instagramSwelloAvailable(account)) return toast.error("Boosted Instagram settings are unavailable for this account. Refresh or choose an eligible account.");
      if (choice && account.swelloFacebookCrosspostAvailable !== true) return toast.error("Facebook crossposting is unavailable for this account. Your saved choice has not changed.");
    }
    for (const id of instagramAccountIds) {
      const account = validAccounts.find(a => a.id === id)!;
      if (swelloTrialReelByAccount[id] === true && !(instagramSwelloAvailable(account) && account.swelloTrialReelAvailable === true)) return toast.error("Trial reels aren't available for this account. Turn it off to continue.");
    }
    for (const id of youtubeAccountIds) {
      const acc = validAccounts.find((a) => a.id === id);
      const s = youtubeSettingsByAccount[id] ?? {
        ...DEFAULT_YOUTUBE_SETTINGS,
        title: description.slice(0, 95),
      };
      if (acc && (youtubeSwelloAvailable(acc) || swelloYouTubeByAccount[id] === true)) {
        if (!youtubeSwelloAvailable(acc)) return toast.error("Boosted YouTube settings are unavailable for this account. Refresh or choose an eligible account.");
        if (swelloYouTubeByAccount[id] !== true) return toast.error("Confirm the video is public and not made for kids.");
        if (swelloYouTubeTitle(id).trim().length > 100) return toast.error("Keep the YouTube title to 100 characters or fewer.");
        continue;
      }
      if (!isYouTubeSettingsValid(s)) {
        if (s.madeForKids === null) {
          return toast.error(
            `YouTube ${formatHandle(acc?.username ?? id)}: pick "Made for kids?" before scheduling. Required by COPPA.`,
          );
        }
        return toast.error(
          `YouTube ${formatHandle(acc?.username ?? id)}: please fill in title + visibility before scheduling.`,
        );
      }
    }

    try {
      setIsUploading(true);
      setUploadProgress(10);

      let videoId: string;

      if (uploadMode === "drive") {
        const progressInterval = setInterval(() => {
          setUploadProgress((prev) => Math.min(prev + 8, 85));
        }, 500);

        try {
          const driveRes = await fetch("/api/videos/from-drive", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ driveUrl }),
          });
          if (!driveRes.ok) {
            const d = await driveRes.json();
            throw new Error(d.error || "Failed to download from Google Drive");
          }
          ({ videoId } = await driveRes.json());
        } finally {
          clearInterval(progressInterval);
        }
      } else if (persistedVideoId && !file) {
        // Reusing a previously-uploaded video that survived a refresh.
        // No presign / no PUT — the bytes already live in Supabase.
        videoId = persistedVideoId;
        setUploadProgress(85);
      } else {
        // Was a plain `fetch` PUT with NO progress at all — the bar jumped
        // 10 -> 40 -> 90 regardless of how many bytes had actually moved. Now
        // the shared uploader reports real aggregated bytes (and uses
        // concurrent multipart for large files). Bytes map to 0-90; the
        // remaining 10% is the schedule POST that follows.
        const controller = new AbortController();
        uploadAbortRef.current = controller;
        try {
          ({ videoId } = await uploadVideoFile(
            file!,
            {
              signal: controller.signal,
              onProgress: (pct) => setUploadProgress(Math.round(pct * 0.9)),
            },
          ));
        } finally {
          if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
        }

        // Persist the videoId NOW — before the schedule POST runs. This
        // closes the "upload succeeded, schedule failed, refresh, re-upload
        // wastes bandwidth" loop. Retry on submit will reuse this id.
        setPersistedVideoId(videoId);
        setPersistedVideoFilename(file!.name);
      }

      setUploadProgress(90);
      setIsSubmitting(true);

      // Blank-draft mode: the planner pre-created an empty ScheduledPost
      // row when the user clicked "+ Add" so the row appears immediately.
      // The slideout opened with existingPostId set — we render the full
      // create form (see the SlideoutPanel branch below) and on submit
      // we PATCH that draft row instead of POSTing a new one, otherwise
      // we'd end up with two rows for one user action.
      // NOT keyed on description: the create form now autosaves the caption to
      // the draft row, so a saved caption must NOT flip this to a POST (which
      // would create a duplicate row). isBlankDraftMode is the single source of
      // truth for "this is the pre-created draft row → PATCH it".
      const blankDraftId = isBlankDraftMode ? existingPostId : null;

      const postRes = await fetch(
        blankDraftId ? `/api/posts/${blankDraftId}` : "/api/posts",
        {
          method: blankDraftId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            description,
            ...(script.trim() ? { script: script.trim() } : {}),
            ...(hashtags.trim() ? { hashtags: hashtags.trim() } : {}),
            scheduledAt: scheduleDate.toISOString(),
            // POST uses `accountIds`; PATCH uses `postToAccountIds` per its
            // schema. Send the right key for the chosen verb.
            ...(blankDraftId
              ? { postToAccountIds: Array.from(selectedAccounts) }
              : { accountIds: Array.from(selectedAccounts) }),
            campaignId,
            // `recordWarmup` is a `const false` (see its declaration), so this
            // has always sent `false`. The conjunction used to read `isPro &&
            // …`; that identifier was renamed to `softwareFeatures` on
            // 2026-08-15, and warmup is emphatically NOT a software feature —
            // so the dead guard is dropped rather than left reading as though
            // LITE's widened access could switch the phone farm on.
            recordWarmup,
            runWarmup,
            // A held post ignores postNow server-side (needsLeadTime forces a
            // 5-minute floor); send the honest value so the request matches
            // what the UI showed.
            postNow: postNowMode && !premiumRail && !creatorHoldActive,
            // Per-post creator self-hold. Sent on BOTH verbs — this one body
            // serves `POST /api/posts` and the blank-draft
            // `PATCH /api/posts/{id}` — because the PATCH path is the primary
            // compose path whenever PLANNER_OPTIMISTIC_DRAFTS is on (it is, by
            // default). Suppressed on a brand-managed campaign so the request
            // carries no flag the server would ignore anyway.
            ...(brandApprovalManaged
              ? {}
              : { creatorRequireApproval: effectiveRequireApproval }),
            // ⛳ THE CHOSEN RAIL. Sent as a BOOLEAN on any boosted deal, never
            // omitted-when-false: the server resolves an ABSENT choice with
            // `?? true`, so omitting it on a normal pick would silently put the
            // post back on the boosted rail and charge for it. A normal deal
            // still sends nothing at all — it has no choice to express.
            ...(campaignBoosted ? { premiumRail } : {}),
            // Only send tiktokSettings if any TikTok account is selected.
            // Each entry is keyed by connectedAccountId; the backend validates
            // every TIKTOK accountId has a matching entry.
            ...(tiktokAccountIds.length > 0
              ? { tiktokSettings: { ...tiktokSettingsByAccount, ...Object.fromEntries(tiktokAccountIds.filter(id => validAccounts.some(a => a.id === id && usesSwelloDefaults(a))).map(id => [id, { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: swelloSoundByAccount[id] || null }])) } }
              : {}),
            // Same pattern for YouTube. Sends only entries we actually
            // populated (defaults stay client-side) so unknown account
            // ids never leak into the body.
            ...(youtubeAccountIds.length > 0
              ? {
                  youtubeSettings: Object.fromEntries(
                    youtubeAccountIds
                      .map((id) => [id, swelloYouTubeByAccount[id] === true ? { mode: "SWELLO_ACCOUNT_DEFAULTS", ...(swelloYouTubeTitle(id).trim() ? { title: swelloYouTubeTitle(id).trim() } : {}), madeForKids: false } : youtubeSettingsByAccount[id]] as const)
                      .filter(
                        ([, s]) => s && ("mode" in s || isYouTubeSettingsValid(s)),
                      ),
                  ),
                }
              : {}),
            // Instagram Trial Reel settings — only when an IG account is
            // selected. Pre-selected accounts that never passed through
            // toggleAccount have no state entry; they fall back to the
            // defaults (trial OFF) so the server persists null (normal
            // reel), exactly matching what the IG card displayed.
            ...(instagramAccountIds.length > 0
              ? {
                  instagramSettings: Object.fromEntries(
                    instagramAccountIds.map(
                      (id) =>
                        [
                          id,
                          // A trial reel carries the Facebook value the card shows (C1).
                          swelloTrialReelByAccount[id] === true ? { mode: "SWELLO", facebookCrosspost: previewsFacebookCrosspost(swelloInstagramByAccount[id], validAccounts.find(a => a.id === id)!), trialReel: true } :
                          typeof swelloInstagramByAccount[id] === "boolean" ? { mode: "SWELLO", facebookCrosspost: swelloInstagramByAccount[id] } : instagramSettingsByAccount[id] ?? {
                            ...DEFAULT_INSTAGRAM_SETTINGS,
                          },
                        ] as const,
                    ),
                  ),
                }
              : {}),
          }),
        },
      );

      if (!postRes.ok) {
        const d = await postRes.json().catch(() => ({}));
        const errMsg = typeof d.error === "string" ? d.error : JSON.stringify(d.error ?? d);
        throw new Error(errMsg || "Failed to schedule post");
      }

      // B8: a Boosted save answers with its outcome beside the row.
      const savedBody = await safeJson<unknown>(postRes);
      const savedNotice = boostedSaveNotice(postRes.status, savedBody, "");
      setUploadProgress(100);
      submittedRef.current = true;
      // ⛳ THE OWNER'S PATH. Scheduling onto a boosted deal posts a
      // `PREMIUM_POST` debit inside the same transaction as the row, so by the
      // time this line runs the balance has already moved. AFTER the `!postRes.ok`
      // throw above — a 402 refusal spent nothing.
      notifyCreditsChanged();
      clearDraft();
      // TikTok content sharing guidelines (Point 5): notify users that the
      // content may take a few minutes to process and become visible. For
      // mixed posts including TikTok, surface this immediately on submit.
      const hasTikTok = tiktokAccountIds.length > 0;
      if (savedNotice.tone !== "success") {
        // Held, blocked, refused or unconfirmed: the honest sentence, never
        // "Locked in". The post exists either way.
        toast[savedNotice.tone](savedNotice.message);
      } else if (hasTikTok) {
        toast.success(
          "Scheduled! Once published, it may take a few minutes for the content to process and be visible on your TikTok profile.",
        );
      } else {
        const SCHEDULE_MESSAGES = [
          "Locked in. Your post is ready to go live.",
          "Scheduled! One less thing to worry about.",
          "All set. RippleUGC will handle the rest.",
          "Done! Your content is queued up.",
          "Posted to the calendar. You\u2019re on a roll.",
        ];
        toast.success(SCHEDULE_MESSAGES[Math.floor(Math.random() * SCHEDULE_MESSAGES.length)]);
      }
      onPostCreated();
    } catch (err: unknown) {
      // Cancelling the upload aborts the whole submit — acknowledge it, never
      // report it as a failure.
      if (isUploadCancelled(err)) {
        toast.info("Upload cancelled");
      } else {
        const message =
          err instanceof Error ? err.message : "An unexpected error occurred";
        toast.error(message);
      }
    } finally {
      setIsUploading(false);
      setIsSubmitting(false);
    }
  };

  // ─── Cover image, ONE node for every branch ───────────────────────────────
  // Built once here and rendered by whichever branch is live, because the
  // 2026-08-18 attach-video bug repeated itself: the picker was gated on
  // `existingPost.video`, so it existed only for a post that ALREADY carried a
  // video row and vanished for the creator composing one (owner, 2026-08-31:
  // *"I dont even see it on post planner slideout"* / *"I see it on the post
  // flow though"*). `persistedVideoId` is the id the moment a video is
  // attached by ANY route (upload, Drive, blank-draft PATCH at
  // `patchBlankDraftVideoId`, and the existing-post fetch sets it too), so it
  // is the single source; `existingPost.video.id` only backstops the frame
  // before that state lands.
  // With no video there is nothing a cover could belong to, so it renders
  // DISABLED with the reason rather than disappearing — same precedent as the
  // attach-video card and the send-to-editor control below it.
  const coverVideoId = persistedVideoId ?? existingPost?.video?.id ?? null;
  // Existing posts follow their saved rail; drafts follow the compose toggle.
  const coverDisabledForBoosted = isBlankDraftMode ? premiumRail : (existingPost?.premiumRail ?? premiumRail);
  const coverSection = coverDisabledForBoosted ? null : coverVideoId ? (
    <VideoCoverPicker videoId={coverVideoId} />
  ) : (
    <div
      data-testid="cover-image-no-video"
      aria-disabled="true"
      className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3 opacity-60"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-themed">Cover image</p>
        <p className="text-xs text-themed-dim">No video yet</p>
      </div>
    </div>
  );

  // ─── Existing post read-only view ─────────────────────────────────────────

  function renderExistingPost() {
    if (loadingPost) {
      return (
        <div className="flex items-center justify-center py-12">
          <RippleLoader variant="inline" />
        </div>
      );
    }

    if (!existingPost) return null;

    const totalLikes = existingPost.targets.reduce((s, t) => s + (t.metrics?.likeCount ?? 0), 0);
    const totalComments = existingPost.targets.reduce((s, t) => s + (t.metrics?.commentCount ?? 0), 0);
    const isPublishing = existingPost.status === "PUBLISHING";
    // A post the CREATOR held themselves — as opposed to one a brand is
    // gating. `creatorRequireApproval` is the same column the server's
    // self-approve route requires, so this is exactly the set of rows for
    // which the release button below will succeed. A brand-held post shows
    // neither the button nor the edit affordances (the brand owns it).
    const selfHeld =
      existingPost.status === "PENDING_APPROVAL" &&
      existingPost.creatorRequireApproval === true;
    // R4: a held post used to be entirely uneditable with no way out — no
    // release control, no caption edit, not even a distinct badge. Its whole
    // point is that the creator still gets to change things before it goes.
    const canEdit = existingPost.status === "SCHEDULED" || selfHeld;
    const canReschedule = existingPost.status === "FAILED" || canEdit;
    // A HELD Boosted post is already scheduled with Swello (spec §2.1); approval
    // is only the posting gate, with a deadline. null for every other post.
    const heldNow = heldApproval(existingPost);
    // ─── Replacing the VIDEO is broader than editing the post ────────────────
    // Owner 2026-07-30: a denied post must be re-uploadable, because "replace
    // the video" is the whole point of a denial. `canEdit` cannot simply be
    // widened — it also gates rescheduling, retargeting, the caption editor and
    // the TikTok/Instagram settings forms, none of which a REJECTED post should
    // expose. So this is its own predicate, used ONLY for the replace
    // affordance and its panel.
    //
    // The server already permits it: PATCH /api/posts/[id]'s `editableStatuses`
    // has included REJECTED all along, and a videoId change there rotates the
    // review link through `syncReviewLinkForPost` (different video ⇒ new token,
    // which is the owner's "re-copy the link"). Nothing new is being allowed
    // server-side; the UI was simply never offering it.
    const canReplaceVideo = canEdit || existingPost.status === "REJECTED";
    // Does a BRAND own approval on THIS post's campaign? Same rule as the
    // compose form's `brandApprovalManaged`, but read off the post's OWN
    // campaign (GET /api/posts/[id] returns `campaign.brandId`) rather than the
    // `campaigns` prop — the slide-out is often mounted without that list, and
    // an existing post's campaign is not necessarily the one currently selected
    // in the picker.
    const existingBrandApprovalManaged = !!existingPost.campaign?.brandId;

    // Shared by the "Edit" button AND the tap-to-edit caption/hashtags text
    // below — clicking the text of an editable post opens the same editor.
    const startEditingCaption = () => {
      setEditCaption(existingPost.description ?? "");
      setEditHashtags(existingPost.hashtags ?? "");
      setIsEditingCaption(true);
    };

    // Ultra viral-script P3 — "why this works" format context. Null for
    // every row with no trendingFormatId, matching today exactly.
    const formatContext = formatContextFor(existingPost);

    return (
      <div className="space-y-4">
        {/* ⛳ THE BOOSTED RAIL, ANNOUNCED — same strip as the compose form, so
            an already-scheduled boosted post opens looking like the different
            kind of thing it is rather than a normal post wearing a tag. */}
        {campaignBoosted && <BoostedRailNote />}

        {/* Header: Campaign + Status + Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge
              className="text-xs"
              style={{
                backgroundColor: `${existingPost.campaign?.color ?? campaignColor}20`,
                borderColor: `${existingPost.campaign?.color ?? campaignColor}40`,
                color: existingPost.campaign?.color ?? campaignColor,
              }}
            >
              {existingPost.campaign?.name ?? campaignName}
            </Badge>
            {/* The inline mark used to sit here. `BoostedRailNote` above now
                carries the same fact louder and with the sentence that
                explains it, so a second badge two lines below it was the
                double-badging the shared mark exists to prevent. */}
          </div>
          <div className="flex items-center gap-2">
            {renderPhasePicker()}
            <Badge variant={STATUS_BADGE_VARIANT[existingPost.status] ?? "default"}>
              {statusLabel(existingPost.status)}
            </Badge>
          </div>
        </div>

        {/* ─── Held by the creator's own approval toggle ────────────────────
            The release control. Without it this post has NO way forward: the
            brand approve route 404s on a campaign with no brand, the brand
            queue can't see the row, there is no timeout and no auto-release
            anywhere, and the user transition matrix blocks
            PENDING_APPROVAL → SCHEDULED on the PATCH route. */}
        {heldNow && !(selfHeld && existingPost.approvalReady === true) && (
          <WaitingForApprovalChip held={heldNow} />
        )}
        {selfHeld && existingPost.approvalReady === true && (
          /* Status is TYPOGRAPHIC in V2.1: a 7px square in the status colour
             plus a micro-caps mono label, on a raised card with a status-tinted
             border. No filled amber wash, no pill. */
          <div
            className="rounded-xl bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] p-4"
            data-testid="self-held-banner"
          >
            <div className="flex items-center gap-2 mb-1.5">
              <div className={`w-2 h-2 rounded-full ${heldNow?.kind === "too-late" ? "bg-[var(--color-danger)]" : "bg-[var(--color-warning)]"}`} />
              {heldNow ? (
                <WaitingForApprovalChip held={heldNow} plain />
              ) : (
                <span className="text-xs font-semibold text-[var(--color-warning)]">
                  Waiting for approval
                </span>
              )}
            </div>
            <p className="text-sm text-themed leading-relaxed">
              {heldNow?.kind === "too-late" && heldNow.live
                ? "Approval closes 3 hours before this post goes out, and that time has passed, so it can no longer be approved. It will be taken off the schedule within minutes and its credits come back. Pick a later time to keep it."
                : heldNow?.kind === "too-late"
                ? "This post was not approved in time, so it was taken off the schedule and its credits came back. Pick a new time to send it again."
                : heldNow
                ? "You asked for this post to be approved before it posts. It is already scheduled with the posting partner, and it won't post until you approve it here, or until someone approves it through this post's review link."
                : "You asked for this post to be approved before it publishes. It won't go out until you approve it here, or until someone approves it through this post's review link."}
            </p>
            {/* Stacks below ~640px: Button is `whitespace-nowrap` at a fixed
                height, so at 390px the helper text squeezes the label until it
                clips ("Approve & schedul"). Verified visually. */}
            {heldNow?.kind !== "too-late" && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 mt-3">
              <Button
                size="sm"
                onClick={handleSelfApprove}
                isLoading={isSelfApproving}
                data-testid="self-approve-button"
                className="shrink-0 self-start"
              >
                <CheckCircle2 className="w-4 h-4 mr-1.5" />
                {hasExplicitSwelloConsent || heldNow ? "Approve" : "Approve & schedule"}
                {/* Same metered price for both paths; explicit Swello consent
                    defers the debit until scheduling authorization. The copy
                    below distinguishes that timing from native approval. */}
                {!heldNow && (
                <PremiumPostCostSuffix
                  partnerRail={existingPost.premiumRail === true}
                  boostLive={existingPost.premiumRail === true}
                  platformCount={existingBillablePlatforms}
                  selectedCount={existingPost.targets.length}
                  testId="self-approve-cost-label"
                />
                )}
              </Button>
              <span className="text-xs text-themed-dim">
                {heldNow
                  ? "Approving doesn’t spend credits. They’re charged when a post is scheduled with the posting partner."
                  : existingPost.premiumRail
                  ? hasExplicitSwelloConsent
                    ? `Posting costs ${premiumApproveCredits(existingBillablePlatforms, existingPost.targets.length)} credits. Approval alone doesn’t spend credits; they’re charged when scheduling starts.`
                    : approveSpendsCreditsCopy({
                      audience: "creator",
                      credits: premiumApproveCredits(existingBillablePlatforms, existingPost.targets.length),
                    })
                  : "Publishes at the scheduled time once approved."}
              </span>
            </div>
            )}
          </div>
        )}

        {/* ─── Review outcome: decision + feedback + the way forward ────────
            Replaces the old inline "Rejection reason" banner, which showed a
            reason but no accepted state, no way to fix the video, and no way to
            send it back. Same component the post detail page renders — see
            ReviewOutcomePanel for why this is deliberately not duplicated. */}
        <ReviewOutcomePanel
          post={existingPost}
          brandOwnsApproval={existingBrandApprovalManaged}
          isResubmitting={isResubmitting}
          onResubmit={handleResubmitForReview}
          // Opens THIS surface's existing replace panel (below the video), so
          // the affordance sits where a denied creator is actually looking
          // instead of being reachable only from a control that a denied post
          // does not render.
          onReplaceVideo={() => setShowReplace(true)}
        />
        {/* Denied + video-replace open: the panel lives under the video preview
            below, which is off-screen from the banner. Nothing else to do here
            — `canReplaceVideo` (below) is what makes it render at all. */}

        {/* Publishing progress */}
        {isPublishing && (
          <div className="rounded-xl bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] p-4">
            <div className="flex items-center gap-2 mb-2">
              <div className="w-2 h-2 rounded-full bg-[var(--color-warning)] animate-pulse" />
              <span className="text-xs font-semibold text-themed">Publishing...</span>
            </div>
            {(() => {
              const total = existingPost.targets.length;
              const done = existingPost.targets.filter((t) => t.status === "PUBLISHED" || t.status === "FAILED").length;
              const pct = total > 0 ? Math.round((done / total) * 100) : 0;
              return (
                <div>
                  <div className="w-full h-2 bg-[var(--surface-secondary)] rounded-full overflow-hidden">
                    <div className="h-full bg-[var(--color-warning)] transition-all duration-500" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="text-micro font-mono nums text-themed-dim mt-1">{done}/{total} targets · {pct}%</p>
                </div>
              );
            })()}
          </div>
        )}

        {/* ── Raw clips FIRST, the final video second ──────────────────
            Owner, 2026-08-19: *"the raw clips section to editor section should
            be above the final vid section"*. The order is the creator's order:
            on a planner row the footage exists before the cut does, so the box
            you fill first is the box you meet first. */}
        <RawClipsArea postId={existingPost.id}>
          <SendClipsToEditorButton
            onChooseReference={() => setReferencePickerOpen(true)}
            postId={existingPost.id}
            referenceVideoId={attachedReference?.referenceVideoId ?? existingPost.referenceVideoId}
            status={existingPost.status}
            creativePhase={existingPost.creativePhase}
            job={{
              editClaimDueAt: existingPost.editClaimDueAt,
              editDeliveryDueAt: existingPost.editDeliveryDueAt,
              videoId: existingPost.video?.id ?? existingPost.videoId,
              editedVideoId: existingPost.editedVideo?.id ?? null,
              editorState: existingPost.editorState,
              openPaidEditRequest: existingPost.openPaidEditRequest,
            }}
            hasVideo={Boolean(existingPost.video)}
            brandId={existingPost.campaign?.brandId ?? null}
            size="panel"
            onUpdated={(patch) => {
              setExistingPost((prev) =>
                prev
                  ? {
                      ...prev,
                      creativePhase: patch.creativePhase,
                      editorState: patch.editorState ?? prev.editorState,
                      footageApprovedAt:
                        patch.footageApprovedAt ?? prev.footageApprovedAt,
                      editClaimDueAt: patch.editClaimDueAt ?? prev.editClaimDueAt,
                      openPaidEditRequest: patch.openPaidEditRequest ?? prev.openPaidEditRequest,
                    }
                  : prev,
              );
            }}
          />
        </RawClipsArea>

        {/* ── The editor's cut IS the final video ────────────────────────
            Owner, 2026-08-19: *"when the editor returns it back in that same
            post planner row it should just attach it as final vid"*, and,
            asked whether the creator still reviews it first: *"Yeah attach it
            as the final video but then have the creator either accept it or
            deny it and send feedback"*.

            So the delivered cut sits at the TOP of the final-video slot, where
            the finished file belongs, with accept / request changes / keep
            mine right on it. What it does NOT do is write `videoId`: that
            column is what the publish path posts, and lib/posts/editor-hold.ts
            holds the row precisely while `videoId !== editedVideoId`. Silently
            repointing it would publish an unreviewed cut on schedule, which is
            the opposite of what the owner asked for. Acceptance is the press,
            and the press is what releases the hold. */}
        <PostEditorContact postId={existingPost.id} />
        <EditorDeliveryCard
          postId={existingPost.id}
          editedVideo={existingPost.editedVideo}
          editedVideoUrl={existingPost.editedVideoUrl}
          currentVideoId={existingPost.video?.id ?? existingPost.videoId ?? null}
          hostPlaysVideo={Boolean(existingPost.video)}
          onRevisionRequested={() =>
            setExistingPost((prev) =>
              prev
                ? { ...prev, creativePhase: "EDITING", editorState: "NOT_STARTED" }
                : prev,
            )
          }
          onUsed={(videoId) => {
            setExistingPost((prev) =>
              prev
                ? {
                    ...prev,
                    videoId,
                    // The card reads `video?.id` first, so patch the row the
                    // way an upload's attach does or it offers Use again
                    // until the refetch lands.
                    video: {
                      id: videoId,
                      filename: prev.editedVideo?.filename ?? prev.video?.filename ?? "Video",
                      sizeBytes: prev.video?.sizeBytes ?? "0",
                      mimeType: prev.video?.mimeType ?? "video/mp4",
                    },
                  }
                : prev,
            );
            // PR #1371 mints the public review link automatically and ROTATES
            // the token whenever `videoId` changes, so accepting the cut has
            // already produced the right link server-side. Refetch to read it,
            // then surface it: owner, 2026-08-19, *"If the creator accepts it
            // then the public link pops up and generates so then the creator
            // can send this link to whatever brand that they're working
            // with"*. Nothing is minted here.
            setJustAcceptedEdit(true);
            void (async () => {
              const updated = await refetchExistingPost(existingPost.id);
              if (updated) setExistingPost(updated);
              (onPostUpdated ?? onPostCreated)();
            })();
          }}
          onDismissed={() =>
            setExistingPost((prev) =>
              prev
                ? { ...prev, editedVideo: null, editedVideoUrl: null }
                : prev,
            )
          }
        />

        {/* Video preview */}
        {existingPost.video && (
          <div className="rounded-xl overflow-hidden bg-[var(--surface-secondary)]">
            {/* Sized by the video, capped at 480px tall. A full-width 16:9 box
                turned a vertical cut into a giant letterboxed slab (owner,
                2026-10-16: "this formatting is kinda weird"). */}
            <div className="flex justify-center">
              {/* ⚠️ `videoUrl` FIRST, `/stream` ONLY AS THE FALLBACK.
                  `/api/videos/[id]/stream` is scoped to the SIGNED-IN OWNER of
                  the `Video` row. Once the creator accepts an editor's cut,
                  `videoId` points at a row owned by the EDITOR (both rails mint
                  it under the editor's account), so the owner-scoped route 404s
                  for the creator looking at their own post: black player,
                  permanently blank thumbnail, no error.

                  `videoUrl` is the storage PUBLIC url the same GET already
                  computes and has always returned on this payload — it is what
                  `EditorDeliveryCard` plays the delivered cut with, one section
                  above. It was declared on `ExistingPost` and never read.

                  The `/stream` fallback stays for the only case that produces a
                  null url: `getPublicUrl` throwing (unconfigured bucket), where
                  the creator's OWN upload still plays. */}
              <video
                src={
                  existingPost.videoUrl ??
                  `/api/videos/${existingPost.video.id}/stream`
                }
                className="block max-h-[480px] w-auto max-w-full"
                controls
                playsInline
                preload="metadata"
              />
            </div>
            <div className="px-3 py-2 border-t border-[var(--hairline)] bg-[var(--surface)] flex items-center justify-between">
              <p className="text-mono-data font-mono text-themed-dim truncate">{existingPost.video.filename}</p>
              {canReplaceVideo && (
                <button
                  onClick={() => setShowReplace(!showReplace)}
                  className="text-[10px] text-[var(--link)] hover:underline transition-colors"
                >
                  Replace
                </button>
              )}
            </div>
          </div>
        )}

        {/* Cover image — the still the platform shows before playback. Sits
            with the video because it belongs to the video, not the post, and
            it saves itself straight to /api/videos/[id]/cover rather than
            riding the post PATCH. */}
        {coverSection}
        {/* NOT gated on `existingPost.video` any more — that gate IS the
            owner's bug (2026-08-18: *"in the plan flow I didnt see uploading
            clips nor in the slideout"*). A row created by the PLAN path has
            targets and NO video (the Plan flow has no video step by design —
            lib/planner/composer-steps.ts), so it renders through THIS branch
            with `video === null`, and the control disappeared for exactly the
            creator who most needed it. It now renders disabled with a reason
            ("Attach your clips to this post first…") directly above the
            attach-video card that is the fix. */}

        {/* ── No video yet: the ATTACH affordance ─────────────────────────
            A SCHEDULED post that HAS targets but NO video renders through
            this branch (isBlankDraftMode is `targets.length === 0`, so the
            create form's uploader is unreachable for it), and every other
            video control here was gated on `existingPost.video`:
              · the "Replace" button lives INSIDE the video-preview card,
              · `showReplace` was otherwise only ever set by ReviewOutcomePanel,
                which returns null unless the post was denied/accepted.
            So this state had NO attach path in the slide-out at all — the row
            link ("+ Attach video", removed 2026-08-02 at the owner's request)
            was the only one, and there are real production rows in exactly
            this state. This card is that path. It reuses the SAME replace
            panel below (upload or Drive → PATCH videoId), no new uploader. */}
        {!existingPost.video && canReplaceVideo && (
          <div
            data-testid="attach-video-empty-state"
            // Stacks below sm: at 390px the row layout squeezed the title onto
            // two lines and the hint onto three while the button shrank —
            // verified visually, not guessed.
            className="rounded-xl border border-dashed border-themed p-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1 sm:items-center">
              <div className="w-7 h-7 rounded-md bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] flex items-center justify-center shrink-0">
                <VideoIcon className="w-4 h-4 text-[var(--link)]" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-themed">
                  No video attached yet
                </p>
                <p className="text-xs text-themed-dim mt-0.5">
                  {MANUAL_FILL_HINT}.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant={showReplace ? "secondary" : "primary"}
              onClick={() => setShowReplace((v) => !v)}
              className="shrink-0 w-full justify-center sm:w-auto"
            >
              <UploadCloud className="w-4 h-4 mr-1.5" />
              {ATTACH_VIDEO_LABEL}
            </Button>
          </div>
        )}

        {/* Brand-reviewer share link — directly under the video, because the
            link IS the video's shareable form and that is where someone looks
            for it after attaching one. Renders nothing unless the server said
            this post is eligible (a video is attached and neither kill switch
            is thrown). Since 2026-07-26 the link is minted automatically on
            attach, so for a row with a video this is normally a live URL the
            creator can click to preview and copy — not an empty affordance. */}
        {existingPost.reviewLink && (
          <div ref={reviewLinkRef}>
          {justAcceptedEdit ? (
            <p
              data-testid="edit-accepted-share-note"
              className="mb-2 rounded-xl px-3 py-2 text-xs font-medium text-[var(--color-success)]"
              style={{
                backgroundColor:
                  "color-mix(in srgb, var(--color-success, #10b981) 12%, transparent)",
              }}
            >
              The edit is now this post's video. Here is the link to send to
              whoever needs to approve it.
            </p>
          ) : null}
          <ReviewLinkShare
            link={existingPost.reviewLink}
            variant="detail"
            // Same post, same capability as the planner row this slide-out
            // opens from: a lapsed link gets a "Get a new link" button rather
            // than the panel telling the creator to "regenerate one" with no
            // way to do it. This is the creator's own post detail, so the
            // creator-scoped mint route applies.
            postId={existingPost.id}
          />
          </div>
        )}

        {/* Video replace panel */}
        {showReplace && canReplaceVideo && (
          <div className="rounded-xl surface-secondary border border-themed p-4 space-y-3">
            <div className="flex gap-2">
              <button
                onClick={() => setReplaceMode("upload")}
                className={`flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  replaceMode === "upload" ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]" : "text-themed-muted"
                }`}
              >
                File Upload
              </button>
              <button
                onClick={() => setReplaceMode("drive")}
                className={`flex-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  replaceMode === "drive" ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]" : "text-themed-muted"
                }`}
              >
                Google Drive
              </button>
            </div>
            {replaceMode === "upload" ? (
              <label className="flex flex-col items-center justify-center w-full h-24 border-2 border-dashed border-themed rounded-xl cursor-pointer hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] transition-colors">
                <UploadCloud className="w-6 h-6 text-themed-dim mb-1" />
                <span className="text-xs text-themed-muted">Click to select video</span>
                <input
                  type="file"
                  className="hidden"
                  accept="video/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleReplaceFile(f);
                  }}
                  disabled={isReplacing}
                />
              </label>
            ) : (
              <div className="flex gap-2">
                <input
                  type="url"
                  value={replaceDriveUrl}
                  onChange={(e) => setReplaceDriveUrl(e.target.value)}
                  placeholder="https://drive.google.com/..."
                  className="flex-1 glass-input px-3 py-2 text-body-sm"
                  disabled={isReplacing}
                />
                <Button size="sm" onClick={handleReplaceDrive} isLoading={isReplacing} disabled={!replaceDriveUrl.trim()}>
                  {existingPost.video ? "Replace" : "Attach"}
                </Button>
              </div>
            )}
            {isReplacing && replaceProgress > 0 && (
              <div className="w-full h-1.5 bg-[var(--surface-secondary)] rounded-full overflow-hidden">
                <div className="h-full bg-[var(--color-primary)] transition-all duration-300" style={{ width: `${replaceProgress}%` }} />
              </div>
            )}
          </div>
        )}

        {/* Metrics — three hand-rolled tiles retired for ui/StatCard
            (`layout="row"`: icon beside a micro-caps label over a mono,
            tabular figure). Same three numbers, one primitive. */}
        {existingPost.totalViews > 0 && (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
              <MeaningIcon meaning="performance" icon={Eye} className="w-4 h-4 mx-auto mb-1" />
              <p className="text-[15px] font-medium text-themed">{fmtNumber(existingPost.totalViews)}</p>
              <p className="text-[10px] text-themed-dim">Views</p>
            </div>
            <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
              <MeaningIcon meaning="performance" icon={Heart} className="w-4 h-4 mx-auto mb-1" />
              <p className="text-[15px] font-medium text-themed">{fmtNumber(totalLikes)}</p>
              <p className="text-[10px] text-themed-dim">Likes</p>
            </div>
            <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
              <MeaningIcon meaning="performance" icon={MessageCircle} className="w-4 h-4 mx-auto mb-1" />
              <p className="text-[15px] font-medium text-themed">{fmtNumber(totalComments)}</p>
              <p className="text-[10px] text-themed-dim">Comments</p>
            </div>
          </div>
        )}

        {/* Revenue */}
        {existingPost.revenue && existingPost.revenue.total > 0 && (
          <div className="rounded-xl bg-[color-mix(in_srgb,var(--color-success)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-success)_20%,transparent)] p-4">
            <div className="flex items-center gap-2 mb-3">
              <MeaningIcon meaning="money" icon={DollarSign} className="w-4 h-4" />
              <span className="text-xs font-semibold text-themed">Revenue</span>
            </div>
            {/* CPM column renders only when the deal has a CPM component, so
                Base + Bonus (+ CPM) always sum to the Total shown. */}
            <div
              className={`grid gap-2 text-center ${
                (existingPost.revenue.cpm ?? 0) > 0
                  ? "grid-cols-4"
                  : "grid-cols-3"
              }`}
            >
              {/* Money is the data voice: mono, tabular, so the four columns
                  align digit-for-digit. Green stays SEMANTIC (earnings), not
                  decorative — Base is neutral ink, the earned parts are `ok`. */}
              <div>
                <p className="text-micro font-mono uppercase text-themed-dim">Base</p>
                <p className="text-mono-data font-mono nums font-semibold text-themed">{fmtMoney(existingPost.revenue.base)}</p>
              </div>
              <div>
                <p className="text-[10px] text-themed-dim">Bonus</p>
                <p className="text-sm font-bold text-[var(--color-success)]">{fmtMoney(existingPost.revenue.bonus)}</p>
              </div>
              {(existingPost.revenue.cpm ?? 0) > 0 && (
                <div>
                  <p className="text-[10px] text-themed-dim">CPM</p>
                  <p className="text-sm font-bold text-[var(--color-success)]">{fmtMoney(existingPost.revenue.cpm ?? 0)}</p>
                </div>
              )}
              <div>
                <p className="text-[10px] text-themed-dim">Total</p>
                <p className="text-sm font-bold text-[var(--color-success)]">{fmtMoney(existingPost.revenue.total)}</p>
              </div>
            </div>
          </div>
        )}

        {/* Caption */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="flex items-center gap-1.5 text-xs font-medium text-themed-dim">
              Caption
              <CaptionDriveHint />
            </label>
            {canEdit && !isEditingCaption && (
              <button
                onClick={startEditingCaption}
                className="text-xs text-[var(--link)] hover:underline transition-colors"
              >
                Edit
              </button>
            )}
          </div>
          {isEditingCaption ? (
            <div className="space-y-3">
              <textarea
                value={editCaption}
                onChange={(e) => setEditCaption(e.target.value)}
                rows={3}
                className="w-full surface-secondary border border-themed rounded-md px-3 py-2 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] resize-none"
                placeholder="Write your caption..."
              />
              <div>
                <label className="block text-xs font-medium text-themed-dim mb-1.5">Hashtags</label>
                <input
                  type="text"
                  value={editHashtags}
                  onChange={(e) => setEditHashtags(e.target.value)}
                  className="w-full surface-secondary border border-themed rounded-md px-3 py-2 text-sm text-[var(--link)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                  placeholder="#hashtags #here"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveCaption}
                  disabled={isSavingCaption}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
                >
                  {isSavingCaption ? "Saving..." : "Save"}
                </button>
                <button
                  onClick={() => setIsEditingCaption(false)}
                  className="glass-button px-4 h-9 text-body-sm text-themed-muted hover:text-themed"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : canEdit ? (
            /* Tap-to-edit: clicking the caption text opens the same editor
               as the "Edit" button (kept above). Published/locked posts fall
               through to the plain read-only block below. */
            <div
              role="button"
              tabIndex={0}
              title="Click to edit caption"
              onClick={startEditingCaption}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  startEditingCaption();
                }
              }}
              className="surface-secondary border border-themed rounded-xl p-4 text-sm text-themed whitespace-pre-wrap cursor-pointer hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:bg-[var(--surface-hover)] transition-colors"
            >
              {existingPost.description || "No caption"}
            </div>
          ) : (
            <div className="surface-secondary border border-themed p-4 text-body text-themed whitespace-pre-wrap">
              {existingPost.description || "No caption"}
            </div>
          )}
        </div>

        {/* Script */}
        {existingPost.script && (
          <div>
            <label className="block text-xs font-medium text-themed-dim mb-1.5">
              Script
            </label>
            <div className="surface-secondary border border-themed p-4 text-body text-themed whitespace-pre-wrap">
              {existingPost.script}
            </div>
          </div>
        )}

        {/* Hashtags (only show when not editing) */}
        {!isEditingCaption && existingPost.hashtags && (
          <div>
            <label className="block text-xs font-medium text-themed-dim mb-1.5">
              Hashtags
            </label>
            {canEdit ? (
              /* Tap-to-edit: hashtags share the caption editor, so clicking
                 the hashtags text opens that same edit mode. */
              <div
                role="button"
                tabIndex={0}
                title="Click to edit hashtags"
                onClick={startEditingCaption}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    startEditingCaption();
                  }
                }}
                className="surface-secondary border border-themed rounded-xl p-4 text-sm text-[var(--link)] cursor-pointer hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:bg-[var(--surface-hover)] transition-colors"
              >
                {existingPost.hashtags}
              </div>
            ) : (
              <div className="surface-secondary border border-themed rounded-xl p-4 text-sm text-[var(--link)]">
                {existingPost.hashtags}
              </div>
            )}
          </div>
        )}

        {/* Ultra viral-script P3 — format context. Only rendered when the
            script-drop engine's pick matched a published TrendingFormat
            (ScheduledPost.trendingFormatId); null for every other row. */}
        {formatContext && (
          <div
            className="flex items-start gap-2 surface-secondary border border-themed p-3"
            data-testid="format-context-section"
          >
            <MeaningIcon meaning="idea" icon={Sparkles} className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-themed">{formatContext.name}</p>
              {formatContext.whyThisWorks && (
                <p className="text-xs text-themed-muted mt-0.5">{formatContext.whyThisWorks}</p>
              )}
            </div>
          </div>
        )}

        {/* Reference video — pick from the inspiration catalogue (trending /
            creator videos) OR paste a TikTok/IG/YouTube link, via the same
            chooser as the planner table row. Pro-gated; the picker enforces
            the gate, the UI greys out for non-Pro. The post always has a saved
            id here, which the picker needs to attach. */}
        <div>
          <label className="block text-xs font-medium text-themed-dim mb-1.5">
            Inspiration &amp; reference video
          </label>
          {attachedReference ? (
            // ⚠️ 2026-08-14 — VIEWING an already-attached reference stays
            // clickable regardless of plan (read-only, already-fetched client
            // state; no server call). Only "Change" — attaching a DIFFERENT
            // reference, the actual Pro-gated action — is withheld for a
            // non-Pro account, so a trial user who attached one before this
            // gate existed can still see what it is.
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setReferenceViewerOpen(true)}
                className="flex items-center gap-2 flex-1 min-w-0 rounded-xl surface-secondary border border-themed p-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors"
              >
                <span className="w-7 h-7 rounded-md overflow-hidden bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                  {attachedReference.snapshot.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={attachedReference.snapshot.thumbnailUrl}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <VideoIcon className="w-4 h-4 text-themed-dim" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-themed truncate">
                    {attachedReference.snapshot.title?.trim() || "Reference video"}
                  </span>
                  <span className="block text-micro font-mono uppercase text-themed-dim">
                    {attachedReference.snapshot.platform ?? "linked"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setReferencePickerOpen(true)}
                className="text-xs text-[var(--link)] hover:underline transition-colors shrink-0 px-2"
              >
                Change
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setReferencePickerOpen(true)}
              className="flex items-center gap-2 w-full rounded-xl surface-secondary border border-dashed border-themed p-2.5 text-sm text-themed-muted hover:text-themed hover:border-[var(--color-primary)] transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0" />
              Browse inspiration · add reference
            </button>
          )}
          <InspirationPickerPanel
            postId={existingPost.id}
            open={referencePickerOpen}
            onClose={() => setReferencePickerOpen(false)}
            campaignId={campaignId || null}
            onUseTranscript={(t, videoId) => {
              setScript(t);
              setInspirationVideoId(videoId);
            }}
            onPicked={(update) => {
              setAttachedReference(update);
              // The server auto-fills the post's script from the reference's
              // stored transcript when it was empty — mirror that here so the
              // Script field updates without waiting for a refetch (never
              // clobbers text the user already typed).
              if (update.script) {
                setScript((cur) => (cur ? cur : update.script ?? ""));
              }
              setReferencePickerOpen(false);
              toast.success("Reference video attached.");
            }}
          />
        </div>

        {/* ─── EDITING LIVES HERE NOW (owner, 2026-08-08) ──────────────────
            "editing shouldnt be it's own page. this should be built into the
            plan post flow and also the auto poster slideout when I click on a
            row."

            ⚠️ THAT REVERSES THE EARLIER DECISION THIS FILE WAS BUILT AROUND.
            The retired components/editing/EditRequestBoard.tsx carried the
            owner's previous ruling verbatim — "Make this a separate page…  It
            should not be a part of the post planner" — and, as its
            consequence, "components/posts/PlannerSlideout.tsx (4,074 lines) is
            deliberately untouched". Both were true; both are SUPERSEDED as of
            2026-08-08. Not lost, not overlooked.

            It sits directly under the reference video because Q12.3 makes that
            reference a hard precondition of a request — the thing you need is
            the thing immediately above. EVERY fetch, every piece of state and
            every pixel is inside PostEditRequestSection, so this file's share
            of the feature is this one tag. */}
        <PostEditRequestSection
          postId={existingPost.id}
          campaignId={existingPost.campaign?.id ?? campaignId ?? null}
          referenceVideoId={
            attachedReference?.referenceVideoId ??
            existingPost.referenceVideoId ??
            null
          }
          referenceVideoType={
            attachedReference?.type ?? existingPost.referenceVideoType ?? null
          }
          referenceVideoSnapshot={
            attachedReference?.snapshot ??
            existingPost.referenceVideoSnapshot ??
            null
          }
          caption={existingPost.description}
          postHasVideo={Boolean(existingPost.video || existingPost.videoId)}
          // Finished scheduled videos no longer need a new editor handoff.
          // Keep existing request history visible regardless of this gate.
          canRaiseRequest={
            existingPost.status !== "PUBLISHED" &&
            existingPost.status !== "PUBLISHING" &&
            !(existingPost.status === "SCHEDULED" && Boolean(existingPost.video || existingPost.videoId))
          }
          onPostUpdated={() => {
            // The delivered cut is now this row's video — refresh the panel
            // (the preview above) AND tell the planner behind it.
            void refetchExistingPost(existingPost.id).then((updated) => {
              if (updated) setExistingPost(updated);
            });
            onPostUpdated?.();
          }}
        />

        {/* Schedule info */}
        <div className="flex flex-wrap items-center gap-3">
          {!(existingPost.premiumRail && existingPost.targets.some(t => t.remoteScheduledFor)) && <div className="flex items-center gap-2 text-sm text-themed-muted">
            <MeaningIcon meaning="schedule" icon={CalendarDays} className="w-4 h-4" />
            <span>{format(new Date(existingPost.scheduledAt), "MMM d, yyyy · h:mm a")}</span>
          </div>}
          {existingPost.createdAt && (
            <div className="flex items-center gap-2 text-xs text-themed-dim">
              <Clock className="w-3 h-3" />
              <span>Created {timeAgo(existingPost.createdAt)}</span>
            </div>
          )}
          {canReschedule && (
            <button
              onClick={() => {
                setRescheduleDate(format(new Date(existingPost.scheduledAt), "yyyy-MM-dd'T'HH:mm"));
                setShowReschedule(!showReschedule);
              }}
              className="text-xs text-[var(--link)] hover:underline transition-colors ml-auto"
            >
              {existingPost.status === "FAILED" || heldNow?.kind === "too-late" ? "Reschedule" : "Change Time"}
            </button>
          )}
        </div>

        {/* Reschedule panel */}
        {reschedulePending && <ProviderTimeChangeNotice />}
        {showReschedule && canReschedule && (
          <div className="flex items-center gap-2">
            <DateTimePicker
              value={rescheduleDate}
              onChange={(v) => setRescheduleDate(v)}
              min={format(new Date(), "yyyy-MM-dd'T'HH:mm")}
              // The same floor the server enforces: 3 hours on Boosted, 4 when held.
              minLeadMinutes={existingPost.premiumRail ? existingPost.status === "PENDING_APPROVAL" ? HELD_BOOSTED_MIN_LEAD_MINUTES : BOOSTED_MIN_LEAD_MINUTES : 0}
              size="sm"
              className="flex-1"
            />
            <Button size="sm" onClick={handleReschedule} isLoading={isRescheduling} disabled={!rescheduleDate}>
              {existingPost.status === "FAILED" || heldNow?.kind === "too-late" ? "Reschedule" : "Update"}
            </Button>
            <button onClick={() => setShowReschedule(false)} className="text-xs text-themed-dim hover:text-themed">
              Cancel
            </button>
          </div>
        )}

        {/* ─── Require approval — the SAME creator hold as the compose form,
            for a post that already exists ──────────────────────────────────
            Sits with the scheduling controls because that is what it decides:
            whether this post publishes at its time, or waits.

            Offered on exactly `canEdit` — SCHEDULED, or PENDING_APPROVAL that
            the creator held themselves (`selfHeld`). That set is reused, not
            re-derived: PUBLISHED / PUBLISHING / CANCELLED have nothing to hold
            and the PATCH route 409s them, and FAILED / REJECTED are excluded
            because the route's hold trigger is gated on SCHEDULED — a toggle
            there would be a control with no visible effect (their re-queue path
            already re-derives the hold from the persisted column).

            Hidden when a BRAND owns approval on the post's campaign: the brand's
            setting decides, the flag is never read (lib/approval/gate.ts), and
            the route refuses a release with 403 — so the control would do
            nothing at best and mislead at worst.

            `checked` and `onChange` are the SAME expressions the compose form
            uses — `effectiveRequireApproval` (which is the persisted column
            verbatim whenever a row exists) and `handleRequireApprovalChange`.
            One concept, one source of truth, two placements; the split that let
            the two controls disagree is gone. testId stays distinct from the
            compose toggle's so a test cannot pass by finding the wrong one, and
            the two are in mutually exclusive render branches anyway. */}
        {canEdit && !existingBrandApprovalManaged && (() => {
          // Owner, 2026-10-17: "this should be greyed out if the vid is already
          // schedueld becuase part that point it's already approved". The lock
          // is the PATCH route's own predicate (`approvalToggleOffLockReason`),
          // and only the OFF direction is refused there, so the control locks
          // only while it is ON. A post nobody decided on stays usable.
          const offLockReason = effectiveRequireApproval
            ? approvalToggleOffLockReason(existingPost)
            : null;
          return (
            <Toggle
              checked={effectiveRequireApproval}
              onChange={handleRequireApprovalChange}
              disabled={isSavingRequireApproval || offLockReason != null}
              tone="emerald"
              testId="existing-creator-require-approval-toggle"
              label="Require approval before publishing"
              /* The 2026-08-31 ban on the "Pending approval" sentence stands:
                 a description appears ONLY to explain a locked control. */
              description={
                offLockReason == null
                  ? undefined
                  : existingPost.status === "SCHEDULED"
                    ? "Approved. This post is scheduled to go out."
                    : offLockReason
              }
            />
          );
        })()}

        {/* Per-target status */}
        {existingPost.targets.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="inline-flex items-center gap-1"><label className="text-xs font-medium text-themed-dim">Accounts</label>{existingPost.premiumRail && existingPost.targets.some(t => t.remoteScheduledFor) && <ScheduleTimingInfo align="start" />}</span>
              {canEdit && !isEditingAccounts && (
                <button
                  onClick={() => {
                    setEditAccountIds(new Set(existingPost.targets.map((t) => t.connectedAccount.id)));
                    setIsEditingAccounts(true);
                  }}
                  className="text-xs text-[var(--link)] hover:underline transition-colors"
                >
                  Edit
                </button>
              )}
            </div>
            {isEditingAccounts ? (
              <div className="space-y-2">
                {[...campaignAccounts, ...existingPost.targets.map(target => target.connectedAccount).filter(account => !campaignAccounts.some(candidate => candidate.id === account.id))].map((a) => (
                  <label
                    key={a.id}
                    className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                      editAccountIds.has(a.id)
                        ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                        : "surface-secondary border-themed"
                    }`}
                  >
                    <input
                      type="checkbox"
                      aria-label={formatHandle(a.username)}
                      disabled={existingPost.premiumRail === true && a.platform === "FACEBOOK" && !editAccountIds.has(a.id)}
                      checked={editAccountIds.has(a.id)}
                      onChange={() => {
                        const next = new Set(editAccountIds);
                        if (next.has(a.id)) next.delete(a.id);
                        else next.add(a.id);
                        setEditAccountIds(next);
                      }}
                      className="accent-[var(--color-primary)]"
                    />
                    <div className="w-7 h-7 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                      <PlatformGlyph platform={a.platform} className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-sm font-medium text-themed truncate">{formatHandle(a.username)}</span>
                  </label>
                ))}
                {existingPost.premiumRail === true && existingPost.targets.some(target => target.connectedAccount.platform === "FACEBOOK" && editAccountIds.has(target.connectedAccount.id)) && <p role="alert" className="text-xs text-themed-muted">Remove the legacy Facebook target and use Instagram crossposting before saving. The saved target has not changed.</p>}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={handleSaveAccounts}
                    disabled={isSavingAccounts || editAccountIds.size === 0 || (existingPost.premiumRail === true && existingPost.targets.some(target => target.connectedAccount.platform === "FACEBOOK" && editAccountIds.has(target.connectedAccount.id)))}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
                  >
                    {isSavingAccounts ? "Saving..." : "Save"}
                  </button>
                  <button
                    onClick={() => setIsEditingAccounts(false)}
                    className="glass-button px-4 h-9 text-body-sm text-themed-muted hover:text-themed"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {existingPost.targets.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center gap-3 p-3 rounded-xl surface-secondary border border-themed"
                  >
                    <div className="w-7 h-7 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                      <PlatformGlyph platform={t.connectedAccount.platform} className="w-3.5 h-3.5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      {(() => {
                        // Click-through to the live post — shared URL builder
                        // (lib/platform-display). PUBLISHED + platformPostId
                        // only; everything else stays plain text. The stored
                        // permalink wins when present — IG's numeric Graph id
                        // can't construct a working URL (B3).
                        const liveUrl =
                          existingPost.publishTransport === "SWELLO" || existingPost.publishTransport === "SWELLO_PENDING"
                            ? (t.status === "PUBLISHED" && t.providerStatus === "posted" ? t.providerPermalink : null)
                            : t.status === "PUBLISHED" && t.platformPostId
                            ? getPlatformPostUrl(
                                t.connectedAccount.platform,
                                t.platformPostId,
                                t.connectedAccount.username,
                                t.metrics?.permalinkUrl,
                              )
                            : null;
                        return liveUrl ? (
                          <a
                            href={liveUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex min-w-0 max-w-full items-center gap-1 text-sm font-medium text-themed hover:text-[var(--link)] transition-colors"
                          >
                            <span className="min-w-0 truncate">{formatHandle(t.connectedAccount.username)}</span>
                            <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
                          </a>
                        ) : (
                          <p className="text-sm font-medium text-themed truncate">
                            {formatHandle(t.connectedAccount.username)}
                          </p>
                        );
                      })()}
                      {t.metrics && (
                        <p className="text-[10px] text-themed-dim mt-0.5">
                          {formatViewCount(t.metrics.viewCount)} views · {fmtNumber(t.metrics.likeCount)} likes
                        </p>
                      )}
                      {t.remoteScheduledFor && <time dateTime={t.remoteScheduledFor} className="mt-0.5 block text-[10px] text-themed-dim">{format(new Date(t.remoteScheduledFor), "MMM d, h:mm a")}</time>}
                      {t.status === "PUBLISHING" && (
                        <p className="text-[10px] text-themed-dim mt-0.5">
                          {t.connectedAccount.platform === "TIKTOK"
                            ? "Finalizing: TikTok can take a few minutes to process the upload"
                            : "Finalizing…"}
                        </p>
                      )}
                    </div>
                    <Badge
                      variant={STATUS_BADGE_VARIANT[t.status] ?? "default"}
                      className="text-[10px] shrink-0"
                    >
                      {statusLabel(t.status)}
                    </Badge>
                    {/* B13: a post owned by the posting partner is not retried here.
                        The worker refuses it as another transport, so the button
                        only ever toasted "Posting…" and did nothing. The way
                        forward is Reschedule above. */}
                    {t.status === "FAILED" && existingPost.publishTransport == null && (
                      <button
                        onClick={() => handleRetryTarget(t.id)}
                        // Retry IS a publish (the route 503s while paused), so
                        // it closes with everything else that goes out.
                        disabled={
                          retryingTargetId === t.id || postingPausedNow
                        }
                        className="ml-1 p-1 rounded-md text-[var(--color-warning)] hover:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                        title={
                          postingPausedNow
                            ? "Posting is paused for maintenance"
                            : "Retry publishing"
                        }
                      >
                        {retryingTargetId === t.id ? (
                          <RippleLoader variant="inline" hideLabel color="current" label="Retrying" size={14} />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                ))}
                {existingPost.premiumRail && existingPost.targets.filter(t => t.connectedAccount.platform === "INSTAGRAM" && fbOn(t)).map(t => (
                  <div key={`facebook-via-${t.id}`} className="flex items-center gap-3 rounded-xl border border-themed p-3 surface-secondary">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)]"><PlatformGlyph platform="FACEBOOK" className="h-3.5 w-3.5" /></div>
                    <div className="min-w-0 flex-1">
                      {t.facebookAnalytics?.permalinkUrl ? <a href={t.facebookAnalytics.permalinkUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-themed hover:underline">Facebook<ExternalLink className="h-3 w-3 opacity-70" /></a> : <p className="text-sm font-medium text-themed">Facebook</p>}
                      <p className="text-[10px] text-themed-dim">Cross-posted via Instagram · {formatHandle(t.connectedAccount.username)}</p>
                      {t.facebookAnalytics && <p className="mt-0.5 text-[10px] text-themed-dim">{formatViewCount(t.facebookAnalytics.viewCount ?? 0)} views · {fmtNumber(t.facebookAnalytics.likeCount ?? 0)} likes</p>}
                      {t.remoteScheduledFor && <time dateTime={t.remoteScheduledFor} className="mt-0.5 block text-[10px] text-themed-dim">{format(new Date(t.remoteScheduledFor), "MMM d, h:mm a")}</time>}
                    </div>
                    <Badge variant={t.status === "FAILED" ? "error" : t.facebookAnalytics ? "success" : "default"} className="shrink-0 text-[10px]">{t.status === "FAILED" ? "Scheduling failed" : t.facebookAnalytics ? "Published" : t.remoteScheduledFor ? "Scheduled via Instagram" : "Scheduling…"}</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TikTok settings — editable until the post publishes. The PATCH
            route's settings-only path updates each target in place and skips
            any PUBLISHED/PUBLISHING target, so we only surface TikTok targets
            that can still change. Mirrors the Caption/Accounts edit pattern. */}
        {(() => {
          const ttTargets = existingPost.targets.filter(
            (t) =>
              t.connectedAccount.platform === "TIKTOK" &&
              t.status !== "PUBLISHED" &&
              t.status !== "PUBLISHING",
          );
          if (ttTargets.length === 0) return null;
          return (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-medium text-themed-dim">
                  TikTok settings
                </label>
                {canEdit && !isEditingTiktok && (
                  <button
                    onClick={() => {
                      const seed: Record<string, TikTokSettings> = {};
                      for (const t of ttTargets) {
                        seed[t.connectedAccount.id] = tiktokSettingsFromTarget(t);
                      }
                      setEditTiktokByAccount(seed);
                      setEditSwelloDefaults(Object.fromEntries(ttTargets.map(t => [t.connectedAccount.id, t.swelloUseAccountDefaults === true])));
                      setEditSwelloSound(Object.fromEntries(ttTargets.map(t => [t.connectedAccount.id, t.tiktokSoundUrl ?? ""])));
                      setIsEditingTiktok(true);
                    }}
                    className="text-xs text-[var(--link)] hover:underline transition-colors"
                  >
                    Edit
                  </button>
                )}
              </div>
              {isEditingTiktok ? (
                <div className="space-y-3">
                  {ttTargets.map((t) => (
                    existingUsesSwello(t) ? <div key={t.connectedAccount.id}><SwelloTikTokSettings accountId={t.connectedAccount.id} username={t.connectedAccount.username} checked={editSwelloDefaults[t.connectedAccount.id] === true} onChange={checked => setEditSwelloDefaults(prev => ({ ...prev, [t.connectedAccount.id]: checked }))} soundUrl={editSwelloSound[t.connectedAccount.id] ?? ""} onSoundUrlChange={value => setEditSwelloSound(prev => ({ ...prev, [t.connectedAccount.id]: value }))} disabled={isSavingTiktok || !existingSwelloAvailable(t.connectedAccount.id)} />{!existingSwelloAvailable(t.connectedAccount.id) && <p role="alert" className="mt-2 text-xs text-themed-muted">Boosted posting defaults are unavailable for this account. Refresh or choose an eligible account.</p>}</div> : <TikTokPostSettings
                      key={t.connectedAccount.id}
                      accountId={t.connectedAccount.id}
                      username={t.connectedAccount.username}
                      settings={
                        editTiktokByAccount[t.connectedAccount.id] ??
                        DEFAULT_TIKTOK_SETTINGS
                      }
                      onChange={(next) =>
                        setEditTiktokByAccount((prev) => ({
                          ...prev,
                          [t.connectedAccount.id]: next,
                        }))
                      }
                    />
                  ))}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={handleSaveTikTok}
                      disabled={isSavingTiktok}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
                    >
                      {isSavingTiktok ? "Saving..." : "Save"}
                    </button>
                    <button
                      onClick={() => setIsEditingTiktok(false)}
                      className="glass-button px-4 h-9 text-body-sm text-themed-muted hover:text-themed"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {ttTargets.map((t) => (
                    <div
                      key={t.connectedAccount.id}
                      className="flex items-center gap-2 text-xs text-themed-muted"
                    >
                      <TikTokIcon className="w-3 h-3 shrink-0 text-themed-dim" />
                      <span className="truncate">
                        {formatHandle(t.connectedAccount.username)}: {existingUsesSwello(t) ? (!existingSwelloAvailable(t.connectedAccount.id) ? "Boosted posting defaults unavailable" : t.swelloUseAccountDefaults === true ? "Public · account posting defaults" : "Account posting defaults not confirmed") : tiktokSummaryLine(t)}
                      </span>
                    </div>
                  ))}
                  {!canEdit && (
                    <p className="text-[10px] text-themed-dim">
                      Settings lock once the post starts publishing.
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {(() => {
          const targets = existingPost.targets.filter(target => existingYouTubeUsesSwello(target) && !["PUBLISHED", "PUBLISHING"].includes(target.status));
          if (!targets.length) return null;
          return <div><div className="flex items-center justify-between mb-2"><label className="text-xs font-medium text-themed-dim">YouTube settings</label>{canEdit && !isEditingYouTube && <button className="text-xs text-[var(--link)] hover:underline transition-colors" data-testid="youtube-settings-edit" onClick={() => { setEditYouTube(Object.fromEntries(targets.map(target => [target.connectedAccount.id, { title: target.youtubeTitle ?? resolveYouTubeTitle({ caption: existingPost.description, videoName: existingPost.video?.filename }), checked: target.swelloUseAccountDefaults === true }]))); setIsEditingYouTube(true); }}>Edit</button>}</div>
            {isEditingYouTube ? <div className="space-y-3">{targets.map(target => <div key={target.connectedAccount.id}><SwelloYouTubeSettings accountId={target.connectedAccount.id} username={target.connectedAccount.username} title={editYouTube[target.connectedAccount.id]?.title ?? ""} checked={editYouTube[target.connectedAccount.id]?.checked === true} onTitleChange={title => setEditYouTube(prev => ({ ...prev, [target.connectedAccount.id]: { ...prev[target.connectedAccount.id], title } }))} onChange={checked => setEditYouTube(prev => ({ ...prev, [target.connectedAccount.id]: { ...prev[target.connectedAccount.id], checked } }))} disabled={isSavingYouTube || !existingYouTubeAvailable(target.connectedAccount.id)} />{!existingYouTubeAvailable(target.connectedAccount.id) && <p role="alert" className="mt-2 text-xs text-themed-muted">Boosted YouTube settings are unavailable for this account. Refresh or choose an eligible account.</p>}</div>)}<div className="flex items-center gap-2 pt-1"><button onClick={handleSaveYouTube} disabled={isSavingYouTube} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50">{isSavingYouTube ? "Saving..." : "Save"}</button><button onClick={() => setIsEditingYouTube(false)} className="glass-button px-4 h-9 text-body-sm text-themed-muted hover:text-themed">Cancel</button></div></div> : <div className="space-y-1.5">{targets.map(target => <p key={target.id} className="text-xs text-themed-muted break-words">{formatHandle(target.connectedAccount.username)}: {target.youtubeTitle || `${resolveYouTubeTitle({ caption: existingPost.description, videoName: existingPost.video?.filename }) || "Untitled"} · from caption`} · {!existingYouTubeAvailable(target.connectedAccount.id) ? "Boosted settings unavailable" : target.swelloUseAccountDefaults === true ? "Public · not made for kids" : "Public/not-for-kids not confirmed"}</p>)}</div>}
          </div>;
        })()}

        {/* Instagram settings — the Trial Reel flag is editable until the
            post publishes, mirroring the TikTok block above. The PATCH
            route's settings-only path updates each target in place and 409s
            PUBLISHING/PUBLISHED posts, so the Edit affordance is gated on
            canEdit (SCHEDULED) and only targets that can still change are
            surfaced. */}
        {(() => {
          const igTargets = existingPost.targets.filter(
            (t) =>
              (shouldShowInstagramSettings(t.connectedAccount.platform, {
                boosted: existingPost.premiumRail === true,
              }) || (t.connectedAccount.platform === "INSTAGRAM" &&
                (existingPost.premiumRail === true || typeof t.igFacebookCrosspost === "boolean"))) &&
              t.status !== "PUBLISHED" &&
              t.status !== "PUBLISHING",
          );
          if (igTargets.length === 0) return null;
          // D10: once Swello holds the post (SWELLO; SWELLO_PENDING was never
          // sent and the server hands it back), a settings save 409s
          // POST_TRANSPORT_OWNED, so nothing in this card may offer one.
          const instagramSettingsFrozen = existingPost.publishTransport != null && existingPost.publishTransport !== "SWELLO_PENDING";
          return (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-medium text-themed-dim">
                  Instagram settings
                </label>
                {canEdit && !isEditingInstagram && (
                  <button
                    onClick={() => {
                      const seed: Record<string, InstagramSettings> = {};
                      for (const t of igTargets) {
                        seed[t.connectedAccount.id] =
                          instagramSettingsFromTarget(t);
                      }
                      setEditInstagramByAccount(seed);
                      setEditSwelloInstagram(Object.fromEntries(igTargets.map(t => [t.connectedAccount.id, t.igFacebookCrosspost ?? null])));
                      setEditTrialReel(Object.fromEntries(igTargets.map(t => [t.connectedAccount.id, t.swelloTrialReel === true])));
                      setIsEditingInstagram(true);
                    }}
                    className="text-xs text-[var(--link)] hover:underline transition-colors"
                    data-testid="instagram-settings-edit"
                  >
                    Edit
                  </button>
                )}
              </div>
              {isEditingInstagram ? (
                <div className="space-y-3">
                  {igTargets.map((t) => (
                    <div key={t.connectedAccount.id} className="space-y-3">
                    {(existingInstagramAvailable(t.connectedAccount.id) || typeof editSwelloInstagram[t.connectedAccount.id] === "boolean") && <SwelloInstagramSettings accountId={t.connectedAccount.id} username={t.connectedAccount.username} value={editSwelloInstagram[t.connectedAccount.id] ?? null} available={existingInstagramAvailable(t.connectedAccount.id)} facebookAvailable={existingFacebookAvailable(t.connectedAccount.id)} defaultFacebook={existingInstagramAccount(t.connectedAccount.id)?.boostedFacebookCrosspost === true} disabled={isSavingInstagram} onChange={value => setEditSwelloInstagram(prev => ({ ...prev, [t.connectedAccount.id]: value }))} trialReelAvailable={existingInstagramAvailable(t.connectedAccount.id) && existingInstagramAccount(t.connectedAccount.id)?.swelloTrialReelAvailable === true} trialReel={editTrialReel[t.connectedAccount.id] === true} readOnly={instagramSettingsFrozen} onTrialReelChange={value => setEditTrialReel(prev => ({ ...prev, [t.connectedAccount.id]: value }))} />}
                    {typeof editSwelloInstagram[t.connectedAccount.id] !== "boolean" && !existingPost.premiumRail && <InstagramPostSettings
                      accountId={t.connectedAccount.id}
                      username={t.connectedAccount.username}
                      settings={
                        editInstagramByAccount[t.connectedAccount.id] ?? {
                          ...DEFAULT_INSTAGRAM_SETTINGS,
                        }
                      }
                      onChange={(next) =>
                        setEditInstagramByAccount((prev) => ({
                          ...prev,
                          [t.connectedAccount.id]: next,
                        }))
                      }
                    />}
                    </div>
                  ))}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={handleSaveInstagram}
                      disabled={isSavingInstagram || instagramSettingsFrozen}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
                      data-testid="instagram-settings-save"
                    >
                      {isSavingInstagram ? "Saving..." : "Save"}
                    </button>
                    <button
                      onClick={() => setIsEditingInstagram(false)}
                      className="glass-button px-4 h-9 text-body-sm text-themed-muted hover:text-themed"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {igTargets.map((t) => (
                    <div
                      key={t.connectedAccount.id}
                      className="flex items-start gap-2 text-xs text-themed-muted"
                    >
                      <Instagram className="w-3 h-3 mt-0.5 shrink-0 text-themed-dim" />
                      {/* Wraps, never truncates: the deal note is the point of this line at 390px. */}
                      <span className="min-w-0 break-words">
                        {formatHandle(t.connectedAccount.username)}:{" "}
                        {existingPost.premiumRail === true || typeof t.igFacebookCrosspost === "boolean" ? `Boosted posting · ${t.swelloTrialReel === true ? "trial reel" : "standard Reel"} · ${fbOn(t) ? "Facebook on" : "Instagram only"}${t.igFacebookCrosspost == null ? " · UGC deal setting" : ""}${typeof t.igFacebookCrosspost === "boolean" && (!existingInstagramAvailable(t.connectedAccount.id) || (t.igFacebookCrosspost && !existingFacebookAvailable(t.connectedAccount.id))) ? " · settings unavailable; choice retained" : ""}` : instagramSummaryLine(t)}
                      </span>
                    </div>
                  ))}
                  {!canEdit && (
                    <p className="text-[10px] text-themed-dim">
                      Settings lock once the post starts publishing.
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* Activity Logs */}
        {existingPost.logs && existingPost.logs.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-themed-dim mb-2">
              Activity Log
            </label>
            <div className="space-y-1.5">
              {(showAllLogs ? existingPost.logs : existingPost.logs.slice(0, 5)).map((log) => (
                <div key={log.id} className="flex items-start gap-2 text-xs">
                  {log.level === "ERROR" ? (
                    <XCircle className="w-3.5 h-3.5 text-[var(--color-danger)] shrink-0 mt-0.5" />
                  ) : log.level === "WARN" ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1 min-w-0">
                    {/* Same single mapping the post-detail Activity Log uses —
                        a creator never reads the raw provider blob by default,
                        and the untouched original stays behind the toggle. */}
                    {(() => {
                      const { summary, detail } = summarizePostLogMessage(log.message);
                      return (
                        <>
                          <p className="text-themed-muted">{summary}</p>
                          {detail && (
                            <details className="mt-1">
                              <summary className="cursor-pointer text-[10px] text-themed-dim hover:text-themed-muted">
                                Technical details
                              </summary>
                              <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-themed-dim">
                                {detail}
                              </p>
                            </details>
                          )}
                        </>
                      );
                    })()}
                    <p className="text-themed-dim text-[10px]">{timeAgo(log.createdAt)}</p>
                  </div>
                </div>
              ))}
            </div>
            {existingPost.logs.length > 5 && (
              <button
                onClick={() => setShowAllLogs(!showAllLogs)}
                className="text-[10px] text-[var(--link)] hover:underline mt-1.5 transition-colors"
              >
                {showAllLogs ? "Show less" : `Show all ${existingPost.logs.length} entries`}
              </button>
            )}
          </div>
        )}

        {/* Actions. A held post the approval deadline took off Swello (every
            target CANCELLED, the post still PENDING_APPROVAL) keeps Cancel (K17). */}
        {!((existingPost.publishTransport === "SWELLO" || existingPost.publishTransport === "SWELLO_PENDING") &&
          existingPost.status !== "PENDING_APPROVAL" &&
          (existingPost.targets.length > 0
            ? existingPost.targets.every(target => ["PUBLISHED", "CANCELLED"].includes(target.status))
            : ["PUBLISHED", "CANCELLED"].includes(existingPost.status))) && (
        <div className="flex items-center gap-2 pt-2 border-t border-themed">
          {/* The "Cancel warmup" button + its backend route
              (POST /api/posts/[id]/cancel-warmup) and the showCancelWarmupButton
              gate were removed in the Tier B warmup-strip cleanup — both were
              already unreachable dead code (no live caller). See git history
              for the original implementation if the warmup feature is ever
              restored. */}
          {/* ⛳ THE BOOSTED FREEZE, AS AN AFFORDANCE (see
              `boostedFreezeLockReason`). The 409 that actually stops this lives
              in `DELETE /api/posts/[id]`; this only makes sure the creator never
              presses a button that was never going to work. Read from the SAME
              two fields the route reads, so the two cannot disagree. */}
          <button
            disabled={isDeleting || boostedDeleteLock !== null}
            title={boostedDeleteLock ?? undefined}
            aria-disabled={boostedDeleteLock !== null}
            onClick={async () => {
              if (boostedDeleteLock) return;
              const swelloOwned = existingPost.publishTransport === "SWELLO" || existingPost.publishTransport === "SWELLO_PENDING";
              if (!confirm(swelloOwned ? "Cancel this post's scheduled targets? Your video will be kept." : "Delete this post? This removes the video and all data permanently.")) return;
              setIsDeleting(true);
              try {
                const res = await fetch(`/api/posts/${existingPost.id}`, { method: "DELETE" });
                const data = await res.json().catch(() => ({}));
                if (res.ok) {
                  // A delete refunds a boosted post; announce it (2026-09-06).
                  notifyCreditsChanged();
                  toast.success(data.cancelled ? "Post cancelled" : "Post deleted");
                  onPostCreated(); // triggers planner refresh
                } else {
                  toast.error(data.error || (swelloOwned ? "Failed to cancel post" : "Failed to delete"));
                  if (data.refreshRequired) {
                    notifyCreditsChanged();
                    const updated = await refetchExistingPost(existingPost.id);
                    if (updated) setExistingPost(updated);
                    (onPostUpdated ?? onPostCreated)();
                  }
                }
              } catch {
                toast.error(swelloOwned ? "Failed to cancel post" : "Failed to delete post");
              } finally {
                setIsDeleting(false);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] rounded-lg transition-all ml-auto disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)]"
          >
            <Trash2 className="w-3 h-3" />
            {existingPost.publishTransport === "SWELLO" || existingPost.publishTransport === "SWELLO_PENDING" ? (isDeleting ? "Cancelling..." : "Cancel post") : (isDeleting ? "Deleting..." : "Delete")}
          </button>
        </div>
        )}
        {boostedDeleteLock && (
          <p
            data-testid="boosted-delete-lock"
            className="pt-2 text-[11px] leading-relaxed text-themed-dim"
          >
            {boostedDeleteLock}
          </p>
        )}

        {/* Reference video viewer — opened from the attached-reference chip
            above. Unlink PATCHes the reference-video route back to null. */}
        {referenceViewerOpen && attachedReference && (
          <ReferenceVideoViewer
            open={referenceViewerOpen}
            onClose={() => setReferenceViewerOpen(false)}
            postId={existingPost.id}
            onScriptFilled={(t) => {
              setScript(t);
              // Edit mode renders existingPost.script (read-only view) — mirror
              // the confirmed fill there too or the display stays stale.
              setExistingPost((p) => (p ? { ...p, script: t } : p));
            }}
            snapshot={attachedReference.snapshot}
            referenceType={attachedReference.type}
            referenceVideoId={attachedReference.referenceVideoId}
            onUnlink={async () => {
              try {
                const res = await fetch(
                  `/api/posts/${existingPost.id}/reference-video`,
                  {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      type: null,
                      referenceVideoId: null,
                    }),
                  },
                );
                if (!res.ok) {
                  const body = await res.json().catch(() => ({}));
                  toast.error(body.error || "Failed to remove reference video.");
                  return false;
                }
                setAttachedReference(null);
                setExistingPost((post) => post ? { ...post, referenceVideoId: null, referenceVideoType: null, referenceVideoSnapshot: null } : post);
                setReferenceViewerOpen(false);
                return true;
              } catch (err) {
                toast.error(
                  err instanceof Error
                    ? err.message
                    : "Network error removing reference.",
                );
                return false;
              }
            }}
          />
        )}
      </div>
    );
  }

  // ─── Create form ──────────────────────────────────────────────────────────

  function renderCreateForm() {
    const restoredAgoLabel = restoredAt ? timeAgo(restoredAt) : null;
    // Ultra viral-script P3 — "why this works" format context. This form also
    // renders for a blank-draft script-drop row (no video/targets attached
    // yet — the common state for a FRESH script row, before the creator
    // films it), so `existingPost` may be loaded here too. Null (renders
    // nothing) for a genuinely new post (no existingPost at all) or any row
    // with no trendingFormatId.
    const formatContext = existingPost ? formatContextFor(existingPost) : null;
    // The deal's identity pill. ONE definition, rendered in one of two places:
    // on the boosted strip's line when this deal cannot be switched away from,
    // otherwise on its own below. `max-w-full truncate` so a long deal name
    // wraps the sentence rather than overflowing the strip at 390px.
    const dealPill = (
      <Badge
        className="max-w-full truncate text-xs"
        style={{
          backgroundColor: `${campaignColor}20`,
          borderColor: `${campaignColor}40`,
          color: campaignColor,
        }}
      >
        {campaignName}
      </Badge>
    );
    // True when the deal is fixed (assigned, and no second postable deal to
    // switch to) — the case whose pill row the owner asked to merge into the
    // boosted strip. The `<Select>` case keeps its own row and its label.
    const dealIsFixed =
      !!campaignId &&
      !(
        postableCampaigns &&
        postableCampaigns.length > 0 &&
        (!campaignId || postableCampaigns.length > 1)
      );
    return (
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* ⛳ THE BOOSTED RAIL, ANNOUNCED (owner, 2026-08-14). First thing in
            the form, above the deal picker, because it is the fact that
            changes what everything below MEANS: who publishes this post, what
            it costs, and why the rail control near the Schedule button is
            live at all. Re-picking a deal below swaps it live.

            Owner, 2026-08-31: *"combine these"* — when the deal is fixed, its
            pill rides this line instead of stacking a near-identical row under
            it that carried a SECOND boosted mark. */}
        {campaignBoosted && (
          <BoostedRailNote pill={dealIsFixed ? dealPill : undefined} />
        )}
        {/* The row's phase, under the boosted strip and above the deal
            picker — the same order as the existing-post view's header. Only a
            planned row (a draft with an id) has one; a new compose does not. */}
        {existingPostId && existingPost && (
          <div data-testid="slideout-planned-phase" className="flex items-center gap-2">
            <span className="text-sm font-medium text-themed-muted">Phase</span>
            {renderPhasePicker()}
          </div>
        )}
        {/* ─── Review outcome on a TARGET-LESS row ──────────────────────────
            THIS BRANCH IS THE OWNER'S BUG, and it is why the same panel is
            rendered twice rather than once.

            `isBlankDraftMode` is `targets.length === 0` — nothing to do with
            whether the post is real. A planner "+ Add" row that got a video and
            had the approval toggle raised goes to PENDING_APPROVAL, gets a
            review link, and can be DENIED — all while still having zero
            targets. It therefore renders THIS form, not `renderExistingPost`,
            so the denial banner that has lived down there since forever was
            never on screen for it: the owner asked "where does it show up on
            the post planner slide out?" and for his row the honest answer was
            "nowhere".

            The identical omission shipped green three times running (#1198,
            #1199, #1201) because every fixture had targets. It renders here
            now, and the tests fixture BOTH shapes.

            `onReplaceVideo` is deliberately NOT passed: this form already has
            the upload / Drive controls inline a few hundred pixels below, so
            pointing at a second replace panel would be the duplication the
            panel exists to avoid. */}
        {existingPost && (
          <ReviewOutcomePanel
            post={existingPost}
            brandOwnsApproval={!!existingPost.campaign?.brandId}
            isResubmitting={isResubmitting}
            onResubmit={handleResubmitForReview}
          />
        )}

        {/* Restored-draft banner — only when the draft is > 1 hour old.
            Fresh drafts (the common refresh-during-edit case) silently
            rehydrate without UI noise. */}
        {showRestoredBanner && (
          <div
            role="status"
            className="flex items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-3"
          >
            <RotateCcw className="w-4 h-4 mt-0.5 text-[var(--link)] shrink-0" />
            <div className="flex-1 text-sm">
              <p className="text-themed font-medium">
                Restored from your last edit
                {restoredAgoLabel ? ` (${restoredAgoLabel})` : ""}
              </p>
              <p className="text-xs text-themed-dim mt-0.5">
                We saved your work locally so a refresh wouldn&apos;t wipe it out.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                clearDraft();
                setShowRestoredBanner(false);
                setDescription("");
                setHashtags(campaignDefaultHashtags ?? "");
                setScheduledAt("");
                setSelectedAccounts(new Set(validAccounts.filter(preselectable).map((a) => a.id)));
                setSelectedCampaignId(initialCampaignId);
                setInspirationVideoId(null);
                setPersistedVideoId(null);
                setPersistedVideoFilename(null);
                setTiktokSettingsByAccount({});
                setSwelloDefaultsByAccount({});
                setSwelloSoundByAccount({});
                setYoutubeSettingsByAccount({});
                setSwelloYouTubeByAccount({});
                setInstagramSettingsByAccount({});
                resetSwelloInstagram();
                setNeedsReattachVideo(false);
              }}
              className="text-xs font-medium text-[var(--link)] hover:underline transition-colors px-2 py-1"
            >
              Discard
            </button>
          </div>
        )}

        {/* Re-attach banner — fired when the draft has form data but no
            videoUploadedPath. The most common cause is a refresh BEFORE
            the upload finished. We can't restore the binary; the user
            needs to re-pick the file. */}
        {needsReattachVideo && !file && !persistedVideoId && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-3"
          >
            <AlertTriangle className="w-4 h-4 mt-0.5 text-[var(--color-warning)] shrink-0" />
            <div className="flex-1 text-sm">
              <p className="text-themed font-medium">
                Your video upload didn&apos;t finish. Please re-attach.
              </p>
              <p className="text-xs text-themed-dim mt-0.5">
                We restored your caption and settings, but the file itself
                can&apos;t be recovered from a refresh mid-upload.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNeedsReattachVideo(false)}
              className="text-xs font-medium text-[var(--color-warning)] hover:underline transition-colors px-2 py-1"
              aria-label="Dismiss"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Campaign selector or tag. Same <Select> whether a campaign is
            already assigned or not — pre-submission (this form only ever
            renders for a brand-new post or a blank draft with zero targets,
            see isBlankDraftMode below), so re-assigning here never touches a
            live/published target. Once a campaign IS assigned, a second
            postable campaign has to actually exist to switch to — one
            postable campaign total means it's already the one selected, so
            it falls back to a static pill instead of a dropdown offering no
            real alternative.

            ⛳ THE STATIC PILL IS NOT ALWAYS RENDERED HERE (owner, 2026-08-31:
            *"combine these"* over a screenshot of the boosted strip with this
            pill row stacked under it, and *"remove this"* over the reason
            line). On a BOOSTED deal with nothing to switch to, the pill is
            handed to `BoostedRailNote` above and rides ITS line — which is
            also what deletes the second boosted mark, since the two rows that
            each carried one are now a single row.

            ⚠️ THE SWITCHER ITSELF IS UNTOUCHED. The `<Select>` branch below is
            what does real work (two or more postable deals, or none assigned
            yet) and renders exactly as it did, in place, with its label — a
            dropdown does not belong inside a one-line callout. Only the
            can't-switch fallback moved.

            "No other UGC deals available to switch to" is DELETED, not moved:
            it explained an absence on a control that no longer looks like a
            control. */}
        {postableCampaigns &&
        postableCampaigns.length > 0 &&
        (!campaignId || postableCampaigns.length > 1) ? (
          <div>
              <label className="block text-sm font-medium text-themed-muted mb-2">
                UGC Deal
              </label>
              <Select
                value={selectedCampaignId || undefined}
                onValueChange={(id) => {
                  const c = postableCampaigns.find((option) => option.id === id);
                  if (!c) return;
                  setSelectedCampaignId(c.id);
                  setSwelloSoundByAccount({});
                  setSwelloDefaultsByAccount({});
                  resetSwelloInstagram();
                  setHashtags(c.defaultHashtags ?? "");
                  setSelectedAccounts(
                    new Set(
                      c.connectedAccounts
                        .filter((a) => preselectable(a) && (!a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()))
                        .map((a) => a.id)
                    )
                  );
                }}
              >
                <SelectTrigger className="w-full max-w-full">
                  <SelectValue placeholder="Select a UGC deal">
                    {selectedCampaignId && (
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: campaignColor ?? "var(--color-primary)" }}
                        />
                        <span className="truncate">{campaignName}</span>
                        {/* The rail travels with the choice: picking a
                            different deal in this very dropdown can flip this
                            post from free-and-API to hand-posted-and-billed,
                            so the mark has to be ON the control, not only in
                            the list it came from. */}
                        {campaignBoosted && <BoostedMark className="shrink-0" />}
                      </span>
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {postableCampaigns.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: c.color ?? "var(--color-primary)" }}
                        />
                        <span className="truncate">{c.name}</span>
                        {isPartnerRailCampaign(c) && (
                          <BoostedMark className="shrink-0" />
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!selectedCampaignId && (
                <p className="text-xs text-[var(--color-warning)] mt-2">Select a UGC deal to continue</p>
              )}
            </div>
        ) : campaignId && !campaignBoosted ? (
          <div className="flex flex-wrap items-center gap-2">{dealPill}</div>
        ) : null}

        {/* Reference video — the SAME chooser as the planner row's "Add
            reference" cell, attached to THIS post. The planner pre-creates a
            draft row before opening the slideout, so `existingPostId` is
            present while composing; the picker attaches to it and handleSubmit
            PATCHes that same draft on save. Row button ↔ slideout are linked:
            both write the post's referenceVideo via /api/posts/[id]/
            reference-video. Pro-gated (the picker enforces the gate too).
            First section in the panel (owner request 2026-07-22): the
            creator picks/attaches their inspiration before writing the
            caption, so it's the opening step, not an afterthought lower
            down. Its "This campaign" tab is also the ONLY inspiration
            browsing entry point — there's no separate browse button near
            Caption/Script below. */}
        {existingPostId && (
          <div data-testid="reference-video-section">
            <label className="block text-sm font-medium text-themed-muted mb-2 flex items-center gap-2">
              <VideoIcon className="w-4 h-4" />
              Inspiration &amp; reference video
            </label>
            {attachedReference ? (
              // ⚠️ 2026-08-14 — VIEWING an already-attached reference stays
              // clickable regardless of plan (read-only, already-fetched
              // client state; no server call). Only "Change" — the actual
              // Pro-gated action — is withheld for a non-Pro account.
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReferenceViewerOpen(true)}
                  className="flex items-center gap-2 flex-1 min-w-0 rounded-xl surface-secondary border border-themed p-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <span className="w-7 h-7 rounded-md overflow-hidden bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                    {attachedReference.snapshot.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={attachedReference.snapshot.thumbnailUrl}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <VideoIcon className="w-4 h-4 text-themed-dim" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-themed truncate">
                      {attachedReference.snapshot.title?.trim() || "Reference video"}
                    </span>
                    <span className="block text-micro font-mono uppercase text-themed-dim">
                      {attachedReference.snapshot.platform ?? "linked"}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setReferencePickerOpen(true)}
                  className="text-xs text-[var(--link)] hover:underline transition-colors shrink-0 px-2"
                >
                  Change
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setReferencePickerOpen(true)}
                className="flex items-center gap-2 w-full rounded-xl surface-secondary border border-dashed border-themed p-2.5 text-sm text-themed-muted hover:text-themed hover:border-[var(--color-primary)] transition-colors"
              >
                <Plus className="w-4 h-4 shrink-0" />
                Browse inspiration · add reference
              </button>
            )}
            <InspirationPickerPanel
              postId={existingPostId}
              open={referencePickerOpen}
              onClose={() => setReferencePickerOpen(false)}
              campaignId={campaignId || null}
              onUseTranscript={(t, videoId) => {
                setScript(t);
                setInspirationVideoId(videoId);
              }}
              onPicked={(update) => {
                setAttachedReference(update);
                // The server auto-fills the post's script from the reference's
                // stored transcript when it was empty — mirror that here so the
                // Script field updates without waiting for a refetch (never
                // clobbers text the user already typed).
                if (update.script) {
                  setScript((cur) => (cur ? cur : update.script ?? ""));
                }
                setReferencePickerOpen(false);
                toast.success("Reference video attached.");
              }}
            />
            {referenceViewerOpen && attachedReference && (
              <ReferenceVideoViewer
                open={referenceViewerOpen}
                onClose={() => setReferenceViewerOpen(false)}
                postId={existingPostId}
                onScriptFilled={(t) => {
              setScript(t);
              // Edit mode renders existingPost.script (read-only view) — mirror
              // the confirmed fill there too or the display stays stale.
              setExistingPost((p) => (p ? { ...p, script: t } : p));
            }}
                snapshot={attachedReference.snapshot}
                referenceType={attachedReference.type}
                referenceVideoId={attachedReference.referenceVideoId}
                onUnlink={async () => {
                  try {
                    const res = await fetch(
                      `/api/posts/${existingPostId}/reference-video`,
                      {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          type: null,
                          referenceVideoId: null,
                        }),
                      },
                    );
                    if (!res.ok) {
                      const body = await res.json().catch(() => ({}));
                      toast.error(body.error || "Failed to remove reference video.");
                      return false;
                    }
                    setAttachedReference(null);
                    setExistingPost((post) => post ? { ...post, referenceVideoId: null, referenceVideoType: null, referenceVideoSnapshot: null } : post);
                    setReferenceViewerOpen(false);
                    return true;
                  } catch (err) {
                    toast.error(
                      err instanceof Error
                        ? err.message
                        : "Network error removing reference.",
                    );
                    return false;
                  }
                }}
              />
            )}
          </div>
        )}

        {/* Caption — posted to platforms. Single-line by design (owner
            request 2026-07-22): a caption is one line, not a multi-line
            block — the Script field below is where longer notes belong. */}
        <div data-testid="caption-section">
          <label className="flex items-center gap-1.5 text-sm font-medium text-themed-muted mb-2">
            Caption
            <CaptionDriveHint />
          </label>
          {/* ⛔ No "This will be posted as the caption on ..." line. Owner,
              2026-08-31: *"remove the subtext"*. The label says Caption. */}
          <input
            type="text"
            className="w-full glass-input px-4 py-2.5 text-sm"
            placeholder="Write an engaging caption..."
            value={description}
            onChange={(e) => {
              if (e.target.value.length <= MAX_DESC_LENGTH) {
                setDescription(e.target.value);
              }
            }}
            onKeyDown={(e) => {
              // Single-line field sitting inside the create-form <form> —
              // block Enter so it can't implicitly submit ("Schedule")
              // while the creator is still typing a caption.
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          <div
            className={`text-right text-xs mt-1 ${
              description.length > MAX_DESC_LENGTH * 0.9
                ? "text-[var(--color-warning)]"
                : "text-themed-dim"
            }`}
          >
            {description.length} / {MAX_DESC_LENGTH}
          </div>
        </div>

        {/* Hashtags — moved directly under Caption (owner request
            2026-07-22). */}
        <div data-testid="hashtags-section">
          <label className="block text-sm font-medium text-themed-muted mb-2 flex items-center gap-2">
            <Hash className="w-4 h-4" />
            Hashtags
          </label>
          <textarea
            className="w-full h-16 glass-input resize-none p-4 text-sm"
            placeholder="#brand #marketing #ugc"
            value={hashtags}
            onChange={(e) => {
              const val = e.target.value;
              if (countHashtags(val) <= MAX_HASHTAGS) setHashtags(val);
            }}
            maxLength={2200}
          />
          {/* ⛔ No "Appended to description at posting time" line. Owner,
              2026-08-31: *"remove the subtext"*. Only the counter is left, so
              the row is justify-end and not justify-between. */}
          <div className="flex justify-end text-xs mt-1">
            <span
              className={
                countHashtags(hashtags) >= MAX_HASHTAGS
                  ? "text-[var(--color-warning)]"
                  : "text-themed-dim"
              }
            >
              {countHashtags(hashtags)} / {MAX_HASHTAGS} · @mentions don&apos;t count
            </span>
          </div>
          {canSetCampaignDefaultHashtags && (
            <div className="mt-2">
              <SetDefaultHashtagsPrompt
                campaignId={campaignId}
                campaignName={campaignName}
                suggestedValue={hashtags}
                onSaved={(value) => {
                  setSavedDefaultHashtags((prev) => ({
                    ...prev,
                    [campaignId]: value,
                  }));
                  // Fill the current draft too when its hashtags box is still
                  // empty — new drafts pick the default up as they already do.
                  if (!hashtags.trim()) setHashtags(value);
                }}
              />
            </div>
          )}
        </div>

        {/* Script — personal notes, not posted. Auto-grows with content
            (field-sizing: content, same pattern as PostCommentThread /
            HelpChat) and normalizes to one sentence per line on BLUR and
            PASTE only (owner request 2026-07-22) — never per keystroke,
            which would fight the cursor mid-type. Pure split logic lives in
            lib/planner/script-sentences.ts (unit-tested in isolation). */}
        <div data-testid="script-section">
          <label className="block text-sm font-medium text-themed-muted mb-2 flex items-center gap-2">
            <MessageSquare className="w-4 h-4" />
            Script
          </label>
          <textarea
            className="w-full min-h-[6rem] glass-input resize-y p-4 text-sm"
            style={{ fieldSizing: "content" } as React.CSSProperties}
            placeholder="Your talking points, script notes..."
            value={script}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw.length > 5000) return;
              // Pasted text normalizes immediately; typed keystrokes pass
              // through untouched (a final normalize also runs on blur,
              // below, so this is a shortcut for paste, not the only path).
              const inputType = (e.nativeEvent as InputEvent).inputType;
              setScript(
                inputType === "insertFromPaste"
                  ? normalizeScriptSentences(raw)
                  : raw,
              );
            }}
            onBlur={() => setScript((cur) => normalizeScriptSentences(cur))}
          />
          <div className="text-right text-xs mt-1 text-themed-dim">
            {script.length} / 5000
          </div>
        </div>

        {/* Ultra viral-script P3 — format context. Renders for a blank-draft
            script-drop row before the creator has filmed/attached video —
            the common state this form covers. Only when the drop's pick
            matched a published TrendingFormat; null otherwise. */}
        {formatContext && (
          <div
            className="flex items-start gap-2 surface-secondary border border-themed p-3"
            data-testid="format-context-section"
          >
            <MeaningIcon meaning="idea" icon={Sparkles} className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-themed">{formatContext.name}</p>
              {formatContext.whyThisWorks && (
                <p className="text-xs text-themed-muted mt-0.5">{formatContext.whyThisWorks}</p>
              )}
            </div>
          </div>
        )}

        {/* ── Raw clips FIRST, the final video second ──────────────────
            Owner, 2026-08-19: *"the raw clips section to editor section should
            be above the final vid section"*. It also stops being NESTED inside
            the final-video box, which is what made two different things read
            as one upload in the first place. */}
        <RawClipsArea postId={existingPost?.id ?? existingPostId ?? null}>
          <SendClipsToEditorButton
            onChooseReference={() => setReferencePickerOpen(true)}
            postId={existingPost?.id ?? existingPostId ?? null}
            referenceVideoId={attachedReference?.referenceVideoId ?? existingPost?.referenceVideoId ?? null}
            status={existingPost?.status ?? null}
            creativePhase={existingPost?.creativePhase ?? "NOT_STARTED"}
            job={existingPost ? {
              editClaimDueAt: existingPost.editClaimDueAt,
              editDeliveryDueAt: existingPost.editDeliveryDueAt,
              videoId: existingPost.video?.id ?? existingPost.videoId,
              editedVideoId: existingPost.editedVideo?.id ?? null,
              editorState: existingPost.editorState,
              openPaidEditRequest: existingPost.openPaidEditRequest,
            } : undefined}
            hasVideo={Boolean(persistedVideoId)}
            brandId={existingPost?.campaign?.brandId ?? null}
            size="panel"
          />
        </RawClipsArea>

        {/* ⛔ NO BATCH ENTRY IN A PLANNING ROW. Owner, 2026-08-31, on the
            "Sending several? Send many at once" prompt that used to sit here:
            *"remove this, you cant do mulitple in one planning row"*.

            It was not a broken link. `BatchSendToEditorEntry` expanded
            `BatchSendToEditorPanel` INLINE, inside this one row's form, and
            that panel mints its own posts and hands each one off — so pressing
            it opened a many-video board inside a surface that describes one
            video, and finishing there silently left this row unsent. The batch
            board is still reachable, on the surface that is actually about a
            set of videos: the editing queue page mounts
            `BatchSendToEditorPanel` directly
            (`components/creator-editing/EditingQueueView.tsx`). Nothing was
            made unreachable by this removal. */}
        {/* Video upload */}
        <div>
          {/* Named, not just "Video" — this box and the Raw clips area below
              it are two different things (owner 2026-08-18). */}
          <label className="block text-sm font-medium text-themed-muted flex items-center gap-2">
            <VideoIcon className="w-4 h-4" />
            {FINAL_VIDEO_AREA_TITLE}
          </label>

          {/* Upload mode toggle */}
          <div className="flex gap-2 mb-3">
            <button
              type="button"
              onClick={() => { if (uploadMode !== "file") resetSwelloInstagram(); setUploadMode("file"); }}
              className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
                uploadMode === "file"
                  ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] text-[var(--link)]"
                  : "surface-secondary border border-themed text-themed-muted hover:bg-[var(--surface-hover)]"
              }`}
            >
              <UploadCloud className="w-4 h-4" />
              File
            </button>
            <button
              type="button"
              onClick={() => { if (uploadMode !== "drive") resetSwelloInstagram(); setUploadMode("drive"); }}
              className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
                uploadMode === "drive"
                  ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] text-[var(--link)]"
                  : "surface-secondary border border-themed text-themed-muted hover:bg-[var(--surface-hover)]"
              }`}
            >
              <Link className="w-4 h-4" />
              Drive
            </button>
          </div>

          {uploadMode === "file" ? (
            <>
              {/* Rehydrated-upload card: when a previously-completed upload
                  was restored from a saved draft, we show the filename + a
                  "remove" affordance instead of the file-picker. No preview
                  thumbnail (the binary isn't in localStorage) but the
                  schedule submit reuses the persisted videoId. */}
              {!file && persistedVideoId ? (
                <div className="rounded-xl bg-black/5 dark:bg-black/40 border border-themed p-3 flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] flex justify-center items-center border border-themed shrink-0">
                    <CheckCircle2 className="w-4 h-4 text-[var(--color-success)]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-themed font-medium truncate">
                      {persistedVideoFilename ?? "Uploaded video"}
                    </p>
                    <p className="text-xs text-themed-dim">
                      {persistedVideoId === existingPost?.editedVideo?.id
                        ? "Your editor's cut, ready to schedule"
                        : "Uploaded earlier, ready to schedule"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveUploadedVideo()}
                    disabled={isUploading || isRemovingVideo}
                    className="p-1.5 rounded-full bg-themed-hover text-themed-dim hover:text-themed transition-colors disabled:opacity-50"
                    aria-label="Remove uploaded video"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : !file ? (
                <div
                  className={`relative border border-dashed p-6 text-center transition-colors duration-state ease-state group ${
                    isUploading
                      ? "cursor-not-allowed opacity-50 border-[var(--border-strong)]"
                      : "cursor-pointer"
                  } ${
                    isDragging
                      ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] scale-[1.02]"
                      : "border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!isUploading) setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={isUploading ? (e) => e.preventDefault() : handleFileDrop}
                  onClick={() => {
                    if (isUploading) return;
                    fileInputRef.current?.click();
                  }}
                >
                  <input
                    type="file"
                    accept="video/*"
                    className="hidden"
                    ref={fileInputRef}
                    onChange={handleFileSelect}
                    disabled={isUploading}
                  />
                  <UploadCloud
                    className={`w-8 h-8 mx-auto mb-2 ${
                      isDragging
                        ? "text-[var(--link)]"
                        : "text-themed-muted group-hover:text-[var(--link)]"
                    }`}
                  />
                  <p className="text-themed font-medium text-sm mb-1">
                    {isDragging
                      ? "Drop your video here"
                      : "Click or drag to upload"}
                  </p>
                  <p className="text-xs text-themed-dim">
                    MP4, MOV, WebM up to 500MB
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {videoPreviewUrl && (
                    <div className="bg-[var(--loud)] border border-[var(--hairline)] mx-auto overflow-hidden" style={{ maxWidth: 200 }}>
                      <video
                        key={videoPreviewUrl}
                        className="w-full rounded-xl"
                        controls
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          // Capture duration for TikTok CSG enforcement.
                          // Browsers report Infinity on some WebM files
                          // until further interaction — guard with isFinite.
                          const d = (e.target as HTMLVideoElement).duration;
                          setVideoDurationSec(
                            Number.isFinite(d) && d > 0 ? d : null,
                          );
                        }}
                        {...(videoThumbUrl ? { poster: videoThumbUrl } : {})}
                      >
                        <source src={videoPreviewUrl} type={file?.type || "video/mp4"} />
                      </video>
                    </div>
                  )}

                  <div className="relative rounded-xl bg-black/5 dark:bg-black/40 border border-themed p-3 flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] flex justify-center items-center border border-themed shrink-0">
                      <VideoIcon className="w-4 h-4 text-themed-muted" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-themed font-medium truncate">
                        {file.name}
                      </p>
                      <p className="text-xs text-themed-dim">
                        {(file.size / (1024 * 1024)).toFixed(2)} MB
                      </p>
                    </div>
                    {/* During an upload this is a real CANCEL, not a disabled
                        remove button. It used to be `disabled={isUploading}`,
                        so the one moment a user most wants out — watching a
                        222 MB file crawl — was the one moment the X did
                        nothing. Aborting tears down every in-flight part XHR
                        and fires AbortMultipartUpload so the parts already
                        sent stop being billed. */}
                    <button
                      type="button"
                      onClick={() => { resetSwelloInstagram(); if (isUploading) cancelUpload(); else setFile(null); }}
                      aria-label={isUploading ? "Cancel upload" : "Remove selected video"}
                      title={isUploading ? "Cancel upload" : "Remove selected video"}
                      className="p-1.5 rounded-full bg-themed-hover text-themed-dim hover:text-themed transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2">
              <Input
                type="url"
                placeholder="https://drive.google.com/file/d/..."
                value={driveUrl}
                onChange={(e) => { setDriveUrl(e.target.value); resetSwelloInstagram(); }}
                className="w-full"
                disabled={isUploading}
              />
              {/* ⛔ No "Paste a Google Drive share link ..." line. Owner,
                  2026-08-31: *"remove the subtext"*. The input's own
                  placeholder already shows a Drive URL. */}
              {/* Blank-draft: attach now (same as file pick) so the review
                  URL mints under the upload before Schedule. Brand-new
                  composer still waits for Schedule submit. */}
              {isBlankDraftMode && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleBlankDraftDriveAttach()}
                  isLoading={isUploading}
                  disabled={!driveUrl.trim() || isUploading}
                >
                  Attach from Drive
                </Button>
              )}
            </div>
          )}

          {/* Upload progress */}
          {isUploading && (
            <div className="space-y-1.5 mt-2">
              <div className="h-1.5 w-full bg-[var(--surface-secondary)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--color-primary)] transition-[width] duration-500 ease-out"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
              <p className="text-xs text-[var(--link)] font-medium text-right">
                {uploadProgress}%
              </p>
            </div>
          )}

          {/* Cover image — same node, same placement relative to the video as
              renderExistingPost, so the two branches cannot drift again. */}
          <div className="mt-3">{coverSection}</div>

          {/* Public brand-review URL — directly under the video upload, same
              placement as renderExistingPost. Renders nothing unless the
              server minted an eligible link after early-attach. */}
          {existingPost?.reviewLink && (
            <div className="mt-3" data-testid="create-form-review-link">
              <ReviewLinkShare
                link={existingPost.reviewLink}
                variant="detail"
                postId={existingPost.id}
              />
            </div>
          )}
          {/* `persistedVideoId` ONLY — not `|| file`. A picked-but-not-yet
              uploaded file is not something the editor can be handed:
              `handleBlankDraftFileUpload` sets `file` and CLEARS
              `persistedVideoId` before the PUT, so `|| file` painted an
              enabled control for the whole upload, and pressing it PATCHed
              HAND_OFF against a draft with no video — a guaranteed server
              rejection shown as an inline error. The video id is the only
              state that means "there is footage to send". */}
          {/* Renders ALWAYS; `hasVideo` decides enabled-vs-explained.
              #1340 narrowed this from `persistedVideoId || file` to
              `persistedVideoId` — that reasoning still holds and is preserved
              in `hasVideo` below: a picked-but-not-yet-uploaded `file` is not
              something the editor can be handed, because
              `handleBlankDraftFileUpload` CLEARS `persistedVideoId` before the
              PUT, so `|| file` painted an ENABLED control for the whole upload
              and pressing it PATCHed HAND_OFF against a draft with no video.
              What changed is only that the refusal is now VISIBLE instead of
              blank — the control no longer vanishes while there is no video. */}
          {/* The other end of the hand-off, on THIS branch too. A planner row
              with no targets yet renders the create form (isBlankDraftMode),
              not renderExistingPost — so a row whose editor had already
              delivered showed the hand-off control and NO way to accept the
              cut. Same component, same copy, so the surfaces cannot drift. */}
          {existingPost && <PostEditorContact postId={existingPost.id} />}
          {existingPost && (
            <EditorDeliveryCard
              postId={existingPost.id}
              editedVideo={existingPost.editedVideo}
              editedVideoUrl={existingPost.editedVideoUrl}
              currentVideoId={
                existingPost.video?.id ?? existingPost.videoId ?? null
              }
              onUsed={(videoId) => {
                // The accepted cut IS this form's final video. Owner,
                // 2026-10-15: *"if I hit use video that si the final video
                // file"*. The submit guard and the Final video box read
                // `persistedVideoId`, which only the load hydration and the
                // upload paths set, so accepting left both empty and Schedule
                // said "Please select a video file." until a reopen. Same
                // state writes as an upload's attach (patchBlankDraftVideoId).
                if (uploadMode !== "file") resetSwelloInstagram();
                setUploadMode("file");
                setPersistedVideoId(videoId);
                setPersistedVideoFilename(existingPost.editedVideo?.filename ?? null);
                setSwelloSoundByAccount({});
                setNeedsReattachVideo(false);
                // The length TikTok checks belongs to a file picked earlier,
                // not this cut: unknown again, like a reopen.
                setVideoDurationSec(null);
                setExistingPost((prev) =>
                  prev
                    ? {
                        ...prev,
                        videoId,
                        // The card reads `video?.id` first, so patch the row the
                        // way an upload's attach does or it offers Use again
                        // until the refetch lands.
                        video: {
                          id: videoId,
                          filename: prev.editedVideo?.filename ?? prev.video?.filename ?? "Video",
                          sizeBytes: prev.video?.sizeBytes ?? "0",
                          mimeType: prev.video?.mimeType ?? "video/mp4",
                        },
                      }
                    : prev,
                );
                // ⚠️ THE REFETCH IS NOT OPTIONAL HERE EITHER. Accepting the cut
                // rotates the review link SERVER-SIDE (PR #1371 mints it on
                // every `videoId` change), and the share block ~30 lines above
                // renders off `existingPost.reviewLink`. Patching `videoId`
                // locally and stopping meant the link this branch is supposed
                // to reveal never appeared — the sibling branch in
                // `renderExistingPost` has always refetched. Nothing is minted
                // here; this only reads what the accept already produced.
                void (async () => {
                  const updated = await refetchExistingPost(existingPost.id);
                  if (updated) setExistingPost(updated);
                  (onPostUpdated ?? onPostCreated)();
                })();
              }}
              onDismissed={() =>
                setExistingPost((prev) =>
                  prev
                    ? { ...prev, editedVideo: null, editedVideoUrl: null }
                    : prev,
                )
              }
              onRevisionRequested={() =>
                setExistingPost((prev) =>
                  prev
                    ? {
                        ...prev,
                        creativePhase: "EDITING",
                        editorState: "NOT_STARTED",
                      }
                    : prev,
                )
              }
            />
          )}
        </div>

        {/* Schedule date/time */}
        <div>
          <div className="flex items-center justify-between mb-2">
            {/* data-testid, not the text: the copy now depends on the
                approval hold, so tests that only care WHERE this field sits
                must not be coupled to which of the two labels is showing. */}
            <label
              data-testid="schedule-label"
              className="block text-sm font-medium text-themed-muted flex items-center gap-2"
            >
              <Clock className="w-4 h-4" />
              {/* When the post is held, this field is no longer "when it
                  publishes" — it is the earliest it CAN publish, and only
                  after it is approved. Saying "Schedule" there would be the
                  same lie the disabled Post Now toggle avoids. */}
              {creatorHoldActive ? "Publish no earlier than" : "Schedule"}
            </label>
            {/* Post Now — short-circuits scheduling for immediate publish.
                Useful for app-review screencasts (no waiting) and demos.
                Implementation notes:
                  - toLocalDatetimeString truncates to minute precision, so
                    raw now+45s would land in the past for ~half the minute.
                    Round UP to the next minute boundary, with a 90 s floor.
                    That guarantees ≥30 s clear of the backend min buffer
                    (and ≥0 s clear after truncation) in every case.
                  - Warmup needs 5 min of lead time — disable it on Post Now. */}
            {/* R3: a held post IGNORES postNow. The server computes
                `needsLeadTime = willRunWarmup || needsApproval` and forces a
                5-minute floor, so with approval on, "Post now" would sit right
                above the approval toggle and visibly not post now. Disable it
                (and drop any prior postNow intent) instead of letting it lie. */}
            {!premiumRail && <label
              htmlFor="post-now-switch"
              className={`flex items-center gap-2 text-xs font-medium select-none ${
                creatorHoldActive
                  ? "text-themed-dim cursor-not-allowed opacity-60"
                  : "text-themed-muted cursor-pointer"
              }`}
              data-testid="post-now-toggle"
              title={
                creatorHoldActive
                  ? "Unavailable while this post requires approval. It publishes after you approve it."
                  : undefined
              }
            >
              <Clock className="w-3 h-3 text-[var(--link)]" />
              <span>Post now</span>
              <Toggle
                id="post-now-switch"
                // POSTING_PAUSED closes publishing, and "Post now" IS publishing
                // (the server 503s it). Off while paused, same as Schedule Post.
                disabled={creatorHoldActive || postingPausedNow}
                checked={
                  postNowMode && !creatorHoldActive && !postingPausedNow
                }
                onChange={(on) => {
                  if (on) {
                    // Round up to the next minute mark at least 15 s
                    // ahead. postNowMode=true tells the backend to allow
                    // the 10 s minimum buffer instead of the default 30 s
                    // so the BullMQ pickup is almost immediate.
                    const target =
                      Math.ceil((Date.now() + 15_000) / 60_000) * 60_000;
                    setScheduledAt(
                      toLocalDatetimeString(new Date(target)),
                    );
                    // (hidden: auto-warmup feature disabled in UI — runWarmup is now a const false)
                    // if (runWarmup) setRunWarmup(false);
                  }
                  setPostNowMode(on);
                }}
                ariaLabel="Post now"
                tone="blue"
                size="sm"
                testId="post-now-switch"
              />
            </label>}
          </div>
          <DateTimePicker
            value={scheduledAt}
            onChange={(val) => {
              setScheduledAt(val);
              // Manual change after a Post Now click clears the
              // postNow mode so the user can re-schedule out into
              // the future without the 10 s backend buffer in play.
              if (postNowMode) setPostNowMode(false);
            }}
            min={getLocalNow()}
            className="w-full"
            // Buffer mirrors the backend, from the backend's own constant:
            // 3 hours on the boosted rail (the partner posts these by hand),
            // else 5 min if warmup must run before publish, else 0.
            minLeadMinutes={minLeadMinutes}
          />
          {leadTimeWarning && (
            <p
              role="status"
              data-testid="lead-time-warning"
              className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-2 text-xs text-[var(--color-danger)]"
            >
              {leadTimeWarning}
            </p>
          )}
          {premiumRail && !leadTimeWarning && (
            <BoostedSlotHint
              scheduledAt={scheduledAt}
              accountIds={Array.from(selectedAccounts)}
              postId={existingPostId}
              onUseSlot={(iso) => setScheduledAt(toLocalDatetimeString(new Date(iso)))}
            />
          )}
        </div>

        {/* ─── Require approval — the creator's own pre-publish hold ──────────
            ON BY DEFAULT for a post that does not exist yet. The post is held
            at "Pending approval" with no publish job until it is released,
            either here in the app or by whoever holds its review link.

            `checked` is `effectiveRequireApproval`, NOT the raw `requireApproval`
            state: this form also renders for a planner-created DRAFT row
            (`isBlankDraftMode` — a real ScheduledPost with no targets yet), and
            that row has a persisted column. Reading the local default-ON state
            there is the owner's three-times-reported bug — the control showed
            green while the column said null.

            onChange PATCHes immediately once a row exists (see
            `handleRequireApprovalChange`), so closing the slide-out without
            pressing Schedule cannot lose the change.

            Hidden when a BRAND owns approval on the selected campaign: there
            the brand's setting decides and this flag is never read
            (lib/approval/gate.ts), so the control would do nothing.

            testId is `creator-require-approval-toggle`, NOT
            `require-approval-toggle` — that one belongs to the brand-side
            ApprovalModeCard and is asserted in its own test. It also stays
            distinct from the existing-post view's
            `existing-creator-require-approval-toggle`: the two are rendered by
            MUTUALLY EXCLUSIVE branches (see the SlideoutPanel body — a post is
            either blank-draft/new → this form, or filled → renderExistingPost),
            and keeping the ids apart is what stops a test from passing against
            the control it did not mean to assert. */}
        {!brandApprovalManaged && (
          <Toggle
            checked={effectiveRequireApproval}
            onChange={handleRequireApprovalChange}
            disabled={!!existingPost && isSavingRequireApproval}
            tone="emerald"
            testId="creator-require-approval-toggle"
            label="Require approval before publishing"
            /* ⛔ NO `description`. Owner, 2026-08-31, from a screenshot of the
               same control in the composer: the "Pending approval" sentence
               under this toggle is gone on every surface that carries it. The
               label plus the switch's own on/off state say it. Do not put one
               back on either of the two mutually exclusive branches here. */
          />
        )}


        {/* (hidden: auto-warmup feature disabled in UI — "Run warmup before
            posting" toggle removed. Original JSX preserved below for recovery;
            `runWarmup` is now a const false so the API body still sends it.)

            <div className="flex items-center justify-between opacity-60">
              <div>
                <p className="text-sm font-medium text-themed">
                  Run warmup before posting
                </p>
                <p className="text-xs text-themed-dim mt-0.5">
                  Warmup before posting is currently disabled. Posts publish without a pre-warm step.
                </p>
              </div>
              <Toggle
                checked={runWarmup}
                onChange={setRunWarmup}
                ariaLabel="Run warmup before posting"
                tone="blue"
                testId="warmup-toggle"
                className="flex-shrink-0 ml-3"
                disabled
              />
            </div>
        */}

        {/* ⛳ THE RAIL, CHOSEN DIRECTLY ABOVE THE LIST IT REWRITES. Owner,
            2026-08-31, verbatim: *"For account selection on the Post Planner
            slide out, this is where the Boosted vs Normal tab should be for
            social media accounts selection"*.

            It used to sit beside the Schedule button, next to the price it
            decides — but the thing it VISIBLY changes is `validAccounts` (the
            rails are disjoint, so every pick is replaced on a flip), and a
            switch a whole panel away from its own effect reads as broken. The
            price still follows it: `PremiumPostCostNote` re-renders from the
            same `rail` state on the submit button below.

            A NORMAL deal renders no switch here, only the guidance line — the
            boosted rail is unreachable on it, not merely unselected (see
            PostRailChoice). */}
        <PostRailChoice
          boostLive={boostLive}
          rail={rail}
          onRailChange={setRail}
          className="mb-4"
          uncoveredDealId={
            boostLive && activeCampaign?.boostedPostingCovered === false ? activeCampaign.id : null
          }
          uncoveredReason={activeCampaign?.boostedPostingUncoveredReason ?? null}
        />

        {/* Account checkboxes */}
        <div>
          <label className="block text-sm font-medium text-themed-muted mb-2">
            Accounts
          </label>
          {validAccounts.length === 0 ? (
            /* ⛳ AN EMPTY RAIL SAYS WHICH RAIL IS EMPTY. A boosted deal can hold
               partner handles and no accounts of the creator's own, or the
               reverse, so "No connected accounts." on a deal that plainly HAS
               accounts reads as a broken screen. The way out differs too: only
               the Ripple team can add a partner handle, so the connect link is
               a false affordance on the boosted rail and is not offered there. */
            <div
              data-testid="accounts-empty-rail"
              className="py-4 text-center border border-dashed border-themed rounded-xl"
            >
              <p className="mx-auto max-w-sm px-3 text-sm text-themed-dim">
                {listRail ? emptyRailNotice(listRail) : "No connected accounts."}
              </p>
              {listRail !== "BOOSTED" && (
                <a
                  href={`/campaigns/${campaignId}`}
                  className="text-xs text-[var(--link)] hover:underline mt-1 inline-block"
                >
                  Connect accounts
                </a>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {validAccounts.map((acc) => {
                const required = isRequiredAccount(acc.id);
                return (
                  <label
                    key={acc.id}
                    data-testid={`account-checkbox-${acc.id}`}
                    className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${
                      required ? "cursor-default" : "cursor-pointer"
                    } ${
                      selectedAccounts.has(acc.id)
                        ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                        : "surface-secondary border-themed hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="hidden"
                      checked={selectedAccounts.has(acc.id)}
                      disabled={required}
                      onChange={() => toggleAccount(acc.id)}
                    />
                    <div className="w-7 h-7 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                      <PlatformGlyph platform={acc.platform} className="w-3.5 h-3.5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-themed truncate">
                        {formatHandle(acc.username)}
                      </p>
                      <p className="text-xs text-themed-dim capitalize">
                        {acc.platform}
                      </p>
                    </div>
                    {/* Required platforms (owner request 2026-07-22): forced
                        ON, not deselectable — a distinct badge instead of the
                        plain checkmark so it's clear WHY this one can't be
                        unchecked. */}
                    {required ? (
                      <span
                        data-testid={`account-required-badge-${acc.id}`}
                        className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-warning)]"
                      >
                        Required
                      </span>
                    ) : (
                      selectedAccounts.has(acc.id) && (
                        <CheckCircle2 className="w-4 h-4 text-[var(--link)] shrink-0" />
                      )
                    )}
                  </label>
                );
              })}
            </div>
          )}

          {validAccounts.some((a) => selectedAccounts.has(a.id) && a.platform === "SNAPCHAT") && (
            <p role="note" data-testid="planner-snapchat-warning" className="mt-2 rounded-xl border border-[var(--color-warning)] px-3 py-2 text-xs leading-relaxed text-themed">
              {SNAPCHAT_WARNING}
            </p>
          )}

          {/* YouTube Shorts hint */}
          {validAccounts.some(
            (a) => selectedAccounts.has(a.id) && a.platform.toLowerCase() === "youtube",
          ) && (
            <p className="mt-2 text-[11px] text-[color-mix(in_srgb,var(--color-danger)_90%,transparent)] flex items-center gap-1.5">
              <Youtube className="w-3 h-3" />
              YouTube Shorts only: video must be 60 seconds or less and vertical (9:16).
            </p>
          )}
        </div>

        {/* TikTok per-account settings (Content Sharing Guidelines compliance).
            Renders one section per selected TikTok account. Placed AFTER the
            Accounts checkboxes so the natural top-to-bottom read is: pick
            video → pick accounts → configure each TikTok account → preview. */}
        {Array.from(selectedAccounts)
          .map((id) => validAccounts.find((a) => a.id === id))
          .filter(
            (a): a is NonNullable<typeof a> => !!a && a.platform === "TIKTOK",
          )
          .map((acc) => (
            usesSwelloDefaults(acc) ? <SwelloTikTokSettings key={acc.id} accountId={acc.id} username={acc.username} checked={swelloDefaultsByAccount[acc.id] === true} onChange={checked => setSwelloDefaultsByAccount(prev => ({ ...prev, [acc.id]: checked }))} soundUrl={swelloSoundByAccount[acc.id] ?? ""} onSoundUrlChange={value => setSwelloSoundByAccount(prev => ({ ...prev, [acc.id]: value }))} disabled={isSubmitting} /> : <TikTokPostSettings
              key={acc.id}
              accountId={acc.id}
              username={acc.username}
              settings={
                tiktokSettingsByAccount[acc.id] ?? DEFAULT_TIKTOK_SETTINGS
              }
              onChange={(next) =>
                setTiktokSettingsByAccount((prev) => ({
                  ...prev,
                  [acc.id]: next,
                }))
              }
              videoDurationSec={videoDurationSec}
              onValidityChange={({ tooLong, capabilityUnavailable }) => {
                setTiktokTooLongByAccount((prev) =>
                  prev[acc.id] === tooLong ? prev : { ...prev, [acc.id]: tooLong },
                );
                setTiktokCapabilityUnavailable((prev) =>
                  prev[acc.id] === capabilityUnavailable
                    ? prev
                    : { ...prev, [acc.id]: capabilityUnavailable },
                );
              }}
            />
          ))}

        {/* YouTube per-account settings (title + visibility + made-for-kids).
            COPPA requires explicit madeForKids per video, no app defaults.
            Renders one section per selected YouTube account, same pattern as
            TikTok above. */}
        {Array.from(selectedAccounts)
          .map((id) => validAccounts.find((a) => a.id === id))
          .filter(
            (a): a is NonNullable<typeof a> => !!a && a.platform === "YOUTUBE",
          )
          .map((acc) => (
            youtubeSwelloAvailable(acc) || swelloYouTubeByAccount[acc.id] === true ? <div key={acc.id}><SwelloYouTubeSettings accountId={acc.id} username={acc.username} title={swelloYouTubeTitle(acc.id)} checked={swelloYouTubeByAccount[acc.id] === true} onTitleChange={title => setYoutubeSettingsByAccount(prev => ({ ...prev, [acc.id]: { ...(prev[acc.id] ?? DEFAULT_YOUTUBE_SETTINGS), title } }))} onChange={checked => setSwelloYouTubeByAccount(prev => ({ ...prev, [acc.id]: checked }))} disabled={isSubmitting || !youtubeSwelloAvailable(acc)} />{!youtubeSwelloAvailable(acc) && <p role="alert" className="mt-2 text-xs text-themed-muted">Boosted YouTube settings are unavailable for this account. Refresh or choose an eligible account.</p>}</div> :
            <YouTubePostSettings
              key={acc.id}
              accountId={acc.id}
              username={acc.username}
              // categoryId is only used by the direct YouTube Data API path
              // (reviewers). PFM ignores it, so hide the selector for them.
              showCategory={acc.provider === "YOUTUBE_DIRECT"}
              settings={
                youtubeSettingsByAccount[acc.id] ?? {
                  ...DEFAULT_YOUTUBE_SETTINGS,
                  title: description.slice(0, 95),
                }
              }
              onChange={(next) =>
                setYoutubeSettingsByAccount((prev) => ({
                  ...prev,
                  [acc.id]: next,
                }))
              }
            />
          ))}

        {/* Instagram per-account settings (Trial Reel toggle). Renders one
            card per selected Instagram account, same pattern as TikTok/
            YouTube above. INSTAGRAM-only (shouldShowInstagramSettings) and
            always valid — the off-state is a normal reel, so this section
            never blocks the schedule button. */}
        {Array.from(selectedAccounts)
          .map((id) => validAccounts.find((a) => a.id === id))
          .filter(
            (a): a is NonNullable<typeof a> =>
              !!a && (shouldShowInstagramSettings(a.platform, { boosted: premiumRail }) ||
                (a.platform === "INSTAGRAM" && (instagramSwelloAvailable(a) ||
                  typeof swelloInstagramByAccount[a.id] === "boolean"))),
          )
          .map((acc) => (
            <div key={acc.id} className="space-y-3">
            {(instagramSwelloAvailable(acc) || typeof swelloInstagramByAccount[acc.id] === "boolean") && <SwelloInstagramSettings accountId={acc.id} username={acc.username} value={swelloInstagramByAccount[acc.id] ?? null} available={instagramSwelloAvailable(acc)} facebookAvailable={acc.swelloFacebookCrosspostAvailable === true} defaultFacebook={acc.boostedFacebookCrosspost === true} disabled={isSubmitting} onChange={value => setSwelloInstagramByAccount(prev => ({ ...prev, [acc.id]: value }))} trialReelAvailable={instagramSwelloAvailable(acc) && acc.swelloTrialReelAvailable === true} trialReel={swelloTrialReelByAccount[acc.id] === true} onTrialReelChange={value => setSwelloTrialReelByAccount(prev => ({ ...prev, [acc.id]: value }))} />}
            {typeof swelloInstagramByAccount[acc.id] !== "boolean" && !premiumRail && <InstagramPostSettings
              accountId={acc.id}
              username={acc.username}
              settings={
                instagramSettingsByAccount[acc.id] ?? {
                  ...DEFAULT_INSTAGRAM_SETTINGS,
                }
              }
              onChange={(next) =>
                setInstagramSettingsByAccount((prev) => ({
                  ...prev,
                  [acc.id]: next,
                }))
              }
            />}
            </div>
          ))}

        {/* (hidden: auto-warmup feature disabled in UI — "Record Warmup"
            toggle + confirm modal removed. Original JSX preserved below for
            recovery; `recordWarmup` is now a const false.)

            ⚠️ IF YOU REVIVE THIS, IT MUST NOT READ `softwareFeatures`. The
            identifier was renamed with the rest of the file on 2026-08-15, but
            warmup is the PARTNER'S PHONE FARM — credit-metered, PRO+, the one
            thing LITE genuinely cannot have. Fetch `proFeaturesAvailable` for
            it, or restoring this block hands the premium rail to LITE.)

        <div className={`flex items-center justify-between ${!softwareFeatures ? "opacity-50" : ""}`}>
          <div>
            <p className="text-sm font-medium text-themed">Record Warmup {!softwareFeatures && <span className="text-[10px] text-themed-dim ml-1">(Pro)</span>}</p>
            <p className="text-[10px] text-themed-dim mt-0.5">
              Only recommended for testing. Do not use regularly.
            </p>
          </div>
          <Toggle
            checked={recordWarmup && softwareFeatures}
            onChange={(next) => {
              if (!softwareFeatures) return;
              if (next) {
                setShowRecordConfirm(true);
              } else {
                setRecordWarmup(false);
              }
            }}
            ariaLabel="Record warmup session"
            tone="emerald"
            disabled={!softwareFeatures}
          />
        </div>

        {showRecordConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
            <div className="surface-card rounded-xl p-5 max-w-sm mx-4 overlay-shadow">
              <h3 className="text-[15px] font-medium text-themed mb-2">Enable Warmup Recording?</h3>
              <p className="text-sm text-themed-muted mb-4">
                This will record the warmup bot scrolling for this post. Recording is intended for testing purposes only and is not recommended for regular use as it increases server load and storage usage.
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setShowRecordConfirm(false)}
                  className="px-4 py-2 text-sm text-themed-muted hover:text-themed transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    setRecordWarmup(true);
                    setShowRecordConfirm(false);
                  }}
                  className="px-4 py-2 text-sm bg-[var(--color-primary)] text-[var(--color-primary-foreground)] rounded-lg hover:bg-[var(--color-primary-hover)] transition-colors"
                >
                  Enable Recording
                </button>
              </div>
            </div>
          </div>
        )}
        */}

        {/* TikTok preview + legal disclaimer (CSG Points 4 & 5).
            Renders only when at least one TikTok account is selected so other
            platforms don't see a TikTok-specific preview. The disclaimer sits
            visually adjacent to Submit so the reviewer can see the consent
            text and the publish action in the same frame. */}
        {(() => {
          const selectedTikTok = Array.from(selectedAccounts)
            .map((id) => validAccounts.find((a) => a.id === id))
            .filter(a => !a || !usesSwelloDefaults(a))
            .filter(
              (a): a is NonNullable<typeof a> => !!a && a.platform === "TIKTOK",
            )
            .map((acc) => ({
              accountId: acc.id,
              username: acc.username,
              settings:
                tiktokSettingsByAccount[acc.id] ?? DEFAULT_TIKTOK_SETTINGS,
            }));
          if (selectedTikTok.length === 0) return null;
          const previewCaption =
            description.trim() +
            (hashtags.trim() ? `\n\n${hashtags.trim()}` : "");
          const anyBranded = selectedTikTok.some(
            (a) => a.settings.isBrandedContent,
          );
          return (
            <>
              <TikTokPreviewCard
                accounts={selectedTikTok}
                caption={previewCaption}
                videoThumbnailUrl={videoPreviewUrl}
              />
              <TikTokDisclaimer isBrandedContent={anyBranded} />
            </>
          );
        })()}

        {/* Submit — ALWAYS live. The old `!postingEnabled` fork rendered a
            disabled "Schedule Post (Coming Soon)" button; its condition was
            `!canPostForUser(...)`, and that shim's whole body was
            `return true;`, so the disabled arm was unreachable dead code.
            Deleted with the shim, 2026-08-08 (see the session block above and
            lib/feature-flags.ts's HISTORY note). POSTING_PAUSED maintenance
            mode is a different thing and still greys it — `requiresPosting`. */}
        {/* ⛳ WHAT PRESSING THIS COSTS. Owner, 2026-08-27, verbatim: *"for
            boosted campaigns on the post planner slideout button for
            shceudlign post make sure the cost is there for if theyre
            posting"*.

            ⚠️ TWO PREDICATES, AND COLLAPSING THEM MISPRICES THE BUTTON.
            `campaignBoosted` here is `isPartnerRailCampaign(activeCampaign)` —
            the DISPLAY predicate, true from the moment a boost is requested —
            so the note is rendered for a PENDING deal too. Whether a CHARGE
            happens is a different test: `POST /api/posts` stamps the rail from
            `postCampaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED`
            (app/api/posts/route.ts:453-456), so a pending deal posts on the
            free API rail and is charged NOTHING. `boostLive` carries that
            distinction into the copy rather than letting the note quote a
            price the server will not take.

            A normal deal renders nothing at all: API posting is free on every
            plan, and a price on that button would be both wrong and alarming.

            `selectedAccounts.size` is exactly the `PostTarget` count this
            submit sends (`postToAccountIds: Array.from(selectedAccounts)`),
            which is what `PREMIUM_POST` multiplies by since rate table v3. A
            flat per-post figure would be wrong for anyone posting to two or
            three, which is most of them. */}
        <PremiumPostCostNote
          /* FOLLOWS THE TOGGLE, not the campaign: `premiumRail` is
             `campaignBoosted && the chosen rail`, so switching to normal
             removes the price rather than quoting a charge the server will
             not take. */
          partnerRail={premiumRail}
          boostLive={
            activeCampaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED
          }
          platformCount={scheduleBillablePlatforms}
          selectedCount={selectedAccounts.size}
          // A HELD post is not debited on create — `POST /api/posts` passes
          // `willPublish: !needsApproval` — so the sentence must say WHEN, or
          // it promises a charge that does not land until Approve is pressed.
          chargedOnApproval={creatorHoldActive}
          className="text-center"
          testId="schedule-post-cost"
        />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          isLoading={isUploading || isSubmitting}
          // Keep the button CLICKABLE — only block while a submit is already
          // in flight. handleSubmit() is the single source of truth for
          // validation and surfaces a specific toast for whatever's missing
          // (video, accounts, schedule time, TikTok/YouTube settings, etc.).
          // A silently-disabled button with no explanation was leaving users
          // stuck "after entering all their info" — especially because it
          // required a campaign, which the API treats as OPTIONAL.
          disabled={isUploading || isSubmitting}
          // POSTING_PAUSED: scheduling is the one thing maintenance mode
          // closes. The server already 503s this, so leaving the control live
          // meant a creator filled the whole form and got an error at the very
          // end. `requiresPosting` greys it with the reason beside it.
          requiresPosting
        >
          Schedule Post
          {/* ⛳ THE PRICE, ON THE CONTROL THAT SPENDS IT. Owner, a second time:
              *"On boosted campaigns the schedule button on the planner slide
              out should mention the credits. I don't understand why this is
              not fixed yet. I already told you about this"* — the first fix
              landed only as the sentence above, which is not the button.
              Same component, same `selectedAccounts.size`, so the label and
              the sentence cannot disagree. Renders nothing on a pending or
              unboosted deal, which the server posts free. */}
          <PremiumPostCostSuffix
            /* Same `premiumRail` the submit body sends, so the figure on the
               button is the figure the server will charge — zero, and no
               suffix at all, on the normal rail. */
            partnerRail={premiumRail}
            boostLive={
              activeCampaign?.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED
            }
            platformCount={scheduleBillablePlatforms}
            selectedCount={selectedAccounts.size}
            testId="schedule-post-cost-label"
          />
        </Button>
        <PostingPausedNote />
      </form>
    );
  }

  // ─── Close handler (flush any pending debounced write) ─────────────────────

  const handleClose = () => {
    if (isBlankDraftMode) {
      // Flush the pending server autosave so the very last keystroke (caption /
      // script / hashtags / campaign) lands on the draft row before teardown —
      // otherwise the planner refetches the row and shows stale (empty) fields.
      flushServerDraft();
    } else if (!existingPostId) {
      // Pure-new (no row yet): flush the localStorage debounce.
      flushDraft();
    }
    onClose();
  };

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <SlideoutPanel
      open={open}
      onClose={handleClose}
      title={existingPostId ? "Post Details" : "New Post"}
      // Wide slideout — covers ~80% of a 1440px screen so the post-
      // detail/creation form has room to breathe (video preview,
      // per-platform settings, calendar, etc.) without horizontal
      // cramming. max-w-6xl = 72rem = 1152px.
      width="max-w-6xl"
    >
      {/* Blank-draft detour: when the existing post is an empty draft
          (no video, no targets, no description), render the full create
          form so the user has all the options instead of the sparse
          existing-post view that's designed for filled posts. Save
          PATCHes /api/posts/[id] in this mode (see handleSubmit). */}
      {(() => {
        if (!existingPostId) return renderCreateForm();
        if (loadingPost) return renderExistingPost();
        return isBlankDraftMode ? renderCreateForm() : renderExistingPost();
      })()}
    </SlideoutPanel>
  );
}

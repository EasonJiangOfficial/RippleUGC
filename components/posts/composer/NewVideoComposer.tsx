"use client";
import { accountIsStale } from "@/lib/accounts/client-health";

/**
 * NewVideoComposer — the Auto Poster's front door.
 *
 * §4 makes creating the FIRST tab and the list the second, and puts the
 * Post/Plan choice INLINE on it — "not behind a button, not a modal". Then one
 * decision per screen, never one long form.
 *
 * ── Why this is a new component rather than a moved one ────────────────────
 * The redesign's standing rule is "move components, never rewrite them". The
 * exception is deliberate here: the existing composer (`PlannerSlideout`) is
 * ~4,600 lines and is, structurally, the single long form the owner asked us
 * to stop showing. It stays exactly where it is and keeps its job — it is the
 * ROW SLIDE-OUT, the place you edit an existing post and where every advanced
 * control lives. What is new is only the guided first pass.
 *
 * Everything underneath is reused, not reinvented:
 *   - `uploadVideoFile`          — the single client-side uploader (mints the
 *                                  Video row + its public URL).
 *   - `InspirationPickerPanel`   — the reference picker, which ALSO returns the
 *                                  reference's script and hashtag-stripped
 *                                  caption so the Plan path pre-fills itself.
 *   - `TikTok/YouTube/Instagram PostSettings` — behind "Advanced settings"
 *                                  (§9 Q32), not cut.
 *   - `DateTimePicker`           — the same scheduling control as the slide-out.
 *
 * ── Step order (owner, 2026-08-02) ─────────────────────────────────────────
 * The CAMPAIGN is picked first, on both paths, because everything after it is
 * scoped by it — the selectable accounts, the seeded hashtags, and the
 * campaign stamped on the draft row below. It is skipped entirely when there
 * is nothing to decide (0 or 1 campaign); see `lib/planner/composer-steps.ts`.
 * Caption and hashtags share ONE step for the same reason they sit together in
 * the row slide-out: they are one thought, and they publish as one blob.
 *
 * ── The server sequence ────────────────────────────────────────────────────
 * Identical to the one `AddToPlannerSlideout` already proved:
 *
 *   1. `POST  /api/posts/draft { campaignId? }`         → a real row, id in hand
 *   2. `PATCH /api/posts/[id]/reference-video`          → done BY the picker
 *   3. `PATCH /api/posts/[id]` on finish                → caption, hashtags,
 *                                                         videoId, targets,
 *                                                         scheduledAt
 *
 * The draft is created LAZILY — on the first action that genuinely needs a
 * server id (uploading, or opening the reference picker, which requires a
 * non-null `postId`). Opening the tab and looking at it creates nothing. That
 * matters: pre-creating on click is exactly what built the 21-row `(untitled)`
 * wall this redesign exists to remove.
 *
 * ── The Plan path's editor handoff (owner, 2026-08-03, inverted 2026-08-08) ─
 * *"if someone clicks the plan mode they should be able to upload assets,
 * images, videos, sound effects, etc, and that should be sent to the editor for
 * an optional auto editing stage, have a toggle for people to enable it."*
 *
 * ⚠️ AND THEN, 2026-08-08: *"there should be a toggle for auto editing on then
 * it allows importing material which is required, for autoediting material is
 * required not optional, if the toggle is off then dont allow user to upload
 * material"* — plus the vocabulary correction that makes it make sense: *"auto
 * editing is human editing… the creator is not editing, but the editor is doing
 * it for them"*. The toggle is the PRECONDITION for the upload, not a modifier
 * of it. Read `ComposerAssetsStep`'s docblock for the full inversion.
 *
 * That is the `assets` step (`ComposerAssetsStep`), Plan-only. It blocks ONLY
 * when the toggle and the tray disagree.
 * NOTHING about it is new plumbing:
 *
 *   - the presign → PUT → server-minted-key upload is the SAME
 *     `POST /api/editing/requests/upload-url` the /editing board uses, so the
 *     browser still never names a storage key and still cannot influence the
 *     `kind`/`contentType`/`sizeBytes`/`filename` that reach the database;
 *   - the request itself is the SAME `POST /api/editing/requests`, so the plan
 *     gate, the shared readiness predicate, the `HeadObject` re-verification,
 *     the atomic 4-credit charge and the refuse-and-discard cleanup are all the
 *     existing ones. Sound effects needed no new MIME work: `AUDIO` was already
 *     in the allowlist and already a legal `EditRequestAsset.kind`.
 *
 * The genuinely new parts are two columns: `EditRequest.scheduledPostId` (this
 * composer already HAS a planner row, so the request points at it — the reverse
 * of Q12.6's link, and what stops the delivered edit minting a second row) and
 * the `autoEdit` pair (see lib/editor/auto-edit.ts).
 *
 * ⚠️ THE HANDOFF RUNS AFTER THE POST IS COMMITTED, AND CANNOT FAIL IT. The
 * planner row is what the request points at, so it has to exist first; and a
 * creator who has walked six screens must not lose the post because a paid
 * add-on was refused. A refusal becomes a sentence on the success toast.
 */

import {
  PostingPausedNote,
  postingPausedControlProps,
  usePostingPaused,
} from "@/components/PostingPausedGate";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import {
  BOOSTED_MIN_LEAD_MINUTES,
  HELD_BOOSTED_MIN_LEAD_MINUTES,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import { postNeedsApproval } from "@/lib/approval/gate";
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";
import { newPostApprovalToSend, useRequireApprovalDefault } from "@/components/posts/use-require-approval-default";
import { ApprovalDefaultSettingsLink } from "@/components/posts/ApprovalDefaultSettingsLink";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clapperboard,
  Film,
  Hash,
  Layers,
  Loader2,
  Sparkles,
  Type as TypeIcon,
  UploadCloud,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import {
  InspirationPickerPanel,
  type PendingReference,
} from "@/components/posts/InspirationPickerPanel";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
  TikTokDisclaimer,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import {
  YouTubePostSettings,
  DEFAULT_YOUTUBE_SETTINGS,
  isYouTubeSettingsValid,
  type YouTubeSettings,
} from "@/components/posts/YouTubePostSettings";
import {
  InstagramPostSettings,
  DEFAULT_INSTAGRAM_SETTINGS,
  type InstagramSettings,
} from "@/components/posts/InstagramPostSettings";
import {
  FacebookIcon,
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { Toggle } from "@/components/ui/Toggle";
import { SelectField } from "@/components/ui/SelectField";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { AwaitingFinalVideoCard } from "@/components/posts/AwaitingFinalVideoCard";
import {
  AwaitingEditorRefreshProvider,
  useAwaitingEditor,
} from "@/components/posts/use-awaiting-editor";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  canSeeAutoEditingUi,
  FINAL_VIDEO_AREA_TITLE,
  RAW_CLIPS_AREA_TITLE,
} from "@/lib/editor/send-clips-copy";
import {
  BatchOrganiseScreen,
  stageBatchFiles,
  type StagedBatchFile,
} from "@/components/posts/composer/BatchOrganiseScreen";
import {
  BatchVideoQueue,
  type BatchQueueItem,
} from "@/components/posts/composer/BatchVideoQueue";
import { BatchResults } from "@/components/posts/composer/BatchResults";
import { VideosStep } from "@/components/posts/composer/VideosStep";
import { newBatchRunId } from "@/lib/planner/batch-plan";
import {
  assignMaterial,
  dropMaterial,
  MAX_BATCH_HANDOFF_ITEMS,
  MAX_MATERIAL_VIDEOS,
  videoLabel,
  newMaterialVideo,
  removeMaterialVideo,
  type MaterialVideo,
  type StagedMaterial,
} from "@/lib/planner/material-groups";
import {
  batchHandoffLabel,
  evaluateBatchHandoff,
  retryableHandoffRefs,
  type BatchHandoffFailureCode,
  type BatchHandoffGate,
  type BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";
import { uploadEditAssetFile } from "@/lib/upload/edit-asset-upload";
import { safeJson } from "@/lib/safe-json";
import { boostedBatchSummaryLine, boostedSaveNotice, type BoostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import { startCreditTopup } from "@/components/credits/start-topup";
import { campaignEdgeColors } from "@/lib/campaign-edge-color";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { TikTokPreviewCard } from "@/components/posts/TikTokPreviewCard";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import type { McpPostReview } from "@/lib/mcp/review-types";
import { VideoCoverPicker } from "@/components/posts/VideoCoverPicker";
import { formatHandle } from "@/lib/platform-display";
import {
  COMPOSER_STEP_HINTS,
  COMPOSER_STEP_TITLES,
  blockedReason,
  canAdvance,
  nextStep,
  platformGapMessage,
  previousStep,
  showsAutoEditScheduleNotice,
  stepIndex,
  stepsForPath,
  type ComposerPath,
  type ComposerStepId,
  type PlatformSettingsGap,
  batchRelaxesPlatforms,
} from "@/lib/planner/composer-steps";
// The 24-hour auto-editing notice. Declared next to the publish gates it warns
// about (lib/posts/edit-gates.ts) so the promise and the enforcement are one
// unit — that module is pure, with a type-only Prisma import, so it is safe in
// a client bundle.
import { AUTO_EDIT_SCHEDULE_NOTICE } from "@/lib/posts/edit-gates";
import { usePlannerServerDraft } from "@/lib/hooks/usePlannerServerDraft";
import type {
  ReferenceVideoSnapshot,
  ReferenceVideoType,
} from "@/lib/planner/reference-video";
import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import {
  PlatformGlyph,
  PlatformsStep,
} from "@/components/posts/composer/ComposerPlatformsStep";
import {
  batchPostLeadTime,
  batchPlatformGaps,
  seedBatchPostSettings,
  resolveBatchPostSettings,
  serializeBatchPostSettings,
  type BatchPostSettings,
  type BatchPostSettingsByRef,
} from "@/components/posts/composer/batch-post-settings";
import { boostedDealUncoveredMessage, type BoostedUncoveredReason } from "@/lib/plan/boosted-campaigns";
import {
  emptyRailNotice,
  noAccountsSelectedNotice,
  railSwitchNotice,
} from "@/components/posts/PostRailChoice";
import {
  accountMatchesRail,
  isTrackingOnlyAccount,
  type DisplayRail,
} from "@/lib/connected-account/rails";
import type { PostRail } from "@/lib/credits/premium-post-cost";
import { selectablePlatform } from "@/lib/connected-account/selectable-platform";
import {
  DealEdge,
  DealOptionRow,
  dealEdgeStyle,
} from "@/components/posts/composer/DealOptionRow";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { editorSubmitRefusal, type EditorSubmitRefusal } from "@/lib/editor/submit-refusal";
import { EditorSubmitRefusalNotice } from "@/components/posts/EditorSubmitRefusalNotice";
import { planRefusalAction, type PlanRefusalAction } from "@/lib/plan/refusal-action";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import type { SwelloLinkState } from "@/lib/swello/unavailable-copy";
import type {
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

// ─── Wire shapes ────────────────────────────────────────────────────────────

export interface ComposerAccount {
  readonly swelloTikTokDefaultsAvailable?: boolean;
  readonly swelloYouTubeDefaultsAvailable?: boolean;
  readonly swelloInstagramAvailable?: boolean;
  readonly swelloFacebookCrosspostAvailable?: boolean;
  /** Swello may post a trial reel for this Instagram account (GET /api/campaigns). */
  readonly swelloTrialReelAvailable?: boolean;
  /** Why a partner account is unavailable for Boosted posting (GET /api/campaigns). */
  readonly swelloLinkState?: SwelloLinkState | null;
  readonly boostedFacebookCrosspost?: boolean | null;
  readonly id: string;
  readonly platform: string;
  readonly username: string;
  readonly tokenExpiresAt: string | null;
  /**
   * Credential is dead (GET /api/campaigns computes it via
   * lib/accounts/token-expired.ts). Optional so an older cached payload or a
   * test fixture without it simply reads as healthy.
   */
  readonly tokenExpired?: boolean;
  /**
   * ⛳ WHICH RAIL THIS ACCOUNT IS ON, as the browser can see it.
   *
   * `"PARTNER"` marks an admin-set partner handle (`PARTNER_PROVIDER`), which
   * is the boosted rail; anything else is the creator's own OAuth account, the
   * normal rail. Read ONLY through `accountMatchesRail` — the safety predicate
   * is the token, at the publish edge, and the browser never holds it.
   *
   * Optional so a cached payload or a fixture without it reads as "not a
   * partner handle", the pre-2026-08-31 behaviour.
   */
  readonly provider?: string | null;
}

/**
 * "This account cannot publish, so do not offer it as a target."
 *
 * Server-computed health includes direct-provider refresh grace. Raw access
 * expiry is only a fallback when an older payload omits the health flag.
 *
 * The bug this replaces: filtering on `tokenExpiresAt` alone excluded nothing
 * — every stored account has a NULL expiry — so the composer listed 503 dead
 * accounts as live publishing targets while the accounts modal, two clicks
 * away, flagged the very same rows red.
 *
 * ⚠️ There was a third clause, `needsProviderReconnect` ("stored against an
 * aggregator other than the default"). It made HEALTHY accounts unselectable
 * purely because of an env var, even though publishing routes per-row on
 * ConnectedAccount.provider. Removed 2026-08-20; do not reintroduce it.
 */
export function composerAccountIsStale(account: ComposerAccount): boolean {
  return accountIsStale(account);
}

/**
 * What a deal's account COUNT may promise: live, and not tracking-only (an
 * account added by username is never offered as a target, so counting it
 * would promise an account the platforms step refuses to show).
 */
export function composerAccountCanPost(account: ComposerAccount): boolean {
  return !accountIsStale(account) && !isTrackingOnlyAccount(account);
}

/** The tracking-only accounts in `accounts`, once each — what the picker hides. */
export function trackingOnlyAccounts(
  accounts: ReadonlyArray<ComposerAccount>,
): ComposerAccount[] {
  return [...new Map(accounts.filter(isTrackingOnlyAccount).map((a) => [a.id, a])).values()];
}

export interface ComposerCampaign {
  readonly id: string;
  readonly name: string;
  readonly defaultHashtags?: string | null;
  /**
   * The campaign's stored colour. ⚠️ NEVER RENDERED RAW — always through
   * `campaignEdgeColors`, which clamps it to a 3:1 contrast floor per theme so
   * a near-white or near-black campaign colour is still visible. There is a
   * guard test on that helper; reading this field directly reintroduces the
   * exact defect it was written to fix.
   */
  readonly color?: string | null;
  /** Signed display URL for `Campaign.logo`, or null. */
  readonly logoUrl?: string | null;
  readonly connectedAccounts: ReadonlyArray<ComposerAccount>;
  /**
   * The owning brand, when a brand owns this deal.
   *
   * Read for ONE thing: does a brand own the approval decision on posts into
   * it? When it does, the creator's per-post hold is inert server-side (the
   * brand branch of `postNeedsApproval` wins and never reads the flag), so the
   * batch panel says so instead of offering a control the server overrides.
   * Absent on a stale payload → treated as the creator's own deal, which is
   * the same direction `PlannerSlideout` fails.
   */
  readonly brandId?: string | null;
  readonly requireApproval?: boolean | null;
  readonly approvalMode?: string | null;
  readonly brand?: { readonly orgType?: string | null } | null;
  /**
   * ⛳ IS THIS A BOOSTED CAMPAIGN? The rail belongs to the campaign, not the
   * post. Absent/stale payload ⇒ treated as NOT boosted, the fail-safe
   * direction (never stamp a partner rail the server would refuse).
   */
  readonly fulfilment?: "NORMAL" | "BOOSTED" | null;
  /**
   * ⛳ OWNER 2026-10-19. `false` on a boosted deal whose Boosted posting the
   * plan no longer covers (from /api/campaigns). Absent/null = covered or N/A.
   */
  readonly boostedPostingCovered?: boolean | null;
  /** Why it is uncovered: the plan, or an unpaid monthly charge. */
  readonly boostedPostingUncoveredReason?: BoostedUncoveredReason | null;
  // ⛔ `boostRequestedAt` WAS DECLARED HERE AND WAS REMOVED 2026-08-31.
  // Nothing displays a pending boost any more (owner: *"what is pending
  // boost ... that shoudlnt be a thing"*); `isPartnerRailCampaign` reads
  // `fulfilment` alone. Re-declaring it here is how the false "Boosted"
  // badge comes back. Guarded by __tests__/boosted-label-reads-fulfilment.test.ts.
}

export interface NewVideoComposerProps {
  readonly reviewId?: string | null;
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  /** Called after a post is scheduled, so the Planner refetches. */
  readonly onCreated: () => void;
  /** Opens the accounts modal — the only fix for "no accounts connected". */
  readonly onConnectAccounts: () => void;
  /** Opens Accounts on the Drive watcher from the batch one-time scan tab. */
  readonly onOpenDriveAutoPost?: () => void;
  /**
   * Does this creator's TIER have editing at all? `false` OMITS the `assets`
   * step from the Plan flow entirely (owner, 2026-08-08: LITE's flow must "not
   * include the auto editing part").
   *
   * ⚠️ `undefined` MEANS "NOT KNOWN YET" AND KEEPS THE STEP. The page learns it
   * from `GET /api/user/plan`, which resolves after mount; defaulting to present
   * is the fail-safe direction (see `ComposerFlowOptions.editingAvailable`).
   * Read from `getPlanStatus().editingAvailable` — the SAME
   * `isEditRequestEligiblePlan` predicate the server enforces with — so the flow
   * a creator walks and the request the server would accept cannot disagree.
   */
  readonly editingAvailable?: boolean;
}

// ─── Helpers ────────────────────────────────────────────────────────────────


/** Same danger tokens `DateTimePicker` uses for its own lead-time refusal, so
 *  the picker and the notice under it read as one control. */
const LEAD_WARNING_CLASS =
  "mt-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-2 text-xs text-[var(--color-danger)]";

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  return localDatetimeAt(Date.now() + minutes * 60_000);
}

/**
 * An epoch millisecond as the local `YYYY-MM-DDTHH:mm` an `<input
 * type="datetime-local">` reads and writes. LOCAL, never `toISOString` — that
 * would shift every filled time by the creator's offset.
 */
function localDatetimeAt(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/**
 * Accounts eligible to be pre-selected: a live (non-expired) token. This is
 * the ONE predicate `availableAccounts` already enforced for what the
 * platforms step could show at all — reused here, not re-derived, so
 * "selectable" and "selected by default" can never disagree.
 */
function eligibleAccounts(
  accounts: ReadonlyArray<ComposerAccount>,
  /**
   * ⛳ THE RAIL BEING SHOWN, or null where there is no rail switch to obey.
   *
   * ⚠️ EVERY SEEDING SITE MUST PASS THE RAIL OF THE CAMPAIGN IT IS SEEDING,
   * not the rail of the campaign currently on screen. A seed that ticks the
   * other rail's accounts leaves them SELECTED AND INVISIBLE — chosen targets
   * the creator cannot see, which is the whole defect this filtering prevents.
   */
  rail?: DisplayRail | null,
): ComposerAccount[] {
  return accounts.filter(
    (a) =>
      // Seeds only: Snapchat is offered on Boosted but never preselected.
      a.platform.toUpperCase() !== "SNAPCHAT" &&
      selectablePlatform(a.platform, rail) && accountMatchesRail(a, rail ?? "NORMAL") &&
      (!a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()),
  );
}

// ─── Component ──────────────────────────────────────────────────────────────

export function NewVideoComposer(props: NewVideoComposerProps) {
  if (!props.reviewId) return <VideoComposer {...props} />;
  return <McpReviewComposer key={props.reviewId} {...props} reviewId={props.reviewId} />;
}

function McpReviewComposer(props: NewVideoComposerProps & { reviewId: string }) {
  const [review, setReview] = useState<McpPostReview | null>(null);
  const [failed, setFailed] = useState(false);
  const { reviewId } = props;

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/posts/mcp-review?review=${encodeURIComponent(reviewId)}`, { signal: controller.signal })
      .then(async (response) => response.ok ? safeJson<McpPostReview>(response) : null)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data) setReview(data);
        else setFailed(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [reviewId]);

  if (review) return <VideoComposer {...props} review={review} />;

  return (
    <div className="mx-auto w-full max-w-2xl py-4 sm:py-8">
      <Card className="p-4 sm:p-5">
        {failed ? (
          <p role="alert" className={LEAD_WARNING_CLASS}>Review link unavailable. Ask for a new link.</p>
        ) : (
          <RippleLoader variant="inline" label="Loading post" />
        )}
      </Card>
    </div>
  );
}

type SavedVideo = Pick<McpPostReview["video"], "id" | "filename" | "durationSec">;

function VideoComposer({
  review,
  campaigns,
  onCreated,
  onConnectAccounts,
  onOpenDriveAutoPost,
  editingAvailable,
}: NewVideoComposerProps & { review?: McpPostReview }) {
  const toast = useToast();

  /** Shared by the clips step, the clips area on the video step, and the
   *  Plan-path fallback note. One fetch (a provider is mounted above on
   *  /posts/create; the hook fetches for itself anywhere else). */
  const clipsAccess = useSendClipsAccess();

  /** POSTING_PAUSED, from the shell provider. Closes the Post path and the
   * final "Schedule it" submit; the Plan path stays open. */
  const postingPausedNow = usePostingPaused();

  const [path, setPath] = useState<ComposerPath | null>(review ? "post" : null);
  /**
   * "Require approval before publishing", OFF by default (owner, 2026-10-22:
   * *"make require approval off by defualt instead of on"*, superseding the
   * 2026-08-19 opt-out ruling). The default is `NEW_POST_REQUIRE_APPROVAL`.
   *
   * Where it renders (owner, 2026-08-19): *"It should only appear in the post
   * flow not the planning flow because the post flow requires you to upload
   * the final video. Just put it in the step that requires you to upload the
   * final video"*. So it renders on the `video` step, which only the POST path
   * has, and it is only SENT on that path — the Plan flow never shows it, so
   * it must not silently arm it either.
   *
   * ⚠️ This is a NEW-POST default in the CLIENT, and it must stay one.
   * `ScheduledPost.creatorRequireApproval` is deliberately nullable with NO
   * schema default (prisma/schema.prisma, "the `creatorRequireApproval` trap"):
   * a column default would backfill every existing row and retro-arm approval
   * on posts nobody ever made that decision for, silently stopping them from
   * publishing. Nothing here touches an existing row.
   */
  const [requireApproval, setRequireApproval] = useState(NEW_POST_REQUIRE_APPROVAL);
  /**
   * The creator's Settings default ("Require approval by default", owner
   * 2026-10-23). It seeds the toggle once known, unless the creator already
   * flipped it this session.
   */
  const requireApprovalDefault = useRequireApprovalDefault();
  const newPostApproval = requireApprovalDefault ?? NEW_POST_REQUIRE_APPROVAL;
  const approvalTouchedRef = useRef(review?.requireMyApproval === true);
  useEffect(() => {
    if (review?.requireMyApproval) {
      setRequireApproval(review.requireMyApproval);
    } else if (requireApprovalDefault != null && !approvalTouchedRef.current) {
      setRequireApproval(requireApprovalDefault);
    }
  }, [requireApprovalDefault, review]);
  const [step, setStep] = useState<ComposerStepId>(review ? "platforms" : "campaign");
  /**
   * Ties the visually-hidden Continue refusal to the button it refuses. Up
   * here with the other hooks on purpose: the render below has several early
   * `return`s before the footer, so a `useId` next to its use would be
   * conditional.
   */
  const blockedReasonId = useId();
  /** The "Batch plan vids" door. A sibling of `path` — see the fork below. */
  const [batchOpen, setBatchOpen] = useState(false);
  /**
   * The batch POST door — many FINISHED videos, scheduled for real (owner,
   * 2026-08: *"creators should be able to upload multiple finished videos and
   * schedule them"*). A second sibling of `path`, for the same reason
   * `batchOpen` is one.
   */
  const [batchPostOpen, setBatchPostOpen] = useState(false);
  /**
   * ⛳ WHICH SCREEN OF THE FORK IS SHOWING (owner, 2026-08: *"theres a plan
   * video flow but there should be an option to bulk or single plan videos when
   * you get onto the flow"*, then *"in the posting flow it should also ask
   * batch or one"*).
   *
   * `"root"` is Post-or-Plan; `"plan-count"` and `"post-count"` are the
   * one-or-many question, reached ONLY by picking Plan or Post respectively.
   * They are screens of the fork, NOT `ComposerStepId`s: the step machine
   * (`stepsForPath`/`nextStep`/`canAdvance`) is built around one decision per
   * screen for ONE post, and "how many posts" is the question that decides
   * whether that machine runs at all.
   *
   * ⚠️ TWO SCREENS, NOT ONE PARAMETERISED SCREEN. They look alike and they are
   * not the same question: Plan's "many" plans targetless rows for FREE, Post's
   * "many" schedules real posts that WILL publish and WILL charge. Copy, the
   * panel behind it and the consequences all differ, and folding them into one
   * component keyed by `path` would put that distinction behind a ternary.
   */
  const [fork, setFork] = useState<"root" | "plan-count" | "post-count">(
    "root",
  );

  // ─── ONE OR MANY (owner, 2026-08-20) ──────────────────────────────────────
  /**
   * *"when I hit post or plan there should be a single video or batch video
   * option just like v2"*, with a screenshot of this screen showing only Post
   * and Plan.
   *
   * ⛳ IT IS A SECOND SCREEN, NOT A THIRD CARD. V2 asked the count AFTER the
   * Post/Plan fork for a reason its own comment records: every composer walk
   * test and visual capture selects a path by the card's accessible NAME, and a
   * third name on the root screen collides with those. Asking second also keeps
   * one decision per screen, which is this composer's whole premise.
   *
   * `countFor` is which count screen is showing; `batch` is the answer, and it
   * rides the EXISTING step machine rather than forking it. A batch changes
   * exactly two step bodies (the material step and the schedule step) and the
   * finish; campaign, caption, hashtags, platforms, advanced settings and the
   * posting-paused gate are the same code on both answers.
   */
  const [countFor, setCountFor] = useState<ComposerPath | null>(null);
  const [batch, setBatch] = useState(false);

  /**
   * ⛳ THE PLAN BATCH STARTS WITH ONE VIDEO, AND NOBODY IS ASKED HOW MANY.
   *
   * Owner, 2026-08-23: *"If it's disabled I should be able to continue"*, then
   * *"dont make me choose how many videos at this step if the user needs more
   * videos they'll just add more at this step... or this step"*.
   *
   * The first instruction was about a Continue disabled with *"Add at least one
   * video, or make a row to fill in later"*. The videos came ONLY from what
   * happened to be staged, so "continue with nothing staged" meant "create
   * zero", and enabling the button would have shipped an empty batch. A count
   * screen that asked for a number was tried and rejected: BOTH material steps
   * already carry "+ New video", so asking up front duplicated a control two
   * steps later and forced a decision before the creator knew the answer.
   *
   * Seeding the board with ONE video answers all of it. The batch can never be
   * empty, so nothing has to block on emptiness; the list IS the count; and
   * "+ New video" on either material step is the only way it grows, which is
   * enough. Skip both steps and you get the one video, waiting in your planner.
   */

  /**
   * ⛳ AUTO EDITING — ON BY DEFAULT, AND IT DECIDES ONE THING.
   *
   * Owner, 2026-08-23: *"for this step I already told you mutliple times there
   * should be a toggle for auto editing turn it on by defualt but allow the
   * user to turn it off"*, and earlier *"add auto editing step too with a
   * toggle thats on by defualt"*.
   *
   * ⚠️ IT NO LONGER PICKS WHICH BODY RENDERS. That was its old job, and it was
   * the wrong one: clips and finished cuts are two steps now, so the step you
   * stand on already says which kind of material you are adding. What is left
   * is the only question a switch can answer here, and it is a real one:
   *
   *   ON   each planned video that has clips on it is HANDED OFF. The editor
   *        gets those clips and sends the finished cut back.
   *   OFF  the clips still upload and still sit on the planned video in your
   *        planner. Nothing is handed to anyone, and you can send it later
   *        from the video itself.
   *
   * So OFF is not cosmetic and it is not a way to lose work — the difference
   * is exactly the `PATCH { footageAction: "HAND_OFF" }` at the end of
   * `runPlanItem`, and the copy on the toggle says that in those words.
   *
   * ⚠️ ONLY EVER OFFERED TO A CREATOR WHO HAS AN EDITOR. `batchHandsOff` ANDs
   * this with `canSeeAutoEditingUi`, and the clips STEP is absent for them
   * anyway, so there is no toggle, no picker and no editor language on any
   * surface. The standing rule, unchanged.
   */
  const [autoEditing, setAutoEditing] = useState(true);

  /**
   * WHICH editor these clips go to. `null` means "whatever the server
   * pre-selected", derived rather than copied into state so a late access
   * payload needs no sync effect and cannot leave a stale id selected — the
   * same shape `SendClipsToEditorButton` uses, because it is the same choice.
   */
  const [pickedEditorId, setPickedEditorId] = useState<string | null>(null);

  /**
   * ⛳ PER-VIDEO CAMPAIGN OVERRIDE. Owner, 2026-08-23: *"for vdieos I can also
   * choose different campaigns for different videos"*.
   *
   * The campaign STEP still exists and still answers once, because ten videos
   * on the same campaign is the normal case and asking ten times would be
   * worse than what it replaced. It sets the DEFAULT. This map holds only the
   * videos that disagree with it, so a video added later automatically takes
   * the default rather than arriving with nothing.
   */
  const [campaignByRef, setCampaignByRef] = useState<
    Readonly<Record<string, string>>
  >({});

  /**
   * ⚠️ THE NAME USED TO LIVE HERE, in a map beside the board — and that is
   * exactly why it did not reach the other screens. Owner: *"when I renamed
   * them why doesnt it reflect the names on the next page"*. It is a field on
   * the board row now (`MaterialVideo.name`), so every batch step, all of which
   * already receive the board, gets it with no prop to thread. See
   * `videoLabel`.
   */

  /**
   * ⛳ PER-VIDEO REFERENCE, CHOSEN BEFORE ANY ROW EXISTS.
   *
   * Owner: *"for plannign mutlipel videos each video should get a refernce
   * video"*. Held as a {@link PendingReference} rather than attached on the
   * spot: rows are minted at submit by the route that carries the idempotency
   * claim, so there is nothing to attach to yet. `runPlanItem` replays the
   * attach against the real row.
   */
  const [referenceByRef, setReferenceByRef] = useState<
    Readonly<Record<string, PendingReference>>
  >({});

  /** Which planned video's picker is open, or null. */
  const [pickerForRef, setPickerForRef] = useState<string | null>(null);
  /** One optional editor note per board video, sent on its own hand-off. */
  const [handOffNoteByRef, setHandOffNoteByRef] = useState<
    Readonly<Record<string, string>>
  >({});

  /**
   * ⛳ ONE CAPTION AND ONE SET OF HASHTAGS PER VIDEO, IN A BATCH.
   *
   * Owner, 2026-08-23: *"in batch vids in both flows, each video is a differnt
   * caption and hashtags, obviously use the attached refernce video to each
   * video for defualt caption and the hashtags are from the campaigns the vids
   * are for"*.
   *
   * The step asked ONCE and its own hint said the answer applied *"to every
   * video here"*. Four videos across three UGC deals cannot share one caption,
   * and they were never meant to share hashtags either — the deal decides those.
   *
   * ⚠️ TWO DEFAULTS FROM TWO DIFFERENT SOURCES, and neither is a lock:
   *   caption  ← this video's attached REFERENCE (what it is modelled on)
   *   hashtags ← this video's own UGC DEAL (`hashtagsForRef`, which already
   *              existed — the old shared box fell back to it)
   *
   * Sparse and filled by `seedBatchCopy` below, which only ever writes an entry
   * that is MISSING. That is the same rule the schedule step's fill uses, and
   * it is what makes a default prefilled rather than imposed: nothing the
   * creator typed is ever overwritten, including a box they deliberately
   * emptied.
   *
   * ⚠️ SINGLE FLOWS ARE UNTOUCHED. One video is one caption; `caption` and
   * `hashtags` stay exactly as they were.
   */
  const [captionByRef, setCaptionByRef] = useState<
    Readonly<Record<string, string>>
  >({});
  const [hashtagsByRef, setHashtagsByRef] = useState<
    Readonly<Record<string, string>>
  >({});

  /**
   * ⛳ ONE DATE AND TIME PER PLANNED VIDEO, keyed by its ref.
   *
   * Owner, 2026-08-23: *"for this step there should be a block for each video
   * and a time and date selector for each one"*. The schedule step used to be
   * one start time plus a gap, and every other video's time was derived and
   * invisible: a creator could see and set when the FIRST one went out, and
   * nothing else.
   *
   * No batch-wide start or gap exists: changing one entry can never rewrite
   * another video's time.
   */
  const [timesByRef, setTimesByRef] = useState<Readonly<Record<string, string>>>(
    {},
  );

  /** Publishing choices belong to the video, just like its deal and time. */
  const [batchSettingsByRef, setBatchSettingsByRef] =
    useState<BatchPostSettingsByRef>({});

  /**
   * ⛳ THE BATCH'S IDENTITY, MINTED ONCE AND NEVER CHANGED.
   *
   * With each item's `ref` it forms `(userId, flow, batchRunId, ref)` — the
   * claim `POST /api/posts/batch-plan` writes in the same transaction as the
   * row. Held in a ref rather than state because nothing renders it and a
   * re-render must not mint a new one: a second submission under a NEW id is
   * exactly the duplicate this exists to stop.
   *
   * Lazily minted at the first submit, and deliberately NOT reset by a retry.
   * `resetAll` clears it, which is correct: that is a different batch.
   */
  const batchRunIdRef = useRef<string>("");

  /**
   * THE POST BATCH — finished videos, one post each.
   *
   * They upload as they are picked: `uploadVideoFile` mints a `Video` row and
   * needs no post, so there is nothing to wait for. The Plan batch below cannot
   * do that, which is the only reason the two carry different state.
   */
  const [queue, setQueue] = useState<readonly BatchQueueItem[]>([]);

  /**
   * THE PLAN BATCH — the tray and the board.
   *
   * The tray holds the browser's own `File` objects: main's clip uploader is
   * `POST /api/posts/[id]/edit-assets` and there is no post yet. Nothing leaves
   * the browser until the whole batch has cleared its gate, which is the
   * stronger order anyway — a refused batch costs zero uploads.
   */
  const [staged, setStaged] = useState<readonly StagedBatchFile[]>([]);
  const [board, setBoard] = useState<readonly MaterialVideo[]>([]);
  /** Client keys for the tray. A counter, never `staged.length` — a delete
   *  would re-issue a key the board still points at. */
  const stagedKeyRef = useRef(0);


  /** Non-null once the run has finished: the results screen replaces the step. */
  // ref → what the posting partner did with that batch row (spec §2.7, B8).
  const [batchNotices, setBatchNotices] = useState<Readonly<Record<string, BoostedSaveNotice>>>({});
  const [outcomes, setOutcomes] = useState<readonly BatchHandoffOutcome[] | null>(
    null,
  );
  const [running, setRunning] = useState(false);

  // ─── Collected values ─────────────────────────────────────────────────────
  const [postId, setPostId] = useState<string | null>(null);
  /**
   * ⛳ HAS THIS DRAFT ALREADY GONE TO AN EDITOR? (owner, 2026-08-27: *"when I
   * say sent to editors the whole section should transform to 'awaiting final
   * video' … also make sure to change this in the plannign flow too"*.)
   *
   * The SAME hook the planner slide-out's `RawClipsArea` uses, so the two
   * flows cannot disagree about whether a job is out. It has to be here rather
   * than inside the clips step's JSX because a hook cannot live under a
   * `step === "clips"` condition; the answer is simply unused on every other
   * step. A draft with no row yet (`postId === null`) reports "not awaiting"
   * without fetching anything.
   */
  const clipsEditing = useAwaitingEditor(postId, clipsAccess.editorName ?? null);
  const [videoId, setVideoId] = useState<string | null>(review?.video.id ?? null);
  const [videoName, setVideoName] = useState(review?.video.filename ?? "");
  const [videoDurationSec, setVideoDurationSec] = useState<number | null>(review?.video.durationSec ?? null);
  const [previewError, setPreviewError] = useState(false);
  const [caption, setCaption] = useState(review?.caption ?? "");
  const [hashtags, setHashtags] = useState(review?.hashtags || review?.campaignDefaultHashtags || "");
  const [campaignId, setCampaignId] = useState(review?.campaignId ?? "");
  const campaignSeedConsumed = useRef(false);
  const [accountIds, setAccountIds] = useState<string[]>(review?.accountIds ?? []);
  // Default to tomorrow morning-ish rather than "now": a schedule time must be
  // in the future, and a pre-filled past time is a guaranteed error toast.
  const [scheduledAt, setScheduledAt] = useState(() =>
    review ? localDatetimeAt(new Date(review.scheduledAt).getTime()) : localDatetimeIn(60),
  );

  /**
   * ⛳ "CREATE ON THIS DAY" ACTUALLY LANDS ON THAT DAY.
   *
   * `PostCalendar` has always pushed `/posts/create?scheduledAt=<iso>` from its
   * eight click/double-click-to-create affordances, and NOTHING read the
   * parameter — so a creator who double-clicked the 14th got a composer
   * pre-filled with now + 60 minutes. A plausible WRONG date is worse than a
   * blank one: it reads as answered, so nobody re-checks it, and the video
   * publishes today instead of on the day they picked.
   *
   * Read from `window.location.search` in an effect rather than
   * `useSearchParams()`: this component is rendered by a page that already owns
   * the Suspense boundary, and an effect keeps the seed CLIENT-ONLY, so the
   * server's `localDatetimeIn(60)` and the first client render still agree
   * (a hydration mismatch on a `datetime-local` value is a real bug, not a
   * warning).
   *
   * ⚠️ FUTURE-ONLY, and that is the whole guard. The calendar can be scrolled
   * to any month, so "create on this day" on a PAST day would seed a time the
   * finish check rejects — the exact "guaranteed error toast" the default
   * above exists to avoid. A past day falls back to the default silently.
   */
  useEffect(() => {
    if (review) return;
    const raw = new URLSearchParams(window.location.search).get("scheduledAt");
    if (!raw) return;
    const ms = new Date(raw).getTime();
    if (!Number.isFinite(ms) || ms <= Date.now()) return;
    setScheduledAt(localDatetimeAt(ms));
    // Once, on mount. A later edit of the field is the creator's, and
    // re-applying the URL would fight them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The id and type are kept alongside the snapshot, not thrown away: the
  // editor handoff needs `referenceVideoId` (Q12.3 makes it REQUIRED, and it is
  // NOT NULL in the database) and `referenceVideoType`. The picker has always
  // returned both — this state simply stopped discarding them.
  const [reference, setReference] = useState<{
    readonly referenceVideoId: string;
    readonly type: ReferenceVideoType;
    readonly snapshot: ReferenceVideoSnapshot;
  } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  // ─── The Plan path's editor handoff (owner, 2026-08-03) ───────────────────
  // Ingredients staged for an EditRequest, plus the OPTIONAL automated pass.
  //
  // ⚠️ `autoEdit` INITIALISES FALSE AND THAT IS STILL THE PRODUCT DECISION.
  // It now means "have an editor edit this for me" (owner, 2026-08-08: "auto
  // editing is human editing… the editor is doing it for them"), and OFF is the
  // right default HERE because the creator WALKS onto the assets step — nothing
  // they did asked for a paid editor job. (The planner-row slideout starts it
  // ON, because there you got in by pressing "Send this to an editor".)
  // `resetAll` puts it back to false for the same reason, so the second post of
  // a session never inherits the first one's opt-in.
  const [assets, setAssets] = useState<StagedIngredient[]>([]);
  const [autoEdit, setAutoEdit] = useState(false);
  const [editorVideoCount, setEditorVideoCount] = useState(1);
  /**
   * The creator's directions for the editor (owner, 2026-08-08: "allow a place
   * for notes/directions along with material upload"). Lands on
   * `EditRequest.notes`, which already existed and already reaches the editor's
   * board — this is the input half that was missing.
   */
  const [editorNotes, setEditorNotes] = useState("");
  const [assetsUploading, setAssetsUploading] = useState(false);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  // The editing gate (plan + credit balance). Fetched LAZILY, the first time the
  // creator actually reaches the assets step — never on mount. Most composer
  // sessions are the Post path and never need it, and Q6's "the block must be
  // visible BEFORE the user composes" is satisfied by having it in hand when
  // that screen renders rather than by fetching it for everyone.
  const [editGate, setEditGate] = useState<EditRequestGateDto | null>(null);
  const gateFetchedRef = useRef(false);

  // Re-measure whenever the text or the step changes: the box is unmounted
  // between steps, so its height has to be set again on the way back in.
  useEffect(() => {
    const el = captionRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [caption, step]);

  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  /**
   * ⛳ THE LAST PLAN REFUSAL THE COMPOSER COULD NOT ACT ON.
   *
   * `POST /api/posts/draft` and `PATCH /api/posts/[id]` both answer a plan or
   * trial refusal with `{ error, upgradeRequired: true }`, and the accounts
   * gate answers with `{ error, code, nextHref }`. Both landed here as
   * `toast.error(body.error)` — a sentence that says "upgrade" or "set one up
   * at /campaigns", auto-dismissed after four seconds, with nothing to press
   * and no way to get it back. `upgradeRequired` had ZERO consumers outside
   * the join wizard and `nextHref` had none at all.
   *
   * Held as STATE rather than toasted because a refusal is a wall, not an
   * event: it stays on screen until the creator resolves it or changes what
   * they are doing. Cleared on the next successful attempt.
   */
  const [planRefusal, setPlanRefusal] = useState<{
    readonly message: string;
    readonly action: PlanRefusalAction | null;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** The caption box grows with its content — see the field for why. */
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  // The REF is the real lock — two fast clicks both pass a state-only guard.
  const submittingRef = useRef(false);
  const editSubmitKeyRef = useRef<string | null>(null);
  const editorAttemptBodyRef = useRef<string | null>(null);
  const editorContextRef = useRef<{ campaignId: typeof campaignId; reference: typeof reference } | null>(null);
  const composerGenerationRef = useRef(0);
  useEffect(() => () => { composerGenerationRef.current += 1; }, []);
  const [pendingEditorPostId, setPendingEditorPostId] = useState<string | null>(null);
  const [editorRefusal, setEditorRefusal] = useState<EditorSubmitRefusal | null>(null);
  const draftingRef = useRef(false);

  // Per-platform settings, keyed by accountId (same shape PlannerSlideout uses).
  const [tiktokByAccount, setTiktokByAccount] = useState<Record<string, TikTokSettings>>(() => {
    // The review creator chooses privacy and opts into each interaction.
    const defaults: TikTokSettings = {
      ...DEFAULT_TIKTOK_SETTINGS,
      privacyLevel: "",
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
    };
    return Object.fromEntries(
      (review?.accounts ?? []).filter((account) => account.platform === "TIKTOK").map((account) => [account.id, defaults]),
    );
  });
  const [youtubeByAccount, setYoutubeByAccount] = useState<
    Record<string, YouTubeSettings>
  >(review?.youtubeSettings ?? {});
  const [instagramByAccount, setInstagramByAccount] = useState<
    Record<string, InstagramSettings>
  >(review?.instagramSettings ?? {});
  const [tiktokTooLong, setTiktokTooLong] = useState<Record<string, boolean>>({});
  const checkTikTokDuration = useCallback((accountId: string, tooLong: boolean) => {
    setTiktokTooLong((current) =>
      Boolean(current[accountId]) === tooLong ? current : { ...current, [accountId]: tooLong },
    );
  }, []);
  const [swelloDefaultsByAccount, setSwelloDefaultsByAccount] = useState<Record<string, boolean>>({});
  const [swelloSoundByAccount, setSwelloSoundByAccount] = useState<Record<string, string>>({});
  const [facebookByAccount, setFacebookByAccount] = useState<Record<string, boolean | null>>({});
  const [trialReelByAccount, setTrialReelByAccount] = useState<Record<string, boolean>>({});

  // ─── Derived ──────────────────────────────────────────────────────────────

  const campaign = useMemo(
    () => campaigns.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );

  // The rail belongs to the campaign. No per-post switch.
  //
  // ⛔ `fulfilment` RAW. This is the ONLY thing this value feeds:
  // `body.premiumRail`, which the finalize PATCH prices.
  //
  // ⛳ SINCE 2026-08-31 THE DISPLAY PREDICATE READS THE SAME COLUMN, so the
  // mark and the price finally agree by construction. It used to also read
  // `boostRequestedAt`, which meant a deal could LOOK boosted while its posts
  // priced as normal. Keeping this read raw is still correct and still cheap;
  // the DISPLAY sites read `isPartnerRailCampaign` — the mark and the charge
  // are two
  // different questions.
  const composerCampaignBoosted = !review && campaign?.fulfilment === "BOOSTED";
  /**
   * ⛳ THE CREATOR'S PER-POST RAIL CHOICE (owner, 2026-08-29: *"have the
   * boosted and normal toggle on the posting and planning flow"*). Both flows
   * run through this component, so one piece of state serves both.
   *
   * BOOSTED initially — the same answer the server gives an absent choice
   * (`stampPremiumRail`'s `?? true`), so the default cannot drift between the
   * two sides. Inert unless `composerCampaignBoosted`, which is the only case
   * the toggle renders in.
   */
  const [rail, setRail] = useState<PostRail>("BOOSTED");
  const premiumRail = composerCampaignBoosted && rail === "BOOSTED";
  /** Boosted posting is paused on this deal (owner 2026-10-19). */
  const dealUncovered = composerCampaignBoosted && campaign?.boostedPostingCovered === false;
  const boostedUncovered = premiumRail && dealUncovered;
  const uncoveredReason = campaign?.boostedPostingUncoveredReason ?? null;
  /**
   * Set when the rail is moved to Normal for the creator (below), so the flip
   * effect does not announce a swap they did not make.
   */
  const autoRailRef = useRef(false);
  /**
   * ⛳ ON A PAUSED DEAL THE RAIL STARTS ON NORMAL. A Boosted default there is a
   * submit that can only fail. Runs when the deal (or its coverage) changes,
   * not on every rail change, so the creator can still pick Boosted and read
   * why it is paused.
   */
  useEffect(() => {
    if (!dealUncovered || rail === "NORMAL") return;
    autoRailRef.current = true;
    setRail("NORMAL");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `rail` is read, not watched: a creator's own Boosted pick must stick.
  }, [dealUncovered, campaign?.id]);
  /**
   * ⛳ THE BOOSTED RAIL'S 3-HOUR FLOOR, IN THE UI (owner, 2026-08-31).
   *
   * A boosted post is posted BY HAND by a partner off the Google Sheet, so it
   * needs three hours of lead time. This is derived from `premiumRail`, NOT
   * held in its own state — so flipping the rail toggle re-derives it in the
   * same render, the picker's floor moves with it, and the notice below the
   * picker appears the moment a time that was fine on the normal rail stops
   * being fine on the boosted one. The number itself is the server's constant
   * (`lib/scheduling/lead-time.ts`); the picker and the API cannot disagree.
   */
  /**
   * Will the server HOLD this post? The same gate it runs: the POST path sends
   * the toggle; the Plan path's draft carries the new-post default. A held
   * Boosted post needs 4 hours, not 3 (lead-time.ts HELD_BOOSTED_MIN_LEAD_MS).
   */
  const heldBoosted =
    premiumRail &&
    postNeedsApproval(campaign, {
      creatorRequireApproval: path === "post" ? requireApproval : newPostApproval,
    });
  const boostedLeadMinutes = heldBoosted ? HELD_BOOSTED_MIN_LEAD_MINUTES : BOOSTED_MIN_LEAD_MINUTES;
  const minLeadMinutes = premiumRail ? boostedLeadMinutes : 5;
  /**
   * ⛳ MOVE OUR OWN DEFAULT, NEVER THE CREATOR'S PICK.
   *
   * The composer opens at now + 60 min. On a boosted deal that is inside the
   * 3-hour window, so the form would open already invalid and refuse the first
   * click — a bad first impression of a rule the creator has not broken yet.
   *
   * ⚠️ THE `touched` REF IS THE WHOLE POINT. Once the creator has picked a
   * time, this stops: a time they chose is theirs, and quietly sliding it three
   * hours forward is exactly the silent rewrite the ruling forbids. Then
   * `leadTimeWarning` says so out loud instead.
   */
  const scheduledTouchedRef = useRef(false);
  useEffect(() => {
    if (!premiumRail || scheduledTouchedRef.current) return;
    const when = new Date(scheduledAt).getTime();
    if (!Number.isNaN(when) && when - Date.now() < boostedLeadMinutes * 60_000) {
      // +15 so a slow step-through does not land back inside the window.
      setScheduledAt(localDatetimeIn(boostedLeadMinutes + 15));
    }
  }, [premiumRail, scheduledAt, boostedLeadMinutes]);
  /**
   * Non-null when the CURRENTLY PICKED time is inside the lead-time window.
   * ⚠️ Shown, never auto-corrected: silently pushing the creator's chosen time
   * three hours forward is the "silently rewrite it" the ruling forbids.
   */
  const leadTimeWarning = useMemo(() => {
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
  }, [scheduledAt, premiumRail, heldBoosted]);

  /**
   * ⛳ WHICH RAIL'S ACCOUNTS THE LIST SHOWS (owner, 2026-08-31: *"The account
   * list should switch because boosted campaigns could have a different amount
   * of accounts or different accounts connected than the normal posting"*).
   *
   * Null means "do not filter", and it is null in exactly the two cases where
   * `rail` is not a creator's answer to anything:
   *   NORMAL deal  no switch renders, and `rail` still holds its "BOOSTED"
   *                initial value — filtering on it would empty a list that has
   *                nothing to do with the partner.
   *   A BATCH      every row carries its own deal, so `railChoice` renders no
   *                switch there either (see it above). One filter over a union
   *                of several deals would answer for rows it does not own.
   *
   * Takes the campaign as an argument rather than closing over the one on
   * screen: the seeding paths run at the moment a DIFFERENT campaign is picked,
   * when `composerCampaignBoosted` still describes the outgoing one.
   */
  const railForCampaign = useCallback(
    (c?: { readonly fulfilment?: string | null } | null): DisplayRail | null =>
      !review && !batch && c?.fulfilment === "BOOSTED" ? rail : null,
    [batch, rail, review],
  );
  const listRail = railForCampaign(campaign);

  /**
   * ⛳ FLIPPING THE TOGGLE MUST NOT KEEP A SELECTION FROM THE OTHER RAIL.
   *
   * The rails are DISJOINT (`accountMatchesRail`), so there is never an
   * intersection to carry over: accounts ticked on one rail are simply not
   * targets on the other. Leaving them ticked would send the post to accounts
   * the creator can no longer SEE on this screen, which is the defect the whole
   * filter exists to prevent.
   *
   * The picks are therefore REPLACED with the new rail's accounts — the same
   * opt-out default `handleCampaignChange` already applies when the deal
   * changes, so the platforms step is never left unsubmittable — and the swap
   * is SAID OUT LOUD rather than happening quietly.
   */
  const railSeedRef = useRef(rail);
  useEffect(() => {
    if (!listRail) return;
    if (railSeedRef.current === rail) return;
    railSeedRef.current = rail;
    setAccountIds(
      eligibleAccounts(campaign?.connectedAccounts ?? [], listRail).map(
        (a) => a.id,
      ),
    );
    if (!autoRailRef.current) toast.info(railSwitchNotice());
    autoRailRef.current = false;
  }, [listRail, rail, campaign, toast]);


  const campaignById = useMemo(
    () => new Map(campaigns.map((c) => [c.id, c])),
    [campaigns],
  );

  /**
   * The campaign a planned video belongs to: its own override, else the batch
   * default from the campaign step. One function, so no site can read the
   * default where the override was meant.
   */
  /**
   * The UGC deal a planned video is on.
   *
   * ⚠️ NO BATCH-WIDE DEFAULT ANY MORE. Owner: *"it shouldnt make me select a
   * campaign for the first step becuase each video can be a different ugc
   * deal"*. On a batch each row answers for itself and an unanswered row means
   * NO DEAL — never a guess, because the deal decides which accounts the video
   * may reach and which hashtags it carries, so a wrong one is worse than none.
   *
   * ⛳ THE ONE EXCEPTION IS NOT A GUESS. A creator with exactly one deal has
   * nothing to choose between, and the same "a picker with one option is a
   * speed bump" rule that drops the campaign step for them applies per video.
   *
   * On a SINGLE video `campaignId` is the campaign step's own answer.
   */
  const campaignForRef = useCallback(
    (ref: string) =>
      campaignByRef[ref] ??
      (batch ? (campaigns.length === 1 ? campaigns[0]!.id : "") : campaignId),
    [batch, campaignByRef, campaignId, campaigns],
  );

  /**
   * ⛳ THE ONE PLACE A VIDEO GETS ITS LABEL, for BOTH batch paths.
   *
   * Every screen that lists the batch — the file step, the reference step, the
   * schedule step, the refusals and the results — reads this, so a name typed
   * on the `videos` step is the name everywhere and a blank one is "Video N" by
   * position everywhere. Two labelling rules is how "Video 2" on one screen
   * comes to mean a different video than "Video 2" on the next.
   */
  const nameFor = useCallback(
    (ref: string) => {
      const i = board.findIndex((v) => v.id === ref);
      return videoLabel(board[i], i);
    },
    [board],
  );

  /** Rename one video. The board is the batch, so this is the only writer. */
  const renameVideo = useCallback(
    (videoId: string, name: string) =>
      setBoard((prev) =>
        prev.map((v) => (v.id === videoId ? { ...v, name } : v)),
      ),
    [],
  );

  /**
   * Every campaign this batch actually touches, in board order.
   *
   * Derived from `board` rather than `batchItems` because the account list has
   * to exist long before the batch's item model does, and the board IS the
   * batch's set of refs on the Plan path. One post and a Post batch both fall
   * back to the single chosen campaign.
   */
  const batchCampaignIds = useMemo(() => {
    /**
     * ⚠️ EVERY BATCH, NOT JUST PLAN — 2026-08-23.
     *
     * This read the per-video deals on the Plan path only, and fell back to the
     * batch-wide `campaignId` otherwise. That was true while the campaign STEP
     * answered once for a Post batch; it stopped being true when the step was
     * replaced by the per-row picker on `videos`, which BOTH paths now use. The
     * fallback was then always `""`, so a Post batch offered NO accounts on the
     * platforms step, every row was created with `accountIds: []`, and
     * `POST /api/posts` refused all of them with "Select at least one account".
     * Found by walking the flow against a real database.
     */
    if (!batch) return campaignId ? [campaignId] : [];
    const ids: string[] = [];
    for (const v of board) {
      const id = campaignByRef[v.id] ?? campaignId;
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }, [batch, path, board, campaignByRef, campaignId]);

  /** More than one campaign in the same batch — the case that changes what the
   *  platforms and caption steps can honestly promise. */
  const batchSpansCampaigns = batchCampaignIds.length > 1;

  /**
   * Live accounts the creator may pick from.
   *
   * ⚠️ THE UNION ACROSS THE BATCH'S CAMPAIGNS, NOT ONE CAMPAIGN'S LIST. With
   * per-video campaigns there is no single account set for the batch, and
   * showing only the default campaign's accounts would hide the targets a video
   * on another campaign can actually reach.
   *
   * The union is only what may be OFFERED. What each video is actually sent to
   * is filtered back down to its own campaign at submit — see `accountsForRef`.
   * Offering the union without that filter is the failure mode this pair
   * exists to avoid: a target accepted here and refused by the server there.
   */
  const availableAccounts = useMemo<ComposerAccount[]>(() => {
    if (review) return review.accounts.map((account) => ({ ...account, tokenExpiresAt: null }));
    const pool =
      // ⚠️ ANY BATCH — see `batchCampaignIds`. Both paths pick a deal per video
      // on the `videos` step, so both need the union across those deals; the
      // Plan-only test here left a Post batch with an empty account list.
      batch
        ? batchCampaignIds.flatMap(
            (id) => campaignById.get(id)?.connectedAccounts ?? [],
          )
        : (campaign?.connectedAccounts ?? []);
    const seen = new Set<string>();
    const out: ComposerAccount[] = [];
    for (const a of pool) {
      if (composerAccountIsStale(a) || seen.has(a.id)) continue;
      // ⛳ ONE RAIL AT A TIME. DISPLAY predicate on the display marker — the
      // browser never holds `accessToken`; `assertApiRail` still guards the
      // publish edge. Null `listRail` leaves the list exactly as it was.
      // A PARTNER row (retired boosted rail) is never a target on a normal deal.
      if (!selectablePlatform(a.platform, listRail) || !accountMatchesRail(a, listRail ?? "NORMAL")) continue;
      seen.add(a.id);
      out.push(a);
    }
    return out;
  }, [batch, batchCampaignIds, campaignById, campaign, listRail, review]);

  /**
   * ⛳ THE ACCOUNTS, GROUPED BY UGC DEAL — owner, 2026-08-23: *"sort these
   * better by ugc deal"*.
   *
   * The list was a flat union with the deal repeated as a subtitle on every
   * row, so which accounts belonged together was something you worked out by
   * reading five subtitles. The deal is a heading now and the rows under it
   * carry only the handle and the platform.
   *
   * ⚠️ THE ORDER IS "WHAT THIS BATCH IS ACTUALLY FOR", FIRST. Deals a video in
   * THIS batch is on come first, in board order — those are the only ones whose
   * accounts can publish anything here. Anything else the creator can reach
   * follows, alphabetically. Sorting purely by name would bury the one deal
   * they are working on under four they are not.
   *
   * Within a group: by platform, then handle. A fixed order, so the same
   * account is in the same place every time the step is opened.
   */
  const accountGroups = useMemo(() => {
    const rank = new Map(batchCampaignIds.map((id, i) => [id, i]));
    const byDeal = new Map<string, ComposerAccount[]>();
    for (const a of availableAccounts) {
      const deals = campaigns.filter((c) =>
        c.connectedAccounts.some((x) => x.id === a.id),
      );
      // An account with no deal still has to be reachable — it goes under a
      // heading-less group rather than disappearing.
      for (const key of deals.length > 0 ? deals.map((c) => c.id) : [""]) {
        const list = byDeal.get(key) ?? [];
        if (!list.some((x) => x.id === a.id)) list.push(a);
        byDeal.set(key, list);
      }
    }
    return [...byDeal.entries()]
      .map(([id, accounts]) => ({
        id,
        name: campaigns.find((c) => c.id === id)?.name ?? null,
        accounts: [...accounts].sort(
          (x, y) =>
            x.platform.localeCompare(y.platform) ||
            x.username.localeCompare(y.username),
        ),
      }))
      .sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        return ra - rb || (a.name ?? "").localeCompare(b.name ?? "");
      });
  }, [availableAccounts, campaigns, batchCampaignIds]);

  /** Which campaigns offer a given account — only needed, and only shown, when
   *  the batch spans more than one. */
  const campaignsForAccount = useCallback(
    (accountId: string) =>
      batchCampaignIds
        .map((id) => campaignById.get(id))
        .filter((c) => c?.connectedAccounts.some((a) => a.id === accountId))
        .map((c) => c!.name),
    [batchCampaignIds, campaignById],
  );

  /**
   * The accounts ONE planned video really publishes to: the creator's picks,
   * narrowed to what that video's own campaign allows.
   *
   * ⛳ THIS IS THE HALF THAT KEEPS THE UNION HONEST. Owner's rule, restated by
   * the campaign step's own copy: the campaign "decides which accounts you can
   * post to". Sending a video on campaign A to an account that belongs only to
   * campaign B would be the server's 400 at best and the wrong audience at
   * worst.
   */
  const accountsForRef = useCallback(
    (ref: string) => {
      const c = campaignById.get(campaignForRef(ref));
      if (!c) return accountIds;
      const allowed = new Set(c.connectedAccounts.map((a) => a.id));
      return accountIds.filter((id) => allowed.has(id));
    },
    [accountIds, campaignById, campaignForRef],
  );

  const resolvedBatchSettings = useCallback(
    (ref: string) => {
      const resolved = resolveBatchPostSettings({
        ref,
        settingsByRef: batchSettingsByRef,
        campaignAccounts:
          (campaignById.get(campaignForRef(ref))?.connectedAccounts ?? []).filter(account => !composerAccountIsStale(account)),
      });
      return { ...resolved, youtubeByAccount: Object.fromEntries(resolved.accounts.filter(account => account.platform === "YOUTUBE").map(account => [account.id, resolved.youtubeByAccount[account.id] ?? { ...DEFAULT_YOUTUBE_SETTINGS, title: resolveYouTubeTitle({ caption: captionByRef[ref] ?? "" }) || nameFor(ref) }])) };
    },
    [batchSettingsByRef, campaignById, campaignForRef, captionByRef, nameFor],
  );

  const updateBatchSettings = useCallback(
    (ref: string, update: (current: BatchPostSettings) => BatchPostSettings) =>
      setBatchSettingsByRef((previous) => {
        const current = previous[ref];
        if (!current) return previous;
        return { ...previous, [ref]: update(current) };
      }),
    [],
  );

  /**
   * The hashtags ONE planned video posts with.
   *
   * ⚠️ NEVER ONE CAMPAIGN'S DEFAULTS ON ANOTHER CAMPAIGN'S VIDEO. The caption
   * step carries ONE BOX PER VIDEO since the owner's 2026-08-23 correction
   * (*"each video is a differnt caption and hashtags"*), so the text passed in
   * is already that video's own. What stays here is the FALLBACK: a box the
   * seed never wrote, or one the creator emptied on purpose, resolves at
   * submit to that video's OWN campaign defaults and never to the batch's.
   */
  const hashtagsForRef = useCallback(
    (ref: string) =>
      hashtags.trim() ||
      (campaignById.get(campaignForRef(ref))?.defaultHashtags?.trim() ?? ""),
    [campaignById, campaignForRef, hashtags],
  );

  /**
   * What THIS video actually publishes with.
   *
   * On a batch it is the video's own box; on a single post it is the one pair
   * of fields the flow has always had. Both submit paths read these rather
   * than the raw state, so "per video" is true on the wire and not only on
   * screen.
   */
  const captionOf = useCallback(
    (ref: string) => (batch ? (captionByRef[ref] ?? "") : caption),
    [batch, captionByRef, caption],
  );
  const hashtagsOf = useCallback(
    (ref: string) =>
      batch ? (hashtagsByRef[ref] ?? "").trim() : hashtagsForRef(ref),
    [batch, hashtagsByRef, hashtagsForRef],
  );

  /**
   * The dead ones. Shown, disabled, with the reason — NOT hidden. A creator
   * whose only account is stale would otherwise see an empty list and learn
   * nothing about why the account they connected last week vanished.
   */
  const staleAccounts = useMemo(
    () =>
      (campaign ? campaign.connectedAccounts : []).filter(
        composerAccountIsStale,
      ),
    [campaign],
  );

  /** Added by username, so hidden from the list above: named in a notice. */
  const trackingAccounts = useMemo(
    () =>
      trackingOnlyAccounts(
        batch
          ? batchCampaignIds.flatMap((id) => campaignById.get(id)?.connectedAccounts ?? [])
          : (campaign?.connectedAccounts ?? []),
      ),
    [batch, batchCampaignIds, campaignById, campaign],
  );

  const selectedAccounts = useMemo(
    () => availableAccounts.filter((a) => accountIds.includes(a.id)),
    [availableAccounts, accountIds],
  );

  const tiktokSelected = selectedAccounts.filter(
    (a) => a.platform.toUpperCase() === "TIKTOK",
  );
  const exceedsTikTokDuration = tiktokSelected.some((account) => tiktokTooLong[account.id]);
  const needsTikTokPreview = Boolean(review && tiktokSelected.length && (videoDurationSec === null || previewError));
  const youtubeSelected = selectedAccounts.filter(
    (a) => a.platform.toUpperCase() === "YOUTUBE",
  );
  const instagramSelected = selectedAccounts.filter(
    (a) => a.platform.toUpperCase() === "INSTAGRAM",
  );

  /**
   * The YouTube settings that WILL be sent for an account the user never
   * opened Advanced settings for. One helper, used by the gate, by the render
   * and by the submit body — a gate that validates a different object from
   * the one it sends is not a gate.
   */
  const resolveYouTube = useCallback(
    (accountId: string): YouTubeSettings =>
      youtubeByAccount[accountId] ?? {
        ...DEFAULT_YOUTUBE_SETTINGS,
        // A YouTube title is SINGLE-LINE. `caption.slice(0, 95)` seeded it from
        // the raw caption, so a two-paragraph caption pushed its second
        // paragraph — newline and all — into the title field. resolveYouTubeTitle
        // takes the caption's FIRST LINE, which is what YouTubePostSettings'
        // docblock always claimed this did, and falls back to the filename.
        // The picked video's filename is the fallback, as on the server, so
        // what is displayed is what the snapshot would derive.
        title: resolveYouTubeTitle({ caption, videoName }),
      },
    [youtubeByAccount, caption, videoName],
  );

  /**
   * Selected accounts whose per-platform settings are not submittable yet.
   *
   * This is what turns the late, unfollowable "…under Advanced settings"
   * toast into a block on the step that HAS Advanced settings — see the
   * `canAdvance` docblock in lib/planner/composer-steps.ts.
   *
   * The TikTok split matters. `isTikTokSettingsValid` is one boolean over two
   * different situations, and they need different sentences:
   *   - privacy cleared     → the user must choose (the owner's bug). TikTok
   *                           forbids a default here, so there is nothing to
   *                           fall back to — the CSG reviewer checks it.
   *   - options unknown     → creator_info is in flight or failed. Asking
   *                           someone to "pick" from a list that has not
   *                           arrived is the same unfollowable instruction in
   *                           a new costume.
   * Instagram is absent on purpose: its settings are ALWAYS valid (a missing
   * entry just publishes a normal reel), so it has no late-failure shape.
   */
  const nativeSettingsGaps = useMemo<ReadonlyArray<PlatformSettingsGap>>(() => {
    if (batch || premiumRail) return [];
    const gaps: PlatformSettingsGap[] = [];
    for (const a of tiktokSelected) {
      const s = tiktokByAccount[a.id];
      if (s && isTikTokSettingsValid(s)) continue;
      gaps.push({
        reason:
          s && !s.privacyLevel ? "tiktok-privacy" : "tiktok-capabilities",
        username: a.username,
      });
    }
    for (const a of youtubeSelected) {
      const s = resolveYouTube(a.id);
      if (isYouTubeSettingsValid(s)) continue;
      gaps.push({
        reason: s.madeForKids === null ? "youtube-kids" : "youtube-title",
        username: a.username,
      });
    }
    return gaps;
    // `tiktokSelected` / `youtubeSelected` are re-filtered every render, so
    // this memo re-runs every render. That is cheap and correct; what must
    // NOT churn is the effect below, which keys off the string instead.
  }, [batch, premiumRail, tiktokSelected, tiktokByAccount, youtubeSelected, resolveYouTube]);

  /** Stable identity for the gap SET — the effect's real dependency. */
  const singleSettings = useMemo(() => ({
    rail: premiumRail ? "BOOSTED" as const : "NORMAL" as const,
    selectedAccountIds: accountIds, accounts: selectedAccounts,
    tiktokByAccount, youtubeByAccount: Object.fromEntries(youtubeSelected.map(account => [account.id, resolveYouTube(account.id)])), instagramByAccount,
    facebookByAccount: Object.fromEntries(instagramSelected.map(account => [account.id, account.id in facebookByAccount ? facebookByAccount[account.id] : null])),
    trialReelByAccount: Object.fromEntries(instagramSelected.filter(account => trialReelByAccount[account.id] === true).map(account => [account.id, true])),
    swelloDefaultsByAccount, swelloSoundByAccount,
  }), [premiumRail, accountIds, selectedAccounts, tiktokByAccount, youtubeSelected, resolveYouTube, instagramByAccount, instagramSelected, facebookByAccount, trialReelByAccount, swelloDefaultsByAccount, swelloSoundByAccount]);

  /**
   * The flow's SHAPE is data-dependent on TWO facts: the campaign step exists
   * only when choosing one is a real decision, and the `assets` (editing) step
   * exists only for a tier that HAS editing — LITE's is omitted entirely rather
   * than shown-and-refused (owner, 2026-08-08). Memoised so the "current step
   * fell out of the flow" guard below has stable deps.
   */
  const flowOptions = useMemo(
    () => ({
      campaignCount: campaigns.length,
      review: Boolean(review),
      // The Plan path's clips step exists only for a creator who can actually
      // hand off — an assigned editor AND their own auto-editing switch on.
      // While the access fetch is in flight this is false, so the flow starts
      // as today's and GAINS a step rather than showing one that leads
      // nowhere. The "current step fell out of the flow" guard below already
      // handles a step list that changes under it.
      //
      // ⛳ THE BATCH OVERRIDE IS GONE — 2026-08-23. A plan batch used to force
      // this step in for EVERYONE, because the organiser board was where the
      // batch's videos came from and there was no other way to learn how many
      // there were. The count screen asks now, so the board no longer has to
      // exist for a creator with no editor, and the standing rule holds
      // everywhere again: no assignment, no clips surface of any kind.
      autoEditingAvailable:
        clipsAccess.status === "ready" &&
        // `allowed` = an assignment OR a pool-eligible plan (owner,
        // 2026-08-27). The clips step mounts SendClipsToEditorButton, which
        // now carries "Ripple editors" as a destination, so a pool-eligible
        // creator with no assignment has a working step.
        canSeeAutoEditingUi(
          clipsAccess.allowed,
          clipsAccess.autoEditingEnabled,
        ),
      // Swaps the `campaign` step for the `videos` step — see
      // `ComposerFlowOptions.batch`.
      batch,
    }),
    [
      batch,
      campaigns.length,
      review,
      clipsAccess.status,
      // ⚠️ `allowed`, MATCHING THE BODY. This read `hasAssignedEditor` while
      // the body had already moved to `allowed` (owner, 2026-08-27), so a
      // creator whose destination is the POOL could hold a flow computed from
      // a stale answer — the step list is what decides whether the clips step
      // exists at all.
      clipsAccess.allowed,
      clipsAccess.autoEditingEnabled,
    ],
  );
  const steps = useMemo(
    () => (path ? stepsForPath(path, flowOptions) : []),
    [path, flowOptions],
  );
  /**
   * THE POST PATH'S ONE MATERIAL STEP.
   *
   * The Plan path has TWO now (`clips` and `finished`) and they carry different
   * refusals, so there is nothing left for a single shared name to stand for
   * over there. See `clipsBlocked` and `finishedBlocked`.
   */
  const postBatchStep: ComposerStepId = "video";

  /**
   * ⛳ ONE BOARD SHAPE, SO ONE GATE SERVES BOTH BATCHES.
   *
   * `lib/planner/batch-handoff.ts` measures a batch as videos-plus-material. On
   * the Plan path that is literally the organiser's board. On the Post path each
   * finished video is its own one-file group, so the same function counts the
   * same things and quotes the same sentences. Rebuilding that arithmetic for
   * "the other kind of batch" is how two batches end up with two refusal rules.
   */
  /**
   * ⛳ ONE LIST FOR BOTH PATHS. The `videos` step owns `board`, and a Post
   * video's file is an attribute of a board entry keyed by its id — so the
   * gate, the schedule and the results all count the same things whichever
   * path they came from.
   */
  const batchVideos = useMemo<readonly MaterialVideo[]>(
    () =>
      path === "post"
        ? board.map((v) => ({
            id: v.id,
            materialPaths: queue.find((q) => q.key === v.id) ? [v.id] : [],
          }))
        : board,
    [path, queue, board],
  );
  const batchMaterial = useMemo<readonly StagedMaterial[]>(
    () =>
      path === "post"
        ? queue.map((q) => ({
            storagePath: q.key,
            filename: q.filename,
            kind: "VIDEO" as const,
            sizeBytes: q.sizeBytes,
          }))
        : staged,
    [path, queue, staged],
  );

  /**
   * Does THIS batch end at an editor? Only the Plan path can, and only for a
   * creator the single Plan flow would already offer the hand-off to — the same
   * predicate, so the two flows can never disagree about who has an editor.
   *
   * When it is false the batch still creates the rows and attaches the material;
   * nothing is handed anywhere, so there is no editor rule to apply and
   * `allowed` below is not a lie.
   */
  /**
   * MAY this creator hand a batch to an editor at all? The same predicate the
   * single Plan flow uses, so the two flows can never disagree about who has an
   * editor. When it is false there is no toggle, no organiser, and no clips
   * surface of any kind — the standing rule.
   */
  const batchCanHandOff =
    batch &&
    path === "plan" &&
    // ⛔ `hasAssignedEditor`, not `allowed`: the BATCH hand-off has no pool
    // rail and no charge point — see BatchSendToEditorPanel's guard.
    canSeeAutoEditingUi(
      clipsAccess.hasAssignedEditor,
      clipsAccess.autoEditingEnabled,
    );

  /**
   * Does THIS batch end at an editor? `batchCanHandOff` AND the creator left
   * auto editing on. It gates exactly one request — the HAND_OFF PATCH at the
   * end of `runPlanItem` — and nothing about which screen renders.
   */
  const batchHandsOff = batchCanHandOff && autoEditing;

  /**
   * How many of the board's videos actually leave this step, and how many are
   * on it at all.
   *
   * ⛳ IT IS THE SAME PREDICATE THE RUN USES, not a second count. `runPlanItem`
   * only issues its `PATCH { footageAction: "HAND_OFF" }` for a row that got
   * files (`item.files.length > 0`, built from `v.materialPaths`), so a video
   * with an empty card is planned and never handed anywhere. Saying "3 videos
   * go to Priya" over a board where one card is empty is exactly the promise
   * the final button already refuses to make (see `batchHandoffLabel`'s
   * every-video guard), and it must not be made three steps earlier either.
   */
  const batchVideosWithClips = board.filter(
    (v) => v.materialPaths.length > 0,
  ).length;

  /** The editor these clips go to. Same source of truth as the single flow's
   *  picker: the one `useSendClipsAccess` fetch, never a second list. */
  const editorId =
    pickedEditorId &&
    clipsAccess.editors.some((e) => e.userId === pickedEditorId)
      ? pickedEditorId
      : clipsAccess.defaultEditorUserId;
  const editorName =
    clipsAccess.editors.find((e) => e.userId === editorId)?.name ??
    clipsAccess.editorName;

  const batchGate = useMemo<BatchHandoffGate | null>(() => {
    if (!batch) return null;
    // Fail closed ONLY where an editor is actually involved: a null gate is
    // `GATE_UNKNOWN`, and refusing a Post batch because an unrelated editor
    // fetch is in flight would be a wall with nothing behind it.
    if (batchCanHandOff && clipsAccess.status !== "ready") return null;
    return {
      allowed: batchCanHandOff ? clipsAccess.allowed : true,
      /**
       * ⛳ THE DAY CAP DOES NOT APPLY TO THE CLIPS STEP — fixed 2026-08-23.
       *
       * `evaluateBatchHandoff` charges one post per VIDEO on the board, which
       * was right when a board video always carried clips headed for a
       * hand-off. It is not right now: `countPostsCreatedToday` counts rows
       * with a non-null `videoId`, and NOTHING on this step produces one. Raw
       * clips upload as edit assets; the row is minted with no video.
       *
       * Left in, it refused a plan of three empty videos against a cap none of
       * them consume, on the one screen where the count cannot be changed — a
       * wall with nothing behind it. The plan batch's real post quota is
       * measured by `planOffer` on the FINISHED step, where the videos that
       * actually cost it are chosen and can be taken out again.
       *
       * ⚠️ STILL CHARGED ON THE POST PATH, where every queued file becomes a
       * published post and the cap is exactly the right rule. `null` there too
       * while the fetch is in flight, which fails OPEN exactly as
       * `SendClipsAccessState.remainingPostsToday` documents; the server still
       * charges it per row.
       */
      remainingPostsToday:
        path === "post" ? clipsAccess.remainingPostsToday : null,
    };
  }, [batch, batchCanHandOff, clipsAccess, path]);

  const batchOffer = useMemo(
    () => evaluateBatchHandoff(batchGate, batchVideos, batchMaterial),
    [batchGate, batchVideos, batchMaterial],
  );

  /**
   * ⛳ THE WHOLE BATCH, REFUSED AS ONE THING, BEFORE ANYTHING IS CREATED.
   *
   * One sentence, shown next to the control it blocks. Never N-1 refusals after
   * a partial success: this is evaluated on the step that HOLDS the files, so
   * the batch cannot reach the run at all while it is refused.
   *
   * ⚠️ THREE OF THEM NOW, because the Plan path has two material steps and each
   * one is measured by its own rule. Raw clips heading to an editor:
   * `lib/planner/batch-handoff.ts` (10 videos, 4 GB, one clip in one video).
   * Finished cuts heading nowhere but the planner: `lib/planner/batch-plan.ts`
   * (50 items, the day cap). Post-path uploads: the queue's own health. A
   * refusal shown on the wrong screen says "take some clips out" to someone
   * looking at a list of finished videos.
   */
  /** An upload that is still running, or one that never landed. */
  const queueUploading = queue.some((q) => q.progress !== null);
  const queueBroken = queue.some((q) => q.progress === null && !q.videoId);

  /** The POST batch, on its `video` step. Still requires a file: a post with
   *  nothing in it can never publish, which is not the same as a PLAN with
   *  nothing in it yet. */
  const postBatchBlocked: string | null =
    !batch || path !== "post"
      ? null
      : !batchOffer.offered
        ? batchOffer.detail
        : batchOffer.videoCount === 0
          ? "Add at least one video."
          : // ⛳ POST CANNOT PUBLISH NOTHING. Every video on the list has to
            // carry a file, and the ones that do not are NAMED rather than
            // counted, so the fix is a specific one. On Plan an empty video is
            // the whole point and nothing like this exists.
            board.some((v) => !queue.find((q) => q.key === v.id))
            ? (() => {
                const gaps = board
                  .filter((v) => !queue.find((q) => q.key === v.id))
                  .map((v) => nameFor(v.id));
                const which =
                  gaps.length <= 3 ? gaps.join(", ") : `${gaps.length} videos`;
                return `${which} ${gaps.length === 1 ? "has" : "have"} no video file yet. Add ${gaps.length === 1 ? "it" : "them"}, or take ${gaps.length === 1 ? "it" : "them"} off the list.`;
              })()
          : (batchOffer.blocked?.detail ??
            (queueUploading
              ? "Wait for the uploads to finish."
              : queueBroken
                ? "One of these did not upload. Take it out, then try it again."
                : null));

  /**
   * The clips step's refusal.
   *
   * ⛳ IT CANNOT SAY "ADD SOMETHING" ANY MORE, and that is the point. The
   * videos come from the count screen, so this step is genuinely optional and
   * an empty board is a plan, not a mistake. What is left are the real
   * ceilings: too many videos for one hand-off, too many bytes, one clip filed
   * under two videos.
   */
  const clipsBlocked: string | null =
    !batch || path !== "plan" || !batchCanHandOff
      ? null
      : !batchOffer.offered
        ? batchOffer.detail
        : (batchOffer.blocked?.detail ?? null);

  const batchItems = useMemo(() => {
    if (path === "post") {
      /**
       * ⛳ THE BOARD IS THE BATCH ON THIS PATH TOO — 2026-08-23.
       *
       * This used to map the QUEUE, so the batch's order, count and labels were
       * the order the files happened to be dropped in. Once a file can be
       * re-pointed at a different video that is simply wrong: the schedule step
       * would list the batch in upload order while the times are keyed by video
       * id, and a file bound to Video 1 would sit under whatever "Video 2" the
       * queue's own index invented. The list step owns the list; this reads it.
       *
       * `postBatchBlocked` already refuses the step while any board video has
       * no file, so by submit every item here carries a real `videoId`.
       */
      return board.map((v) => ({
        ref: v.id,
        label: nameFor(v.id),
        videoId: queue.find((q) => q.key === v.id)?.videoId ?? null,
        files: [] as readonly File[],
      }));
    }
    // ⛳ ONE PLANNED VIDEO, BOTH KINDS OF MATERIAL. The board is the batch, and
    // each video on it carries whatever the two material steps put there: raw
    // clips from the organiser, a finished cut from the finished step, or
    // nothing at all. That is what makes the owner's mix expressible — one
    // video with clips, one already cut, one still to film — which a single
    // step forked by a toggle never could.
    const fileByPath = new Map(staged.map((m) => [m.storagePath, m.file]));
    return board.map((v) => {
      return {
        ref: v.id,
        label: nameFor(v.id),
        videoId: null as string | null,
        files: v.materialPaths
          .map((pth) => fileByPath.get(pth))
          .filter((f): f is File => Boolean(f)),
      };
    });
  }, [path, queue, staged, board, nameFor]);

  /** Seed each row once. Later deal/rail edits replace only that row's targets. */
  useEffect(() => {
    if (!batch) return;
    setBatchSettingsByRef((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const item of batchItems) {
        if (next[item.ref]) continue;
        const rowCampaign = campaignById.get(campaignForRef(item.ref));
        const rowRail: PostRail =
          rowCampaign?.fulfilment === "BOOSTED" ? "BOOSTED" : "NORMAL";
        const rowAccounts = eligibleAccounts(
          rowCampaign?.connectedAccounts ?? [],
          rowRail,
        );
        // Unknown default stays UNSET on the row, so it follows the default
        // once it arrives (or the server's, if it never does).
        next[item.ref] = seedBatchPostSettings(rowRail, rowAccounts, requireApprovalDefault ?? undefined);
        changed = true;
      }
      return changed ? next : previous;
    });
  }, [batch, step, batchItems, campaignById, campaignForRef, requireApprovalDefault]);

  /** Every planned video carries a real time. A cleared box is the only way
   *  this is false, and it is a real reason to hold the batch. */
  const everyTimeSet =
    batchItems.length > 0 && batchItems.every((i) => timesByRef[i.ref]);

  const batchLeadFor = useCallback((ref: string) => {
    const rowCampaign = campaignById.get(campaignForRef(ref));
    const rowSettings = resolvedBatchSettings(ref);
    return batchPostLeadTime(rowSettings, {
      campaign: rowCampaign,
      creatorRequireApproval: rowSettings.creatorRequireApproval,
      planning: path !== "post",
    });
  }, [campaignById, campaignForRef, path, resolvedBatchSettings]);

  const batchLeadWarnings = useMemo(() => {
    if (!batch) return {} as Readonly<Record<string, string>>;
    const nowMs = Date.now();
    return Object.fromEntries(
      batchItems.flatMap((item) => {
        const when = new Date(timesByRef[item.ref] ?? "").getTime();
        const lead = batchLeadFor(item.ref);
        if (!Number.isNaN(when) && when - nowMs >= lead.ms) return [];
        return [[item.ref, leadTimeRefusal(lead, nowMs)]];
      }),
    );
  }, [batch, batchItems, timesByRef, batchLeadFor]);
  const everyBatchTimeValid =
    everyTimeSet && Object.keys(batchLeadWarnings).length === 0;

  /**
   * ⛳ THE BULK FILL, AND WHAT IT REFUSES TO TOUCH.
   *
   * Start time plus gap POPULATES every planned video's date and time. It is
   * demoted from the rule to a convenience: setting ten times by hand is
   * exactly the tedium it exists to prevent, so it stays.
   *
   * ⚠️ IT SKIPS EVERY TIME THE CREATOR TYPED THEMSELVES. Changing the gap after
   * hand-setting a video is a genuine conflict, and silently overwriting a
   * hand-set time is the worst answer: the creator would watch a deliberate
   * decision disappear with no message. So a hand-set time is PINNED, the fill
   * flows around it, and the step says how many are pinned with one control to
   * release them. Nothing is ever lost without being asked.
   */
  /** Give a newly visible row its own safe default. Existing choices never move. */
  useEffect(() => {
    if (!batch || step !== "schedule") return;
    setTimesByRef((prev) => {
      let changed = false;
      const next = { ...prev };
      batchItems.forEach((item) => {
        if (next[item.ref]) return;
        const lead = batchLeadFor(item.ref);
        next[item.ref] = localDatetimeAt(Date.now() + lead.ms + 15 * 60_000);
        changed = true;
      });
      return changed ? next : prev;
    });
  }, [batch, step, batchItems, batchLeadFor]);

  /**
   * ⛳ THE DEFAULTS, WRITTEN ONCE AND ONLY WHERE THERE IS NOTHING.
   *
   * Runs on the caption step, per video: the caption from that video's attached
   * reference, the hashtags from its own UGC deal. It is the same "only ever
   * writes a MISSING entry" rule the schedule fill uses, which is what makes
   * these prefills rather than overwrites — a box the creator emptied on
   * purpose stays empty, and re-entering the step never re-imposes a default.
   *
   * ⚠️ THE REFERENCE'S TITLE IS WHAT WE HAVE. `PendingReference` carries a
   * snapshot, not the source post's caption text, so the title is the honest
   * starting point — the same field `derivePostTitle` already falls back to. A
   * video with no reference gets nothing, and its placeholder stands.
   */
  useEffect(() => {
    if (!batch || step !== "caption") return;
    setCaptionByRef((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of batchItems) {
        if (item.ref in next) continue;
        const title = referenceByRef[item.ref]?.snapshot?.title?.trim();
        if (!title) continue;
        next[item.ref] = title;
        changed = true;
      }
      return changed ? next : prev;
    });
    setHashtagsByRef((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of batchItems) {
        if (item.ref in next) continue;
        const tags = hashtagsForRef(item.ref);
        if (!tags) continue;
        next[item.ref] = tags;
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [batch, step, batchItems, referenceByRef, hashtagsForRef]);

  const setOneTime = useCallback((ref: string, value: string) => {
    setTimesByRef((prev) => ({ ...prev, [ref]: value }));
  }, []);

  /**
   * Does this batch actually reach an editor?
   *
   * A fact about the batch, not a switch: this creator has an editor, and at
   * least one planned video has clips on it. It drives the results screen's
   * wording and the submit label, both of which would otherwise promise a
   * hand-off that never happens.
   */
  const batchSendsClips =
    batchHandsOff && batchItems.some((i) => i.files.length > 0);

  /**
   * ⛳ THE VIDEOS GOING TO AN EDITOR THAT HAVE NO REFERENCE YET.
   *
   * Owner: *"attaching a refernce video is optional unless theyre sending it to
   * an editor, then it's required"*. Going to an editor means all three: this
   * creator HAS one, auto editing is ON, and THIS video carries clips. Anything
   * else on the reference step stays optional, which is why this is a list of
   * videos rather than a boolean — a batch with two hand-offs and one finished
   * cut must only ever be held for the two.
   *
   * Empty for a creator with no editor, whose clips step does not exist and who
   * therefore never sees the requirement or any wording about it.
   */
  const referenceGaps = useMemo(
    () =>
      batchHandsOff
        ? batchItems
            .filter((i) => i.files.length > 0 && !referenceByRef[i.ref])
            .map((i) => i.label)
        : [],
    [batchHandsOff, batchItems, referenceByRef],
  );

  const settingsGaps = batch ? batchItems.flatMap(item => batchPlatformGaps(resolvedBatchSettings(item.ref))) : premiumRail ? batchPlatformGaps(singleSettings) : nativeSettingsGaps;
  const settingsGapKey = settingsGaps.map(g => `${g.reason}:${g.username}`).join("|");
  const batchAccountIds = batchItems.every(item => resolvedBatchSettings(item.ref).selectedAccountIds.length > 0)
    ? batchItems.flatMap(item => [...resolvedBatchSettings(item.ref).selectedAccountIds]) : [];
  const state = {
    campaignId,
    // In a POST batch the step machine's "is there a video?" question is
    // answered by the queue. ANY landed upload satisfies it; the rest of the
    // queue's health is `postBatchBlocked`, which says what to do about it.
    videoId: batch && path === "post"
      ? (queue.find((q) => q.videoId)?.videoId ?? null)
      : videoId,
    caption,
    accountIds: batch ? batchAccountIds : accountIds,
    scheduledAt,
    // The `assets` step's completeness is the AGREEMENT of these two — see
    // `canAdvance` in lib/planner/composer-steps.ts.
    autoEdit,
    assetCount: assets.length,
    settingsGaps,
    // Relaxes exactly one rule — "pick at least one account" on the platforms
    // step. It is how the retired third card's rows (no caption, no accounts)
    // survive inside the step machine. See `ComposerState.batch`.
    //
    // ⛳ PLAN PATH ONLY. Planning a row with no accounts is the whole point —
    // the creator aims it later on the row. POSTING one is not: POST /api/posts
    // refuses an item with no targets, so relaxing it here enabled Continue on
    // an empty platforms step and then refused EVERY item at the end of the
    // flow, after the creator had picked files, written a caption and set a
    // time. The gate exists to catch that on the screen that fixes it.
    batch: batchRelaxesPlatforms(path, batch),
    referenceGaps,
  };
  const isLastStep = path !== null && nextStep(path, step, flowOptions) === null;

  /**
   * Will THIS post actually be sent for an automated first pass, and is the
   * creator standing on the screen where that matters?
   *
   * The rule lives in `lib/planner/composer-steps.ts` (pure, unit-tested) rather
   * than inline, so the "only when auto-edit is ON" half cannot quietly become
   * "always" in a JSX edit nobody can test.
   */
  const autoEditNoticeVisible = showsAutoEditScheduleNotice(step, {
    path,
    autoEdit,
    assetCount: assets.length,
  });

  // Auto-pick the only campaign there is — a picker with one option is not a
  // decision, it is a speed bump. This is exactly what lets `stepsForPath`
  // drop the campaign step for that creator without leaving the flow unscoped.
  //
  // Owner, 2026-08-10: platform selection is opt-OUT, not opt-in — every
  // eligible account starts ticked. This is the one campaign-selection path
  // that never runs through `onCampaignChange` below (it fires from an
  // effect, not a click), so the same seeding has to happen here too or a
  // one-campaign creator would land on the platforms step with nothing on.
  useEffect(() => {
    // Campaign-page deep links seed once, only from the accessible roster.
    // Wait for asynchronous roster loading, and never overwrite a user's edit.
    if (review) return;
    if (!campaignSeedConsumed.current && campaigns.length > 0) {
      campaignSeedConsumed.current = true;
      const requestedId = new URLSearchParams(window.location.search).get("campaignId");
      const requested = campaigns.find(campaign => campaign.id === requestedId);
      if (!campaignId && requested) {
        setCampaignId(requested.id);
        setAccountIds(eligibleAccounts(requested.connectedAccounts, railForCampaign(requested)).map(account => account.id));
        return;
      }
    }
    if (!campaignId && campaigns.length === 1) {
      setCampaignId(campaigns[0].id);
      setAccountIds(
        eligibleAccounts(
          campaigns[0].connectedAccounts,
          railForCampaign(campaigns[0]),
        ).map((a) => a.id),
      );
    }
  }, [campaigns, campaignId, railForCampaign, review]);

  // Both flow inputs arrive from fetches and can change MID-FLOW: `campaigns`
  // on a refetch or a campaign created in another tab, and `editingAvailable`
  // when the plan fetch resolves or the creator's plan changes under them (an
  // upgrade in another tab, a trial lapsing). If that removes the step we are
  // standing on, `stepIndex` goes to -1 and `nextStep` returns null — which
  // would make Continue read "Schedule it" and SUBMIT. Snap back to the first
  // step instead; it is the only step guaranteed to exist.
  //
  // ⚠️ WHAT A MID-COMPOSER PLAN CHANGE DOES, DECIDED EXPLICITLY:
  //   · standing anywhere BUT `assets` when editing disappears → nothing
  //     happens. The step vanishes from the dots and from `nextStep`; no state
  //     is lost and the creator is not interrupted. This is the common case,
  //     because `editingAvailable` normally resolves before a path is even
  //     chosen.
  //   · standing ON `assets` when it disappears → snapped to the first step.
  //     Every collected value survives (they live in state, not in the step),
  //     so this costs clicks, not work — and it is strictly better than the
  //     alternative of leaving the creator on a screen that is no longer in
  //     their flow, where Continue silently means Submit.
  //   · editing APPEARING mid-flow (a LITE creator upgrades in another tab)
  //     inserts the step ahead of them; they reach it by pressing Continue as
  //     normal. Nothing snaps, because the step they are on still exists.
  // The server is the authority either way: `POST /api/editing/requests`
  // re-checks the tier, so a stale client can never actually place a request a
  // LITE creator is not entitled to.
  useEffect(() => {
    if (!path || steps.length === 0) return;
    if (!steps.includes(step)) setStep(steps[0]);
  }, [path, step, steps]);

  // Seed hashtags from the campaign's defaults, but never overwrite typing.
  //
  // Now that the campaign is step ① and reachable again with Back, SWITCHING
  // campaigns has to re-seed rather than leave the previous campaign's tags
  // behind — so an untouched box tracks the current campaign, including down
  // to empty when the new campaign has no defaults. The touched ref (set
  // synchronously by the hashtags input's onChange) still makes typed text
  // untouchable.
  const hashtagsTouchedRef = useRef(Boolean(review));
  const reviewHashtags = hashtags.trim() || review?.campaignDefaultHashtags?.trim() || "";
  useEffect(() => {
    if (hashtagsTouchedRef.current) return;
    /**
     * ⛳ A BATCH IS NEVER SEEDED FROM ONE CAMPAIGN. Owner, 2026-08-23: videos in
     * one batch may be on different campaigns. Seeding the shared box from the
     * DEFAULT campaign would put that campaign's hashtags on every video,
     * including the ones on another campaign — and it would look completely
     * fine on screen, which is what makes it the dangerous version.
     *
     * Left blank, each video resolves its OWN campaign's defaults at submit
     * (`hashtagsForRef`). Typed text is a deliberate override and applies to
     * all of them. The caption step says both of those in one line.
     */
    if (batch) {
      setHashtags("");
      return;
    }
    setHashtags(campaign?.defaultHashtags?.trim() ?? "");
  }, [batch, campaign]);

  // Reveal Advanced settings whenever the SET of incomplete platform settings
  // changes. The disclosure is what the block on this step points at, and a
  // pointer at something collapsed is half an instruction — worse, TikTok's
  // privacy list is only fetched by `TikTokPostSettings`, which does not
  // mount while the disclosure is shut, so leaving it closed would block the
  // step on data that can never arrive.
  //
  // Keyed on the STRING, not the array: `settingsGaps` is rebuilt every
  // render, so an array dep would re-open the panel on every render and the
  // user could never collapse it again.
  useEffect(() => {
    if (settingsGapKey && !premiumRail) setAdvancedOpen(true);
  }, [settingsGapKey, premiumRail]);

  // TikTok settings must EXIST for every selected TikTok account — the server
  // 400s a target without them (it has no safe default; TikTok's content
  // sharing guidelines forbid one).
  useEffect(() => {
    setTiktokByAccount((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const a of tiktokSelected) {
        if (!next[a.id]) {
          next[a.id] = { ...DEFAULT_TIKTOK_SETTINGS };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [tiktokSelected]);

  // Fresh Boosted targets use the safe provider/account defaults without
  // opening Advanced. Explicit user choices remain keyed in these maps and
  // are never overwritten on rerender or when returning to the step.
  useEffect(() => {
    if (!premiumRail || batch) return;
    setSwelloDefaultsByAccount(previous => {
      const next = { ...previous };
      let changed = false;
      for (const account of selectedAccounts) {
        const eligible = account.platform === "TIKTOK" ? account.swelloTikTokDefaultsAvailable === true : account.platform === "YOUTUBE" ? account.swelloYouTubeDefaultsAvailable === true : false;
        if (eligible && !(account.id in next)) { next[account.id] = true; changed = true; }
      }
      return changed ? next : previous;
    });
  }, [batch, premiumRail, selectedAccounts]);

  // ─── Pre-flight errors ────────────────────────────────────────────────────

  /**
   * Toast a PRE-FLIGHT verdict at most once per state.
   *
   * The owner's screenshot is two identical error toasts stacked. The toast
   * layer appends unconditionally (lib/toast-context.tsx `addToast`), so
   * pressing a button that fails the same check twice queues the same
   * sentence twice. A pre-flight verdict is a pure function of state the user
   * has not changed, so the repeat carries no new information.
   *
   * Deliberately NOT applied to server or network errors below: those are a
   * fresh event every time, and swallowing the second one would make a retry
   * look like it did nothing.
   */
  const lastPreflightErrorRef = useRef<string | null>(null);
  const preflightError = useCallback(
    (message: string) => {
      if (lastPreflightErrorRef.current === message) return;
      lastPreflightErrorRef.current = message;
      toast.error(message);
    },
    [toast],
  );
  // Anything a pre-flight check reads changing makes the old verdict stale —
  // so the next failure is allowed to speak, even if it says the same words.
  // This is what keeps the guard above from being a permanent mute.
  useEffect(() => {
    lastPreflightErrorRef.current = null;
  }, [step, accountIds, scheduledAt, tiktokByAccount, youtubeByAccount]);

  // ─── Draft lifecycle ──────────────────────────────────────────────────────

  /**
   * Mint the draft row, once. Returns the id, or null after toasting.
   * Called lazily by the first action that needs a server-side post.
   */
  const ensureDraft = useCallback(async (): Promise<string | null> => {
    if (postId) return postId;
    if (draftingRef.current) return null;
    draftingRef.current = true;
    try {
      const res = await fetch("/api/posts/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(campaignId ? { campaignId } : {}),
      });
      if (!res.ok) {
        if (res.status === 410) {
          toast.error("Creating posts is temporarily disabled.");
        } else if (res.status === 429) {
          toast.error("Too many requests. Wait a moment and try again.");
        } else {
          const body = await safeJson<{ error?: string }>(res);
          const message = body?.error ?? "Couldn't start a new post.";
          // A plan/trial/accounts-gate refusal becomes a panel with a real
          // route; anything else keeps the toast it always had.
          const action = planRefusalAction(body);
          if (action) setPlanRefusal({ message, action });
          else toast.error(message);
        }
        return null;
      }
      const draft = await safeJson<{ id?: string }>(res);
      if (!draft?.id) {
        toast.error("Couldn't start a new post.");
        return null;
      }
      setPostId(draft.id);
      // The wall came down: whatever the last refusal was, this call proves it
      // no longer applies.
      setPlanRefusal(null);
      return draft.id;
    } catch {
      toast.error("Network error starting a new post.");
      return null;
    } finally {
      draftingRef.current = false;
    }
  }, [postId, campaignId, toast]);

  /**
   * ⛳ WHAT THE CREATOR TYPES SURVIVES CLOSING THE COMPOSER.
   *
   * Owner, 2026-08-31: *"As soon as a person enters the planning stage, once
   * they change anything, including the post name, caption, whatever, it should
   * be added to the post planner. It should save on there if they exit"*.
   *
   * ⚠️ NOTHING TYPED USED TO REACH THE SERVER UNTIL "Schedule it". `caption`
   * and `hashtags` were component state and the ONLY write that carried them
   * was `handleFinish`'s PATCH, six screens in. Close the composer on the
   * caption step and the text was gone — and because the lazily-minted row is
   * still `description: ""` / no video / no targets / NOT_STARTED, it was also
   * a textbook empty shell: dismissable by the planner's row X and then hidden
   * by `GET /api/posts` for good. No predicate could have saved that; there was
   * nothing on the row to recognise.
   *
   * `usePlannerServerDraft` is the planner slideout's OWN debounced autosaver
   * (lib/planner/draft-autosaver.ts) — diff-minimal, 500ms, and it flushes on
   * unmount, which is exactly "it should save on there if they exit". Reused
   * rather than reinvented so the composer and the slideout cannot drift.
   *
   * ⛔ SINGLE FLOWS ONLY. A batch has no row until `POST /api/posts/batch-plan`
   * mints them all at submit, so there is nothing to PATCH and an autosave
   * would have to invent one.
   */
  const { queueSave: queueDraftSave } = usePlannerServerDraft(postId, {
    enabled: !batch,
  });

  /**
   * ⚠️ THE MINT GATE IS NOT THE SAVE GATE, AND THAT IS THE WHOLE CARE HERE.
   *
   * Minting a row is what puts a line in someone's planner, so it may only ever
   * happen on something a HUMAN typed. Every other value on this screen is one
   * the app wrote for them and would litter the planner forever if it counted:
   *
   *   · `scheduledAt`  — defaults to now + 60 minutes (`localDatetimeIn`).
   *   · `accountIds`   — every eligible account starts SELECTED (opt-out).
   *   · `campaignId`   — auto-selected when the creator has exactly one.
   *   · `hashtags`     — SEEDED from the campaign's defaults by the effect
   *                      above, which is why the gate reads
   *                      `hashtagsTouchedRef` (set synchronously by the input's
   *                      own onChange) and not the value.
   *
   * That leaves the caption and typed hashtags, which are also the only two
   * fields this screen owns that exist nowhere but component state. A video, a
   * reference video and a clips hand-off all mint the row through their own
   * paths already and all leave a column behind that says so.
   *
   * Once the row EXISTS the save gate opens all the way: clearing a caption you
   * typed is itself a change, and a row that already exists cannot be littered
   * twice.
   */
  const draftHasTypedContent =
    caption.trim() !== "" || (hashtagsTouchedRef.current && hashtags.trim() !== "");

  useEffect(() => {
    if (batch || review) return;
    if (!postId) {
      // Nothing a human typed yet ⇒ no row. Opening the composer and closing it
      // must leave the planner exactly as it was.
      if (!draftHasTypedContent) return;
      // Mint it and stop: `postId` is a dependency, so the save runs on the
      // very next pass with the id in hand. Queuing here instead would race the
      // POST — `createDraftAutosaver.send()` drops its pending body when it
      // fires without an id.
      void ensureDraft();
      return;
    }
    queueDraftSave({
      description: caption,
      ...(hashtagsTouchedRef.current ? { hashtags: hashtags.trim() || null } : {}),
    });
  }, [
    batch,
    caption,
    hashtags,
    postId,
    draftHasTypedContent,
    ensureDraft,
    queueDraftSave,
    review,
  ]);

  /**
   * Campaign chosen. Re-seeds the account selection — but ONLY on a real
   * change.
   *
   * ⚠️ The radio calls this on every CLICK, including a click on the campaign
   * that is already selected, and there is a Back button into this step. So
   * "clicked" is not "changed". Re-seeding unconditionally meant:
   *
   *     pick campaign A -> untick TikTok on the platforms step ->
   *     Back -> click A again (it is already selected) -> TikTok is ticked
   *     again, silently -> the post publishes to TikTok.
   *
   * A deselected platform coming back on its own is the worst kind of bug in
   * this flow: it is invisible until the post is already live. Found by a
   * Codex review of the opt-out-by-default change.
   *
   * On a genuine switch the re-seed is still right — accounts belong to a
   * campaign, so carrying the old ids over would leave a foreign account
   * ticked, and the opt-out default says the new campaign arrives fully
   * selected rather than empty.
   */
  const handleCampaignChange = useCallback(
    (id: string) => {
      campaignSeedConsumed.current = true;
      if (id === campaignId) return;
      setCampaignId(id);
      const next = campaigns.find((c) => c.id === id);
      setAccountIds(
        eligibleAccounts(
          next ? next.connectedAccounts : [],
          railForCampaign(next),
        ).map((a) => a.id),
      );
    },
    [campaignId, campaigns, railForCampaign],
  );

  const resetAll = useCallback(() => {
    composerGenerationRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    editorAttemptBodyRef.current = null;
    editorContextRef.current = null;
    setPath(null);
    // All the way out, to Post-or-Plan. A reset is "start again", and landing
    // back on one-or-many would strand a creator who wanted the other path.
    setFork("root");
    setStep("campaign");
    setPostId(null);
    setPendingEditorPostId(null);
    setEditorRefusal(null);
    editSubmitKeyRef.current = null;
    setVideoId(null);
    setVideoName("");
    setVideoDurationSec(null);
    setCaption("");
    // Re-seed rather than blank: `campaignId` deliberately SURVIVES a reset
    // (creators post to the same campaign over and over), so the seeding
    // effect below cannot re-fire — its only dep is `campaign`, which did not
    // change. Blanking here is what used to make the SECOND post of a session
    // silently lose the campaign's default hashtags.
    setHashtags(campaign?.defaultHashtags?.trim() ?? "");
    hashtagsTouchedRef.current = false;
    // Fresh arrival, opt-out default: every eligible account of the (surviving)
    // campaign starts selected — see `eligibleAccounts`.
    setAccountIds(
      eligibleAccounts(campaign?.connectedAccounts ?? [], listRail).map(
        (a) => a.id,
      ),
    );
    setScheduledAt(localDatetimeIn(60));
    // These are per-post choices. A finished or abandoned draft must not make
    // its Normal rail or approval choice the defaults for the next post. A
    // deal whose Boosted posting is paused starts on Normal (owner 2026-10-19).
    setRail(campaign?.fulfilment === "BOOSTED" && campaign?.boostedPostingCovered === false ? "NORMAL" : "BOOSTED");
    approvalTouchedRef.current = false;
    setRequireApproval(newPostApproval);
    setReference(null);
    setUploadPct(0);
    setAdvancedOpen(false);
    // The staged ingredients belong to the request that was just sent (or to
    // the flow that was just abandoned) and must not leak into the next post.
    // NOT discarded from storage here: on the success path the server now owns
    // those objects, and blindly DELETEing them would destroy the ingredients
    // of a request that was accepted moments ago. The abandonment case is the
    // upload TTL sweep's job, exactly as it is for the /editing board.
    setAssets([]);
    setAssetsError(null);
    // Back to OFF. Asking an editor to cut a video is per-request consent (and
    // a per-request charge), so the second post of a session must not inherit
    // the first one's. The brief goes with it — one post's directions are
    // meaningless on the next.
    setAutoEdit(false);
    setEditorVideoCount(1);
    setEditorNotes("");
    setTiktokByAccount({});
    setYoutubeByAccount({});
    setInstagramByAccount({});
    setCountFor(null);
    setBatch(false);
    setQueue([]);
    setStaged([]);
    setBoard([]);
    // Back to ON, because that is the DEFAULT and not the last answer: a
    // creator who switched auto editing off for one batch is not switching it
    // off for every batch after it.
    setAutoEditing(true);
    setPickedEditorId(null);
    setCampaignByRef({});
    setCaptionByRef({});
    setHashtagsByRef({});
    setReferenceByRef({});
    setHandOffNoteByRef({});
    setPickerForRef(null);
    setTimesByRef({});
    setBatchSettingsByRef({});
    setSwelloDefaultsByAccount({});
    setSwelloSoundByAccount({});
    setFacebookByAccount({});
    setTrialReelByAccount({});
    setOutcomes(null);
    setBatchNotices({});
    // ⛳ A FRESH BATCH IS A FRESH IDENTITY. Every staged item is gone, so the
    // next batch's refs are new and could not collide with the old claims
    // anyway — but carrying a spent id forward would make "which run is this"
    // unanswerable from the row.
    batchRunIdRef.current = "";
  }, [campaign, listRail, newPostApproval]);

  // ─── Upload ───────────────────────────────────────────────────────────────

  const handleSavedVideo = useCallback((video: SavedVideo) => {
    setVideoId(video.id);
    setVideoName(video.filename);
    setVideoDurationSec(video.durationSec);
    setCaption((current) => current || video.filename.replace(/\.[^.]+$/, ""));
    void ensureDraft();
  }, [ensureDraft]);

  const handleFile = useCallback(
    async (file: File) => {
      setUploading(true);
      setUploadPct(0);
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      try {
        const { videoId: id } = await uploadVideoFile(file, {
          onProgress: setUploadPct,
          signal: controller.signal,
        });
        setVideoId(id);
        setVideoName(file.name);
        setVideoDurationSec(null);
        // Seed the caption from the filename when there's nothing better —
        // the same signal `derivePostTitle` falls back to, so the planner row
        // this becomes can never read "(untitled)".
        setCaption((prev) => prev || file.name.replace(/\.[^.]+$/, ""));
        void ensureDraft();
      } catch (err) {
        // A cancel is a user action, not a failure — never toast it as one.
        if (!isUploadCancelled(err)) {
          toast.error(
            err instanceof Error ? err.message : "Upload failed. Try again.",
          );
        }
      } finally {
        uploadAbortRef.current = null;
        setUploading(false);
      }
    },
    [ensureDraft, toast],
  );

  // ─── Batch: the POST path's queue of finished videos ──────────────────────

  const patchQueue = useCallback(
    (key: string, patch: Partial<BatchQueueItem>) =>
      setQueue((prev) =>
        prev.map((q) => (q.key === key ? { ...q, ...patch } : q)),
      ),
    [],
  );

  /**
   * ⛳ FILES FILL THE PLANNED VIDEOS, THEY DO NOT CREATE THEM.
   *
   * The `videos` step owns the list on BOTH paths now, so a Post file attaches
   * to a video that already exists — the same rule the Plan side uses for
   * clips, so one mental model covers both.
   *
   * ⚠️ EXTRA FILES STILL ADD VIDEOS, and that is deliberate. "Drop ten files,
   * get ten posts" is the whole ergonomics of a Post batch, and forcing ten
   * clicks on the previous step before ten drops would be a step tax with no
   * gain. Files past the last empty slot extend the list, exactly as the
   * retired finished-video tray did.
   */
  const addQueueFiles = useCallback(
    (files: readonly File[]) => {
      // The cap is the batch gate's own, so the queue can never build a batch
      // `evaluateBatchHandoff` would then refuse for a reason the creator
      // watched themselves create.
      const filled = new Set(queue.map((q) => q.key));
      const free = board.filter((v) => !filled.has(v.id)).map((v) => v.id);
      const room = MAX_MATERIAL_VIDEOS - queue.length;
      if (room <= 0) return;
      if (files.length > room) {
        toast.error(
          `One batch carries at most ${MAX_MATERIAL_VIDEOS} videos. The first ${room} went in.`,
        );
      }
      let board2 = board;
      const chosen = files.slice(0, room);
      for (let i = 0; i < chosen.length; i += 1) {
        const file = chosen[i]!;
        let key = free[i];
        if (!key) {
          const made = newMaterialVideo(board2);
          board2 = [...board2, made];
          key = made.id;
        }
        setQueue((prev) => [
          ...prev,
          {
            key,
            filename: file.name,
            sizeBytes: file.size,
            videoId: null,
            progress: 0,
            error: null,
            goesOut: null,
          },
        ]);
        // Fire and forget, deliberately: the creator carries on choosing files
        // while these run, and every outcome lands on the row it belongs to.
        void (async () => {
          try {
            const { videoId: id } = await uploadVideoFile(file, {
              onProgress: (pct) => patchQueue(key, { progress: pct }),
            });
            patchQueue(key, { videoId: id, progress: null, error: null });
          } catch (err) {
            patchQueue(key, {
              progress: null,
              error: isUploadCancelled(err)
                ? "Upload cancelled."
                : err instanceof Error
                  ? err.message
                  : "Upload failed. Take it out and try again.",
            });
          }
        })();
      }
      setBoard(board2);
    },
    [board, patchQueue, queue, toast],
  );

  const removeQueueItem = useCallback(
    (key: string) => setQueue((prev) => prev.filter((q) => q.key !== key)),
    [],
  );

  /**
   * ⛳ POINT THIS FILE AT THAT VIDEO — the fix for *"you cant assign it to the
   * video"* / *"it shouldnt go by order"* (owner, 2026-08-23).
   *
   * A queue item's `key` IS the board video it fills, so re-binding is a rename
   * of that key and nothing else has to move: the deal, the reference and the
   * time all belong to the VIDEO and stay exactly where they were. What changes
   * is which file lands on it.
   *
   * ⚠️ IT SWAPS. Two files may never claim one video — `batchVideos` looks a
   * video's file up by id, so the loser would become invisible while still
   * counting against the batch cap — and a displaced file must never be
   * silently binned. So the file already in the target takes this one's old
   * slot, which is always free by definition.
   */
  const assignQueueItem = useCallback(
    (key: string, videoId: string) =>
      setQueue((prev) => {
        if (key === videoId || !prev.some((q) => q.key === key)) return prev;
        return prev.map((q) =>
          q.key === key
            ? { ...q, key: videoId }
            : q.key === videoId
              ? { ...q, key }
              : q,
        );
      }),
    [],
  );

  // ─── Batch: the PLAN path's tray and board ────────────────────────────────

  const addStagedFiles = useCallback(
    (files: readonly File[]) => {
      const { staged: added, skipped } = stageBatchFiles(
        files,
        stagedKeyRef.current + 1,
      );
      stagedKeyRef.current += added.length;
      if (skipped.length > 0) {
        toast.error(
          skipped.length === 1
            ? `${skipped[0]} is not a clip, photo or sound file.`
            : `${skipped.length} files are not clips, photos or sound files.`,
        );
      }
      if (added.length > 0) setStaged((prev) => [...prev, ...added]);
    },
    [toast],
  );

  /** Take a file out of the tray AND out of whichever video held it — a group
   *  may never name a path the tray no longer has. */
  const removeStagedFile = useCallback((storagePath: string) => {
    setStaged((prev) => prev.filter((m) => m.storagePath !== storagePath));
    setBoard((prev) => dropMaterial(prev, storagePath));
  }, []);

  const assignStagedFile = useCallback(
    (storagePath: string, videoId: string | null) =>
      setBoard((prev) => assignMaterial(prev, storagePath, videoId)),
    [],
  );

  /**
   * One more planned video, from EITHER material step. The board is shared, so
   * a video added while sorting clips is the same video the finished step then
   * offers a slot for.
   */
  const addBoardVideo = useCallback(
    () => setBoard((prev) => [...prev, newMaterialVideo(prev)]),
    [],
  );

  /**
   * The material goes back to the pile, never in the bin: the creator can
   * re-file it in one press, and losing it to a mis-click is the worse
   * failure. `removeMaterialVideo` is where that rule lives.
   *
   * ⚠️ NEVER DOWN TO ZERO, and that is what keeps Continue unblocked. The
   * board is the batch, so an empty board is a batch of nothing — the exact
   * state the `videos` step exists to make impossible. The control is hidden
   * at one rather than letting it happen and then refusing the step: a gate
   * you can walk into is worse than a control you cannot press.
   *
   * ⛳ EVERYTHING THE VIDEO OWNED GOES WITH IT. Its UGC deal, its reference,
   * its scheduled time and its pinned-time flag are all keyed by this id, and
   * a downstream step renders one block per BOARD entry — so a leftover here
   * would be an orphan no screen could show and no creator could delete. Its
   * clips are returned to the pile rather than binned (`removeMaterialVideo`),
   * because losing footage to a mis-click is the worse failure.
   */
  const removeBoardVideo = useCallback(
    (videoId: string) =>
      setBoard((prev) => {
        if (prev.length <= 1) return prev;
        setCampaignByRef(({ [videoId]: _c, ...rest }) => rest);
        setCaptionByRef(({ [videoId]: _c2, ...rest }) => rest);
        setHashtagsByRef(({ [videoId]: _h, ...rest }) => rest);
        // ⛳ AND ITS FILE, on the Post path. A queue item keyed to a video that
        // no longer exists is an orphan: `batchItems` reads the board, so it
        // would render nowhere, be removable nowhere, and still count against
        // the batch cap. Its slot is gone, so the file goes with it.
        setQueue((qs) => qs.filter((q) => q.key !== videoId));
        setReferenceByRef(({ [videoId]: _r, ...rest }) => rest);
        setHandOffNoteByRef(({ [videoId]: _n, ...rest }) => rest);
        setTimesByRef(({ [videoId]: _t, ...rest }) => rest);
        setBatchSettingsByRef(({ [videoId]: _settings, ...rest }) => rest);
        return removeMaterialVideo(prev, videoId);
      }),
    [],
  );

  // ─── Batch: the run ───────────────────────────────────────────────────────

  /**
   * The batch, resolved into the items the run will walk, in board order.
   *
   * `ref` is the client's stable per-item key — the same one
   * `retryableHandoffRefs` hands back, so a retry re-runs the item it names and
   * never the one that happens to sit at that index now.
   */
  const batchLabels = useMemo(
    () => Object.fromEntries(batchItems.map((i) => [i.ref, i.label])),
    [batchItems],
  );

  /**
   * The body every batch row shares — the caption, the hashtags, the targets
   * and the per-platform settings the single flow collected on the very same
   * steps. One object, so a batch row and a single row are the same post.
   */
  /**
   * The body one batch row is PATCHed with.
   *
   * ⚠️ TAKES THE VIDEO'S REF, because three of these are no longer batch-wide.
   * Its campaign, the accounts that campaign allows, and the hashtags that
   * campaign defaults to are all per video now — see `campaignForRef`,
   * `accountsForRef` and `hashtagsForRef`. The caption and the per-platform
   * settings are still shared, which is what the caption and platforms steps
   * collect.
   *
   * A Post batch and a single post pass their own ref and get the same answer
   * they always did: with no override, `campaignForRef` is the chosen campaign
   * and `accountsForRef` is every account picked.
   */
  const batchCommonBody = useCallback(
    (ref: string): Record<string, unknown> => {
      const tags = hashtagsOf(ref);
      const body: Record<string, unknown> = {
        /**
         * ⛳ THE NAME BECOMES THE ROW'S TITLE WHEN THERE IS NO CAPTION.
         *
         * `ScheduledPost` has no title column and none is being added; the
         * planner's row title is `derivePostTitle`, whose first signal is
         * `description`. One caption is shared by the whole batch, so ten rows
         * with an empty caption would otherwise all read the same placeholder —
         * naming them would end at the composer's own screens.
         *
         * ⚠️ IT NEVER OVERWRITES A CAPTION THE CREATOR WROTE. This is the same
         * `caption || filename` rule the single Post path has used since the
         * uploader was written: fill the empty one, touch nothing else.
         */
        description: batch ? (captionOf(ref).trim() || nameFor(ref)) : caption,
        // ⚠️ OMITTED WHEN EMPTY, NEVER `null`. `POST /api/posts` types this
        // `z.string().optional()`, so a null is a 400 on every row of a batch
        // whose deal carries no default hashtags — a second reason the Post
        // batch could not create a post at all.
        ...(tags ? { hashtags: tags } : {}),
      };
      const cid = campaignForRef(ref);
      if (cid) body.campaignId = cid;
      if (batch) {
        const { accountIds: _accountIds, premiumRail: _premiumRail, ...platformBody } =
          serializeBatchPostSettings(resolvedBatchSettings(ref));
        Object.assign(body, platformBody);
        return body;
      }
      if (premiumRail) {
        const { accountIds: _ids, premiumRail: _rail, ...platformBody } = serializeBatchPostSettings(singleSettings);
        Object.assign(body, platformBody);
        return body;
      }
      // Settings only for the accounts THIS video actually publishes to. A
      // setting for an account the row never targets is at best ignored and at
      // worst a 400.
      const mine = new Set(accountsForRef(ref));
      const pick = <T,>(
        accounts: ReadonlyArray<ComposerAccount>,
        value: (id: string) => T,
      ) =>
        Object.fromEntries(
          accounts.filter((a) => mine.has(a.id)).map((a) => [a.id, value(a.id)]),
        );
      const tiktok = pick(tiktokSelected, (id) => tiktokByAccount[id]);
      if (Object.keys(tiktok).length > 0) body.tiktokSettings = tiktok;
      const youtube = pick(youtubeSelected, (id) => resolveYouTube(id));
      if (Object.keys(youtube).length > 0) body.youtubeSettings = youtube;
      const instagram = pick(
        instagramSelected,
        (id) => instagramByAccount[id] ?? DEFAULT_INSTAGRAM_SETTINGS,
      );
      if (Object.keys(instagram).length > 0) body.instagramSettings = instagram;
      return body;
    },
    [
      accountsForRef,
      batch,
      resolvedBatchSettings,
      premiumRail,
      singleSettings,
      campaignForRef,
      caption,
      captionOf,
      hashtagsOf,
      nameFor,
      instagramByAccount,
      instagramSelected,
      resolveYouTube,
      tiktokByAccount,
      tiktokSelected,
      youtubeSelected,
    ],
  );

  /**
   * ONE finished video → ONE post, in ONE atomic request.
   *
   * `POST /api/posts` writes the row, its targets and its publish job together,
   * so a failure here commits NOTHING and `ROW_FAILED` is the honest code: a
   * retry cannot duplicate anything. That is why this path does not use the
   * draft-then-PATCH sequence the Plan batch below has to use.
   */
  /**
   * Attach the reference the creator picked on the reference step, to the row
   * that now exists.
   *
   * ⛳ SHARED BY BOTH BATCH PATHS. It used to live inline inside `runPlanItem`
   * only, so a POST batch silently discarded every per-video reference pick:
   * the picker showed the reference's title, the creator pressed Schedule, and
   * nothing was ever written. `runPostItem` now calls the same code.
   *
   * ⚠️ MUST RUN BEFORE THE CAPTION PATCH. Attaching a reference auto-fills an
   * empty script and caption from it; running it afterwards would either lose
   * the creator's caption or be silently dropped.
   *
   * Returns a sentence when the attach failed and `null` when it did not. A
   * failure is CARRIED, never thrown: the row is already committed, so aborting
   * here would skip the caption, the accounts and the hand-off for a video
   * whose only problem is its reference.
   */
  const attachPendingReference = useCallback(
    async (postId: string, ref: string): Promise<string | null> => {
      const wanted = referenceByRef[ref];
      if (!wanted) return null;
      try {
        const res =
          wanted.kind === "catalogue"
            ? await fetch(`/api/posts/${postId}/reference-video`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  type: wanted.type,
                  referenceVideoId: wanted.referenceVideoId,
                }),
              })
            : await fetch(`/api/posts/${postId}/reference-video/from-url`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url: wanted.url }),
              });
        if (res.ok) return null;
        const body = await safeJson<{ error?: unknown }>(res);
        return res.status === 403
          ? "This one was planned, but reference videos are a Pro feature so its reference did not attach."
          : typeof body?.error === "string"
            ? body.error
            : "This one was planned but its reference did not attach. Open it to add it.";
      } catch {
        return "This one was planned but its reference did not attach. Open it to add it.";
      }
    },
    [referenceByRef],
  );

  const runPostItem = useCallback(
    async (
      item: { readonly ref: string; readonly videoId: string | null },
      at: Date,
    ): Promise<BatchHandoffOutcome> => {
      const fail = (
        code: BatchHandoffFailureCode,
        message: string,
        phase: "upload" | "post" = "post",
      ): BatchHandoffOutcome => ({
        ref: item.ref,
        status: "failed",
        phase,
        code,
        message,
      });
      if (!item.videoId) {
        return fail("UPLOAD_FAILED", "This video did not upload.", "upload");
      }
      try {
        const res = await fetch("/api/posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...batchCommonBody(item.ref),
            ...serializeBatchPostSettings(resolvedBatchSettings(item.ref)),
            videoId: item.videoId,
            scheduledAt: at.toISOString(),
            // Undefined (omitted) until the row or Settings decides; the
            // server then applies the creator's stored default.
            creatorRequireApproval:
              resolvedBatchSettings(item.ref).creatorRequireApproval ?? requireApprovalDefault ?? undefined,
          }),
        });
        if (res.ok) {
          // One real post per item, so one real `PREMIUM_POST` debit per item
          // on a boosted deal — a batch charges what N single posts charge.
          notifyCreditsChanged();
          const created = await safeJson<{ id?: string }>(res);
          const postId = created?.id ?? "";
          // B8: a held, refused, blocked or unconfirmed Boosted save is never
          // reported on its row as a plain success.
          const notice = boostedSaveNotice(res.status, created, "");
          setBatchNotices(prev => ({ ...prev, [item.ref]: notice }));
          // The reference was picked before any row existed, so it attaches
          // here — the same replay the Plan path does. A failure is carried on
          // the row, never returned as `failed`: the post is committed, and a
          // retry would mint a second one.
          const referenceFailure = postId
            ? await attachPendingReference(postId, item.ref)
            : null;
          return {
            ref: item.ref,
            status: "created",
            postId,
            ...(referenceFailure ? { handoffFailure: referenceFailure } : {}),
          };
        }
        const body = await safeJson<{ error?: unknown; code?: unknown }>(res);
        // A 400 answers with `fieldErrors`, an OBJECT — never render it as a
        // sentence.
        const message =
          typeof body?.error === "string"
            ? body.error
            : "Ripple could not create this post.";
        if (res.status === 429) return fail("RATE_LIMITED", message);
        if (res.status === 403) return fail("DAY_CAP_REACHED", message);
        // ⛳ POSTING_PAUSED ANSWERS **503**, AND IT ANSWERS IT AFTER THE ROW,
        // ITS TARGETS AND ITS BATCH CLAIM HAVE ALL COMMITTED
        // (app/api/posts/route.ts ~:955 — deliberate, so the creator keeps
        // their work; lib/posting/maintenance.ts POSTING_PAUSED_STATUS = 503).
        //
        // This branch used to read `res.status === 410`. Nothing in the app
        // answers 410, so it was dead and every paused create fell through to
        // the `>= 500` line below and was reported as `ROW_FAILED` — whose
        // contract is the OPPOSITE of the truth ("no row exists"). Ten paused
        // creates read "None were created: all 10 failed" while ten SCHEDULED
        // rows sat in the planner waiting for the switch to clear, and
        // `ROW_FAILED` is in `RETRYABLE_HANDOFF_FAILURE_CODES`, so the retry
        // button offered to mint them again.
        //
        // Matched on the STATUS **and** the code, so an infrastructure 503
        // (an edge/gateway refusal that never reached the route, and so
        // committed nothing) still classifies as `ROW_FAILED`.
        if (
          res.status === 503 &&
          typeof body?.code === "string" &&
          body.code === "POSTING_PAUSED"
        ) {
          return fail("UNKNOWN_COMMIT", message);
        }
        // Kept as belt-and-braces for any future refusal that answers 410 Gone
        // after committing: same state, same code.
        if (res.status === 410) return fail("UNKNOWN_COMMIT", message);
        if (res.status >= 500) return fail("ROW_FAILED", message);
        return fail("REFUSED", message);
      } catch {
        return fail(
          "UNKNOWN_COMMIT",
          "The network dropped after this one went out. Check your planner before sending it again.",
        );
      }
    },
    [attachPendingReference, batchCommonBody, requireApproval, resolvedBatchSettings],
  );

  /**
   * ONE board video → ONE planner row, its material, and (when this batch ends
   * at an editor) the hand-off.
   *
   * ⚠️ THE ROW EXISTS FROM THE MOMENT THE DRAFT LANDS, and from there this
   * function NEVER returns `failed` again. `ROW_FAILED` asserts "no row
   * exists"; returning it after the draft committed would put the item in the
   * retryable set and mint a SECOND row for the same clips. Everything after
   * that point is reported as `created` with the sentence that says what did
   * not happen.
   */
  const runPlanItem = useCallback(
    async (
      item: {
        readonly ref: string;
        readonly files: readonly File[];
      },
      at: Date,
    ): Promise<BatchHandoffOutcome> => {
      /**
       * ⚠️ NO "SOURCE FIRST" PHASE ANY MORE — removed 2026-08-23 with the
       * finished-video step. A Plan row never carries a finished cut now
       * (*"this shouldnt be on planning flow otherwise the creator would just
       * choose posting flow"*), so there is nothing to upload before the row
       * exists and the first thing that happens is the claim.
       */
      let id: string;
      try {
        /**
         * ⛳ THE ROW IS MINTED BY THE ROUTE THAT CARRIES THE CLAIM.
         *
         * `POST /api/posts/draft` makes a row every time it is asked. At a
         * batch of fifty the normal failure is a slow request the creator
         * presses through, or a connection that drops mid-flight, and either
         * one would leave them deleting duplicate planner rows by hand.
         *
         * `POST /api/posts/batch-plan` writes the row and its
         * `(userId, flow, batchRunId, ref)` claim in ONE transaction, so a
         * second submission of the same item hands back the ORIGINAL row
         * instead of minting a second. That is the retired third card's
         * behaviour, kept.
         *
         * ⚠️ ONE ITEM PER REQUEST, DELIBERATELY. The route takes up to fifty,
         * but this loop reports and retries per item, and a single-item call
         * keeps that shape while gaining the claim — one engine, not two.
         * `batchRunId` is minted once and never changes, which is the whole
         * point: it is what a retry is recognised by.
         */
        const res = await fetch("/api/posts/batch-plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            batchRunId:
              batchRunIdRef.current ||
              (batchRunIdRef.current = newBatchRunId()),
            items: [
              {
                ref: item.ref,
                scheduledAt: at.toISOString(),
                premiumRail:
                  resolvedBatchSettings(item.ref).rail === "BOOSTED",
                // ⚠️ THIS VIDEO'S OWN CAMPAIGN, not the batch default. Owner:
                // *"for vdieos I can also choose different campaigns for
                // different videos"*. Sent PER ITEM, which is what
                // `itemSchema.campaignId` already exists for, and stamped at
                // creation so the row is scoped from the moment it exists —
                // the batch-level field would apply one campaign to all of
                // them.
                ...(campaignForRef(item.ref)
                  ? { campaignId: campaignForRef(item.ref) }
                  : {}),
              },
            ],
          }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: unknown }>(res);
          const message =
            typeof body?.error === "string"
              ? body.error
              : "Ripple could not start this one.";
          return {
            ref: item.ref,
            status: "failed",
            phase: "post",
            code:
              res.status === 429
                ? "RATE_LIMITED"
                : res.status >= 500
                  ? "ROW_FAILED"
                  : "REFUSED",
            message,
          };
        }
        // ⚠️ THE OUTCOME FOR THIS ITEM'S OWN `ref`, never `outcomes[0]`. The
        // route answers one outcome per submitted item in the submitted order,
        // and this request submits exactly one — but reading it by ref is the
        // shape that stays correct if it ever submits more.
        // `POST /api/posts/batch-plan` can raise a real `EditRequest` per item
        // (its route.ts ~:254), which debits 4 `EDIT` credits.
        notifyCreditsChanged();
        const planned = await safeJson<{
          outcomes?: { ref: string; postId?: string }[];
        }>(res);
        const postId = planned?.outcomes?.find((o) => o.ref === item.ref)
          ?.postId;
        if (!postId) {
          return {
            ref: item.ref,
            status: "failed",
            phase: "post",
            code: "ROW_FAILED",
            message: "Ripple could not start this one.",
          };
        }
        id = postId;
      } catch {
        return {
          ref: item.ref,
          status: "failed",
          phase: "post",
          code: "UNKNOWN_COMMIT",
          message:
            "The network dropped while starting this one. Check your planner before sending it again.",
        };
      }

      // ── The row is committed. `created` from here on, always. ─────────────
      const landed = (handoffFailure?: string): BatchHandoffOutcome => ({
        ref: item.ref,
        status: "created",
        postId: id,
        ...(handoffFailure ? { handoffFailure } : {}),
      });
      /** The row landed and there was nothing to send after it. */
      const plannedOnly = (): BatchHandoffOutcome => ({
        ref: item.ref,
        status: "created",
        postId: id,
        handoffSkipped: true,
      });

      /**
       * ⛳ THE REFERENCE, REPLAYED AGAINST THE ROW THAT NOW EXISTS.
       *
       * It was chosen on the reference step before any row existed (see
       * `PendingReference`), so the attach happens here, through the SAME two
       * routes the single flow's picker uses. Nothing new server-side.
       *
       * ⚠️ BEFORE THE CAPTION PATCH, DELIBERATELY. Attaching a reference
       * auto-fills an empty script and caption from it; running it after would
       * either lose the creator's caption or be silently dropped.
       *
       * ⚠️ A FAILURE HERE IS CARRIED, NOT RETURNED. The row is already
       * committed, and returning early would skip the caption, the accounts and
       * the hand-off for a video whose only problem is its reference.
       */
      const softFailure = await attachPendingReference(id, item.ref);

      /**
       * ⚠️ AN UPLOAD FAILURE IS CARRIED, NEVER RETURNED — the same contract the
       * reference above already runs under, and for the same reason.
       *
       * Returning here USED TO SKIP THE CAPTION PATCH BELOW. The creator typed
       * a caption, one clip failed, and their text was destroyed — with nothing
       * on screen naming it, because the message they got was about the upload.
       * The row is already committed and cannot be rolled back from here (see
       * this function's header), and the caption is the only part of the item
       * that exists nowhere but this component's state, so it is SAVED and the
       * upload failure is reported as a sentence.
       *
       * The loop still STOPS at the first failure: the usual cause is a cap
       * refusal or a dead connection, both of which apply to every file behind
       * it (the same reasoning as ClipsHandoffPanel's `break`), and a video
       * with a missing clip is incomplete however many of the rest landed.
       */
      let uploadFailure: string | null = null;
      for (const file of item.files) {
        try {
          await uploadEditAssetFile(id, file);
        } catch {
          uploadFailure = `${file.name} did not upload, so this one was not sent. Open the video to add it.`;
          break;
        }
      }

      try {
        const rowSettings = resolvedBatchSettings(item.ref);
        const res = await fetch(`/api/posts/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...batchCommonBody(item.ref),
            // ⛳ NO `videoId` HERE. The finished-video branch sends it to
            // `batch-plan` above, so the row carries its cut from the moment it
            // exists and a PATCH that fails cannot lose it. This request is the
            // caption and the accounts only, and it is safe to re-run.
            //
            // ⚠️ OMITTED WHEN EMPTY, NOT SENT AS `[]`. `PATCH /api/posts/[id]`
            // types this `.array().min(1).optional()`: absent means "leave this
            // row's destinations alone", and an EMPTY array is a 400. The
            // platforms step is optional in a batch, so every batch planned
            // with no accounts used to create its rows and then report
            // "the row was created but its caption and accounts did not save"
            // on every single one — including the hashtags, and the hand-off
            // after it, which never ran.
            // ⚠️ NARROWED TO THIS VIDEO'S CAMPAIGN. The platforms step offers
            // the union across the batch's campaigns, because with per-video
            // campaigns there is no single account set; `accountsForRef` is
            // what keeps that offer honest, so a video on campaign A is never
            // aimed at an account only campaign B owns.
            ...(rowSettings.selectedAccountIds.length > 0
              ? { postToAccountIds: rowSettings.selectedAccountIds }
              : {}),
            premiumRail: rowSettings.rail === "BOOSTED",
            scheduledAt: at.toISOString(),
          }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: unknown }>(res);
          return landed(
            typeof body?.error === "string"
              ? body.error
              : "This one was planned but its caption and accounts did not save. Open it to finish.",
          );
        }
      } catch {
        return landed(
          "This one was planned but its caption and accounts did not save. Open it to finish.",
        );
      }

      // ⛳ NO EDITOR, NO HAND-OFF — the standing rule. And no hand-off when the
      // creator switched auto editing OFF, which is the whole meaning of that
      // toggle: the clips above ARE already uploaded and attached to this
      // planned video, and only this last request is skipped.
      // ⛳ NO HAND-OFF ON INCOMPLETE MATERIAL. This is what the old early
      // return was really protecting, kept — an editor must never be sent a
      // video whose clips are missing. The upload sentence wins over the
      // reference one: a video that was not sent is the bigger fact.
      if (uploadFailure) return landed(uploadFailure);
      if (!batchHandsOff) return landed(softFailure ?? undefined);
      /**
       * ⛳ NO CLIPS, NO HAND-OFF. Since the material step became optional a
       * board video may hold nothing, and `PATCH { footageAction: "HAND_OFF" }`
       * refuses an empty row with a 409 ("Upload your clips before sending them
       * to your editor.") — correctly. Asking anyway turned every planning row
       * in a hand-off batch into a red line on the results screen.
       *
       * Per ITEM, not per batch: a board with clips in some videos and not
       * others sends the ones that have them and plans the rest.
       */
      if (item.files.length === 0) {
        return softFailure ? landed(softFailure) : plannedOnly();
      }

      try {
        const res = await fetch(`/api/posts/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            footageAction: "HAND_OFF",
            // ⚠️ THE EDITOR THE CREATOR PICKED, not the server's default. The
            // server re-checks it against the EditorAssignment row and
            // notifies ONLY them. Omitted when there is nothing to name.
            ...(editorId ? { handOffEditorUserId: editorId } : {}),
            ...(handOffNoteByRef[item.ref]?.trim()
              ? { handOffNotes: handOffNoteByRef[item.ref].trim() }
              : {}),
          }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: unknown }>(res);
          return landed(
            typeof body?.error === "string"
              ? body.error
              : "This one was planned but it did not reach your editor. Send it from the video.",
          );
        }
      } catch {
        return landed(
          "This one was planned but it did not reach your editor. Send it from the video.",
        );
      }
      return landed(softFailure ?? undefined);
    },
    [
      batchCommonBody,
      batchHandsOff,
      campaignForRef,
      editorId,
      handOffNoteByRef,
      referenceByRef,
      resolvedBatchSettings,
    ],
  );

  /**
   * Run the batch, or just the refs a retry named.
   *
   * ⛳ NOTHING IS CREATED WHILE A REFUSAL IS SET — that check happens on
   * the step that holds the files, so the whole batch is refused as ONE thing
   * before this function can be reached. What CAN happen here is a partial
   * success, which is why every item gets its own outcome instead of one toast.
   */
  const runBatch = useCallback(
    async (only?: readonly string[]) => {
      if (submittingRef.current) return;
      const pending = only ? batchItems.filter(item => only.includes(item.ref)) : batchItems;
      for (const item of pending) {
        const settings = resolvedBatchSettings(item.ref);
        const gap = batchPlatformGaps(settings)[0];
        if ((path === "post" && settings.selectedAccountIds.length === 0) || gap) {
          setStep("platforms");
          setAdvancedOpen(true);
          toast.error(gap ? platformGapMessage(gap) : `Pick at least one account for ${item.label}.`);
          return;
        }
      }
      submittingRef.current = true;
      setRunning(true);
      try {
        const items = only
          ? batchItems.filter((i) => only.includes(i.ref))
          : batchItems;
        const results: BatchHandoffOutcome[] = [];
        for (const item of items) {
          /**
           * ⛳ THE TIME ON THE VIDEO'S OWN BLOCK, not a rule re-derived here.
           *
           * Every planned video carries its own date and time on the schedule
           * step, filled from the start time and the gap and then editable one
           * by one. Re-computing `start + slot * gap` at submit would throw
           * away every time the creator set by hand, on the one press that
           * commits them.
           *
           * The slot fallback stays for the case the map has no entry — a
           * retry of a batch whose state was rebuilt, say. It is keyed to the
           * item's place in the BATCH, never its place in this run: a retry of
           * item 4 must land on slot 4's time, not on the start time.
           */
          const chosen = new Date(timesByRef[item.ref] ?? "").getTime();
          const at = new Date(chosen);
          results.push(
            path === "post"
              ? await runPostItem(item, at)
              : await runPlanItem(item, at),
          );
        }
        setOutcomes((prev) =>
          prev
            ? prev.map((o) => results.find((r) => r.ref === o.ref) ?? o)
            : results,
        );
        // ⚠️ `onCreated` is NOT called here. On /posts/create it switches to
        // the Planner tab, which would unmount this composer and take the
        // results with it — the one screen that says which of the ten landed.
        // The results screen's Done button calls it.
      } finally {
        submittingRef.current = false;
        setRunning(false);
      }
    },
    [batchItems, path, runPlanItem, runPostItem, timesByRef, resolvedBatchSettings, toast],
  );

  // ─── Plan-path ingredients (owner, 2026-08-03) ────────────────────────────

  /**
   * Fetch the editing gate ONCE, lazily. Called when the assets step mounts.
   *
   * `gateFetchedRef` (not the state) is the lock — two renders in the same tick
   * both see `editGate === null` and would both fetch.
   */
  const loadEditGate = useCallback(async (force = false) => {
    if (gateFetchedRef.current && !force) return;
    const generation = composerGenerationRef.current;
    gateFetchedRef.current = true;
    try {
      const res = await fetch("/api/editing/requests", { cache: "no-store" });
      if (!res.ok) return;
      const body = await safeJson<{ gate?: EditRequestGateDto }>(res);
      if (body?.gate && generation === composerGenerationRef.current) setEditGate(body.gate);
    } catch {
      // Silent. A missing gate leaves the step in its loading shape, which
      // offers nothing and blocks nothing — the Plan flow stays walkable.
    }
  }, []);

  /**
   * Stage files for the editor.
   *
   * THE SAME TWO-PHASE HANDSHAKE THE MARKETPLACE HAS ALWAYS USED (it was the
   * /editing board's; since 2026-08-08 it is also the planner row slideout's,
   * via lib/editor/ingredient-upload-client.ts), and deliberately not a second
   * upload path: presign (server-derived key, byte length bound INTO the
   * signature) → PUT straight to storage → keep only the returned
   * `storagePath`. The browser never names a key and never influences the
   * `kind`, `contentType`, `sizeBytes` or `filename` that eventually reach the
   * database — those are re-derived from the stored object at submit time.
   *
   * Files are uploaded ONE AT A TIME on purpose: `existingCount`/`existingBytes`
   * are how the presign route applies the per-request caps, and a parallel
   * fan-out would send the same stale totals with every call and sail past both.
   */
  const handleAssetFiles = useCallback(
    async (files: FileList) => {
      setAssetsError(null);
      setAssetsUploading(true);
      // Read from a local running copy rather than `assets`: the state updates
      // below are async, so a second file in the same batch would otherwise be
      // presigned against the totals from before the first one.
      let staged = [...assets];
      try {
        for (const file of Array.from(files)) {
          if (staged.length >= MAX_INGREDIENTS_PER_REQUEST) {
            setAssetsError(
              `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} files.`,
            );
            break;
          }
          const presign = await fetch("/api/editing/requests/upload-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename: file.name,
              contentType: file.type,
              sizeBytes: file.size,
              existingCount: staged.length,
              existingBytes: staged.reduce((n, a) => n + a.sizeBytes, 0),
            }),
          });
          const target = await safeJson<{
            uploadUrl?: string;
            storagePath?: string;
            filename?: string;
            kind?: StagedIngredient["kind"];
            contentType?: string;
            error?: string;
          }>(presign);
          if (!presign.ok || !target?.uploadUrl || !target.storagePath) {
            // The route's `error` is already user-facing copy (unsupported
            // type, too large, too many, plan not eligible).
            setAssetsError(target?.error ?? "That file couldn't be uploaded.");
            break;
          }
          const put = await fetch(target.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": target.contentType ?? file.type },
            body: file,
          });
          if (!put.ok) {
            setAssetsError("That upload didn't finish. Try again.");
            break;
          }
          staged = [
            ...staged,
            {
              storagePath: target.storagePath,
              filename: target.filename ?? file.name,
              kind: target.kind ?? "VIDEO",
              sizeBytes: file.size,
            },
          ];
          setAssets(staged);
        }
      } catch {
        setAssetsError("Network error while uploading. Try again.");
      } finally {
        setAssetsUploading(false);
      }
    },
    [assets],
  );

  /**
   * Take a staged file back out.
   *
   * The bytes are DISCARDED AT THE MOMENT OF ABANDONMENT rather than left for
   * the TTL sweep — same reasoning as the /editing board. The DELETE re-asserts
   * ownership per key server-side, so this cannot become an
   * arbitrary-object-deletion primitive.
   */
  const handleAssetRemove = useCallback((storagePath: string) => {
    setAssets((prev) => prev.filter((a) => a.storagePath !== storagePath));
    setAssetsError(null);
    void fetch("/api/editing/requests/upload-url", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePaths: [storagePath] }),
    }).catch(() => undefined);
  }, []);

  /**
   * ⛳ THE WAY OUT OF THE COMPOSER'S CREDIT WALL.
   *
   * When `assetsStepRefusal` reports MONTHLY_EDIT_LIMIT the whole assets step
   * collapses to the refusal panel — no toggle, no uploader — so before this
   * the creator had nothing to act on and only the sidebar to discover. It was
   * the last unlinked credit wall in the product.
   *
   * ⚠️ `startCreditTopup`, NOT A `/credits` LINK. It preflights
   * `GET /api/credits/packs` and REFUSES to navigate when nothing is sellable
   * (no Stripe price configured) or the plan is not credit-metered — walking
   * someone to a page that can only say no is the dead end that module exists
   * to delete. The error is returned, never thrown, so it lands on the toast
   * this flow already has.
   *
   * `"create"` is the origin TOKEN — not a path. Nothing here or on the server
   * accepts a caller-supplied URL, so no caller can steer the redirect.
   */
  const handleBuyCredits = useCallback(async () => {
    const res = await startCreditTopup("create");
    if (!res.ok) toast.error(res.error);
  }, [toast]);

  // Fetch the editing gate the first time the assets step is reached — never
  // on mount. Most composer sessions are the Post path and never touch this.
  // `loadEditGate` is itself idempotent (a ref lock), so a re-render of the
  // same step cannot re-fetch.
  useEffect(() => {
    // ⬅️ The step id is "clips" (lib/planner/composer-steps.ts); "assets" was
    // its V2 name. The COMPONENT keeps its name — only the id was renamed.
    if (step === "clips") void loadEditGate();
  }, [step, loadEditGate]);

  // ─── Reference picker ─────────────────────────────────────────────────────

  const openPicker = useCallback(async () => {
    // InspirationPickerPanel requires a non-null postId — it PATCHes the
    // attach itself. So the draft has to exist before it can open.
    const id = await ensureDraft();
    if (!id) return;
    setPickerOpen(true);
  }, [ensureDraft]);

  // ─── Finish ───────────────────────────────────────────────────────────────

  /**
   * Send the staged ingredients to the editor pool, tied to `scheduledPostId`.
   *
   * ═══ IT REUSES `POST /api/editing/requests`. NO SECOND CREATE PATH. ══════
   * The plan gate, the shared readiness predicate, the `HeadObject`
   * re-verification of every uploaded object, the atomic 4-credit charge, and
   * the refuse-and-discard cleanup all live behind that one endpoint. A
   * composer-specific endpoint would have had to reproduce five things whose
   * entire value is that there is one of each.
   *
   * ═══ IT NEVER FAILS THE POST ═════════════════════════════════════════════
   * By the time this runs the planner row is committed and the creator's post
   * IS planned. A refused request (out of credits, plan lapsed between the gate
   * fetch and now, an object that vanished) therefore returns a note for the
   * success toast rather than throwing: losing the ingredients is a real
   * disappointment, losing the post they just spent five screens on would be a
   * bug. The server discards the abandoned objects on its own refusal path.
   *
   * Returns a sentence to append to the success toast — "" when there is
   * nothing extra to say.
   */
  const sendToEditor = useCallback(
    async (scheduledPostId: string): Promise<boolean> => {
      const generation = composerGenerationRef.current;
      const source = editorContextRef.current ?? { campaignId, reference };
      const referenceVideoId = source.reference?.referenceVideoId?.trim();
      if (!referenceVideoId) {
        // Q12.3: the reference video is REQUIRED, and it is NOT NULL in the
        // database — a request without one cannot be persisted at all. The
        // assets step says so before any file is accepted; this is the
        // belt-and-braces for a reference cleared after uploading.
        setEditorRefusal(editorSubmitRefusal({ error: "Choose a reference video before retrying the editing request." }));
        return false;
      }
      try {
        if (!editSubmitKeyRef.current) {
          editSubmitKeyRef.current = crypto.randomUUID();
        }
        if (!editorAttemptBodyRef.current) editorAttemptBodyRef.current = JSON.stringify({
            referenceVideoId,
            referenceVideoType: source.reference?.type ?? null,
            referenceVideoSnapshot: source.reference?.snapshot ?? null,
            campaignId: source.campaignId || null,
            caption: caption || null,
            // The creator's directions (owner, 2026-08-08). Trimmed to null so
            // an untouched textarea does not store an empty string the editor
            // board would then render as a blank note block.
            notes: editorNotes.trim() || null,
            storagePaths: assets.map((a) => a.storagePath),
            // The link that makes this request belong to the post just
            // created, rather than minting a second planner row when the edit
            // comes back. Re-proven against the session user server-side.
            scheduledPostId,
            // OFF unless the creator ticked the box on the assets step.
            autoEdit,
            videoCount: editorVideoCount,
            clientKey: editSubmitKeyRef.current,
          });
        const res = await fetch("/api/editing/requests", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: editorAttemptBodyRef.current,
        });
        if (generation !== composerGenerationRef.current) { if (res.ok) notifyCreditsChanged(); return false; }
        if (!res.ok) {
          const refusal = editorSubmitRefusal(await safeJson(res));
          if (generation !== composerGenerationRef.current) return false;
          setEditorRefusal(refusal);
          if (refusal.buyCredits) {
            // This is a read invalidation, not a claim that this refused request spent credits.
            notifyCreditsChanged();
            void loadEditGate(true);
          }
          if (refusal.discarded || refusal.invalidFiles) {
            const discarded = new Set<string>(JSON.parse(editorAttemptBodyRef.current!).storagePaths);
            setAssets((current) => current.filter((asset) => !discarded.has(asset.storagePath)));
            editSubmitKeyRef.current = null;
            editorAttemptBodyRef.current = null;
            setStep("clips");
          }
          return false;
        }
        // ONE sentence now, not two. The old pair said "queued for an
        // automatic first pass" vs "your editor cuts it by hand" — which, in
        // the owner's vocabulary, described the SAME thing in opposite words.
        // Reaching this line at all means the toggle was on.
        editSubmitKeyRef.current = null;
        editorAttemptBodyRef.current = null;
        // 4 `EDIT` credits, charged inside `createEditRequest`'s transaction.
        notifyCreditsChanged();
        setEditorRefusal(null);
        return true;
      } catch {
        if (generation === composerGenerationRef.current) setEditorRefusal(editorSubmitRefusal(null));
        return false;
      }
    },
    [assets, autoEdit, editorVideoCount, campaignId, caption, editorNotes, reference, loadEditGate],
  );

  const handleFinish = useCallback(async () => {
    if (submittingRef.current) return;
    const generation = composerGenerationRef.current;

    // The planner write already committed. Recovery must not schedule or debit it again.
    if (pendingEditorPostId) {
      if (!assets.length || !autoEdit) return;
      submittingRef.current = true;
      setSubmitting(true);
      try {
        if (await sendToEditor(pendingEditorPostId)) {
          setPendingEditorPostId(null);
          toast.success("Your material is with the editors.");
          resetAll();
          onCreated();
        }
      } finally { if (generation === composerGenerationRef.current) { submittingRef.current = false; setSubmitting(false); } }
      return;
    }

    // BELT AND BRACES. `canAdvance("platforms", …)` should make both of these
    // unreachable — they are re-checked because a client-side gate is not a
    // proof, and because the server 400s either way. What changed is the
    // RECOVERY: the controls they name live on the platforms step, so this
    // sends the user back to that step instead of opening a disclosure on a
    // screen they left three clicks ago. A late failure that strands someone
    // is the bug being fixed here; leaving a second copy of it would be
    // pointless.
    if (accountIds.length === 0) {
      setStep("platforms");
      // ⛳ SAME SENTENCE AS THE SLIDE-OUT, from the same helper — and it says
      // which rail is empty rather than asking for a pick that cannot be made.
      // The server refuses regardless (`accountIds` is `.min(1)` in
      // app/api/posts/route.ts's `createSchema`); this is the advice.
      preflightError(
        noAccountsSelectedNotice({
          rail: listRail,
          railEmpty: availableAccounts.length === 0,
        }),
      );
      return;
    }
    if (exceedsTikTokDuration || needsTikTokPreview) {
      setStep("platforms");
      setAdvancedOpen(true);
      return;
    }
    const gap = settingsGaps[0];
    if (gap) {
      setStep("platforms");
      setAdvancedOpen(true);
      preflightError(platformGapMessage(gap));
      return;
    }
    // The date control IS on this step, so this one stays put.
    // Keep the connector's exact instant until the user edits the local time.
    // Re-parsing a displayed time can pick the wrong side of the DST overlap.
    const when = new Date(review && !scheduledTouchedRef.current ? review.scheduledAt : scheduledAt);
    if (Number.isNaN(when.getTime()) || when <= new Date()) {
      preflightError("Pick a schedule time in the future.");
      return;
    }
    // The boosted floor, said BEFORE the request rather than after it. The
    // server enforces the same rule from the same constant — this only spares
    // the creator a round trip, it is not the enforcement.
    if (leadTimeWarning) {
      preflightError(leadTimeWarning);
      return;
    }
    // Boosted posting is paused on this deal by the plan (owner 2026-10-19).
    // The server refuses it with the same sentence; this spares the round trip.
    if (boostedUncovered) {
      preflightError(boostedDealUncoveredMessage(uncoveredReason));
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const id = review ? null : await ensureDraft();
      if ((!id && !review) || generation !== composerGenerationRef.current) return;

      const body: Record<string, unknown> = {
        description: caption,
        hashtags: hashtags.trim() ? hashtags.trim() : null,
        postToAccountIds: accountIds,
        scheduledAt: when.toISOString(),
      };
      if (campaignId) body.campaignId = campaignId;
      // POST path only. The Plan flow never renders the toggle, so sending its
      // default from there would arm a hold the creator was never asked about.
      if (path === "post") {
        const send = newPostApprovalToSend(requireApproval, approvalTouchedRef.current, requireApprovalDefault);
        if (send !== undefined) body.creatorRequireApproval = send;
      }
      if (videoId) body.videoId = videoId;
      // ⛳ THE CHOSEN RAIL, AS A BOOLEAN. Omitting it on a normal pick would
      // not mean "normal" — the server resolves an ABSENT choice with `?? true`
      // and would put the post back on the boosted rail and charge for it. A
      // deal that is not boosted still sends nothing: it has no choice.
      if (composerCampaignBoosted) body.premiumRail = premiumRail;
      if (premiumRail) {
        const { accountIds: _ids, premiumRail: _rail, ...platformBody } = serializeBatchPostSettings(singleSettings);
        Object.assign(body, platformBody);
      } else {
      if (tiktokSelected.length > 0) {
        body.tiktokSettings = Object.fromEntries(
          tiktokSelected.map((a) => [a.id, tiktokByAccount[a.id]]),
        );
      }
      if (youtubeSelected.length > 0) {
        body.youtubeSettings = Object.fromEntries(
          youtubeSelected.map((a) => [a.id, resolveYouTube(a.id)]),
        );
      }
      if (instagramSelected.length > 0) {
        body.instagramSettings = Object.fromEntries(
          instagramSelected.map((a) => [
            a.id,
            instagramByAccount[a.id] ?? DEFAULT_INSTAGRAM_SETTINGS,
          ]),
        );
      }
      }

      if (review) {
        delete body.postToAccountIds;
        body.accountIds = accountIds;
        body.mcpReviewId = review.id;
        if (reviewHashtags) body.hashtags = reviewHashtags;
        else delete body.hashtags;
        if (review.firstComment) body.firstComment = review.firstComment;
      }
      const res = await fetch(review ? "/api/posts" : `/api/posts/${id}`, {
        method: review ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (generation !== composerGenerationRef.current) { if (res.ok) notifyCreditsChanged(); return; }
      if (!res.ok) {
        const err = await safeJson<{ error?: string; code?: string; savedPostId?: string }>(res);
        if (review && err?.code === "POSTING_PAUSED" && err.savedPostId) {
          toast.warning("Post saved. Publishing is paused.");
          onCreated();
          return;
        }
        const message = err?.error ?? "Couldn't schedule the post.";
        const action = planRefusalAction(err);
        if (action) setPlanRefusal({ message, action });
        else toast.error(message);
        return;
      }
      setPlanRefusal(null);
      // ⛳ B8: a Boosted save answers with its outcome beside the row. Read it
      // before anything below can fail, so a held, blocked, refused or
      // unconfirmed save is never announced as "Scheduled".
      const savedBody = await safeJson<{ status?: string; idempotentReplay?: boolean; scheduleWarning?: string }>(res);
      if (review) {
        notifyCreditsChanged();
        if (savedBody?.scheduleWarning) toast.warning(savedBody.scheduleWarning);
        else if (savedBody?.idempotentReplay) toast.info("This review was already submitted.");
        else if (savedBody?.status === "PENDING_APPROVAL") toast.info("Pending approval.");
        else toast.success("Scheduled. Ripple will post it for you.");
        onCreated();
        return;
      }
      const savedNotice = boostedSaveNotice(res.status, savedBody, "");
      // ⛳ SCHEDULED — AND CHARGED, if this is a boosted deal. The
      // `PREMIUM_POST` debit lands in the same transaction as the targets, so
      // every credit readout is stale from this instant until it is told.
      notifyCreditsChanged();
      // ── THE EDITOR HANDOFF, AFTER the post exists. ────────────────────
      // Ordered deliberately: the planner row is what the request POINTS AT
      // (`EditRequest.scheduledPostId`), so it must be committed first. And if
      // this second call fails, the creator still has their planned post —
      // whereas creating the request first and then failing to schedule would
      // charge 4 credits for a request tied to nothing.
      let handoffNote = "";
      // BOTH terms, deliberately. `canAdvance` already guarantees the toggle
      // and the tray agree, but the server refuses each mismatch on its own
      // (AUTO_EDIT_WITHOUT_MATERIAL / MATERIAL_WITHOUT_AUTO_EDIT) and a
      // handoff that can only be refused is 4 credits of anxiety and a scary
      // toast. This is the client stating the same contract.
      //
      // A changed client tier cannot silently drop already-staged material.
      // Let the server's fresh entitlement check refuse it and keep recovery open.
      if (
        id &&
        path === "plan" &&
        autoEdit &&
        assets.length > 0
      ) {
        editorContextRef.current = { campaignId, reference };
        setPendingEditorPostId(id);
        if (!await sendToEditor(id)) return;
        setPendingEditorPostId(null);
        handoffNote = " Your material is with the editors.";
      }

      if (videoId && savedNotice.tone !== "success") {
        // The honest sentence, not "Scheduled": held / sent and unconfirmed /
        // blocked / refused. The post and its row exist either way.
        toast[savedNotice.tone](savedNotice.message);
      } else {
        toast.success(
          videoId
            ? "Scheduled. Ripple will post it for you."
            : `Added to your planner.${handoffNote}`,
        );
      }
      resetAll();
      onCreated();
    } catch (err) {
      if (generation !== composerGenerationRef.current) return;
      toast.error(
        err instanceof Error ? err.message : "Network error scheduling the post.",
      );
    } finally {
      if (generation === composerGenerationRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }, [
    accountIds,
    boostedUncovered,
    uncoveredReason,
    pendingEditorPostId,
    reference,
    assets.length,
    autoEdit,
    caption,
    campaignId,
    editingAvailable,
    ensureDraft,
    exceedsTikTokDuration,
    hashtags,
    instagramByAccount,
    instagramSelected,
    needsTikTokPreview,
    onCreated,
    path,
    preflightError,
    premiumRail,
    composerCampaignBoosted,
    resetAll,
    resolveYouTube,
    review,
    reviewHashtags,
    scheduledAt,
    sendToEditor,
    settingsGaps,
    singleSettings,
    tiktokByAccount,
    tiktokSelected,
    toast,
    videoId,
    youtubeSelected,
  ]);

  const goNext = useCallback(() => {
    if (!path) return;
    if (isLastStep) {
      if (batch) void runBatch();
      else void handleFinish();
      return;
    }
    const next = nextStep(path, step, flowOptions);
    if (next) setStep(next);
  }, [batch, flowOptions, handleFinish, isLastStep, path, runBatch, step]);

  const goBack = useCallback(() => {
    if (!path) return;
    const prev = previousStep(path, step, flowOptions);
    if (prev) {
      setStep(prev);
      return;
    }
    // First step: Back is the question the creator answered to get here, and
    // that is now "one or many" rather than "post or plan".
    if (review) return;
    const from = path;
    resetAll();
    setCountFor(from);
  }, [flowOptions, path, resetAll, review, step]);

  /**
   * Enter a path on ITS first step — which is `campaign` unless it was dropped
   * for having nothing to decide. Never hard-code `video`.
   *
   * ⛳ `count` SEEDS THE BOARD, and the board is the batch. A Plan batch's
   * videos exist from this moment, before a single file has been chosen, which
   * is what makes both material steps skippable and Continue unblockable. A
   * Post batch takes no count: there, the files ARE the posts, and you cannot
   * publish a video you do not have.
   */
  /**
   * Enter a path on ITS first step — `videos` for a batch, `campaign` for a
   * single video with more than one deal, otherwise the first real step.
   *
   * ⛳ THE BATCH STARTS WITH ONE VIDEO. The `videos` step grows it from there,
   * so the batch is never empty and nothing downstream has to block on
   * emptiness. Both paths, because both now have a `videos` step.
   */
  const startPath = useCallback(
    (p: ComposerPath, many: boolean) => {
      setPath(p);
      setBatch(many);
      setCountFor(null);
      if (many) setBoard([{ id: "video-1", materialPaths: [] }]);
      setStep(stepsForPath(p, { ...flowOptions, batch: many })[0]);
    },
    [flowOptions],
  );

  // ─── The fork (step 0) ────────────────────────────────────────────────────

  // ─── The count (step 0b) ──────────────────────────────────────────────────

  if (path === null && countFor !== null) {
    const many = countFor === "post";
    return (
      <div className="mx-auto w-full max-w-md py-4 sm:py-8">
        <div className="mb-2.5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setCountFor(null)}
            className="inline-flex min-h-11 sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
        <h2 className="text-[15px] font-medium text-themed">
          {many ? "How many are you posting?" : "How many are you planning?"}
        </h2>
        <p className="mt-0.5 text-[13px] text-themed-muted">
          {/* ⚠️ THE POST LINE SAYS "GO OUT", AND THAT IS NOT DECORATION. Both
              answers on this screen publish for real, so the sentence that sets
              expectations has to say so before someone commits ten. The Plan
              line says the opposite thing for the opposite reason. */}
          {many
            ? "Both go out for real on the schedule you set."
            : "They all land in the same planner."}
        </p>
        {/* The card NAMES are shared between the two count screens on purpose:
            these are the same two answers to the same question, and they live
            on different screens so no selector is ambiguous. */}
        <div className="mt-3 grid gap-2">
          <PathCard
            icon={
              many ? (
                <UploadCloud className="h-4 w-4" />
              ) : (
                <Clapperboard className="h-4 w-4" />
              )
            }
            title="Just one"
            subtitle="One video, step by step"
            onClick={() => startPath(countFor, false)}
          />
          {/* ⛳ THE NUMBER QUESTION IS GONE FROM HERE — 2026-08-23, and this
              is its THIRD and last move. It was removed as a duplicate of
              "+ New video", brought back because a per-video reference needs
              the videos to exist first, and has now become a step of its own:
              *"adding videos should be a different step entirely along with the
              editing and finsihed video step"*.

              A step that owns the list is the answer all three rulings were
              circling. It survives a material step being deleted, it holds the
              per-video UGC deal the campaign step used to front-load, and it
              is one control rather than a number here and a button there. */}
          <PathCard
            icon={<Layers className="h-4 w-4" />}
            title="Many at once"
            subtitle={
              many
                ? "Several videos in one go. Add each one's file next."
                : "Several videos in one go. Add the footage now, later, or never."
            }
            onClick={() => startPath(countFor, true)}
          />
          {/* ⛳ THE THIRD CARD IS GONE — 2026-08-23.
              It read "Videos I already have" and it was deleted on the owner's
              instruction: *"what does videos I already have mean isnt that just
              the batching option, can you get rid of that option"*, then
              *"for batching combine those 2 options of having vids vs not"*.

              It was NOT a duplicate of "Many at once" — it ran its own three
              screens and made planner rows with no caption and no accounts. It
              only LOOKED like one because the two cards were one job split by a
              gate: "Many at once" refused to continue until every video on the
              board had a clip in it, so a creator holding finished cuts needed
              a second door.

              The gate is gone (`lib/planner/batch-handoff.ts`), so the door is
              gone too. Everything it could do now happens inside "Many at
              once": finished videos, the Drive folder scan, up to
              MAX_BATCH_ITEMS of them, and videos with nothing attached at all.
              The fork became a TOGGLE on the merged material step, and on
              2026-08-23 that toggle went too: the material step split into
              `clips` and `finished`, so the step you are on already says which
              kind of material you are adding. */}
        </div>
        {/* ⚠️ REMOVED 2026-08-21. This slot used to print "You have no editor
            assigned yet, so these stay in your planner with their material on
            them" to a creator with no assignment. Owner: *"make sure if theres
            no editors assigned to creators htey dont see a place to submit
            clips for videos to be edited across all surfaces"*. Naming an
            editor they do not have, on a screen with no editing control left
            on it, is a mention of a surface that no longer exists for them.

            The batch itself is UNCHANGED and still works: it sorts material
            into planned videos, which is what it does for everyone. Nothing is
            handed anywhere (`batchCanHandOff` is false without an assignment,
            and the clips step is not even in their flow), so there is no
            missing outcome left to explain. */}
        </div>
      </div>
    );
  }

  if (path === null) {
    return (
      <div className="mx-auto w-full max-w-md py-4 sm:py-8">
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
        <h2 className="text-[15px] font-medium text-themed">
          What are you making?
        </h2>
        <p className="mt-0.5 text-[13px] text-themed-muted">
          Pick one. You can change everything later.
        </p>
        <div className="mt-3 grid gap-2">
          {/* The Post path ends in a publish, so maintenance mode closes it.
              The Plan path stays open on purpose: planning is the thing the
              pause is designed to preserve. */}
          <PathCard
            icon={<UploadCloud className="h-4 w-4" />}
            title="Post"
            subtitle="I have the video"
            onClick={() => setCountFor("post")}
            disabled={postingPausedNow}
          />
          <PathCard
            icon={<Clapperboard className="h-4 w-4" />}
            title="Plan"
            subtitle="I need to plan it"
            onClick={() => setCountFor("plan")}
          />
        </div>
        </div>
        <PostingPausedNote className="mt-2.5 text-[12px]" />
      </div>
    );
  }

  // ─── One step at a time ───────────────────────────────────────────────────

  const currentIndex = stepIndex(path, step, flowOptions);
  const blocked = blockedReason(step, state);

  /**
   * A batch's refusal is shown on the step that HOLDS THE FILES, because that
   * is where the fix is. Blocking three screens later would say "take some
   * clips out" to someone looking at a caption box.
   */
  const batchBlockHere = !batch
    ? null
    : step === postBatchStep
      ? postBatchBlocked
      : step === "clips"
        ? clipsBlocked
          : // ⛳ EVERY VIDEO NEEDS A TIME, and this is the step that holds the
            // control. Only reachable by clearing a box: they arrive filled.
            step === "schedule" && !everyBatchTimeValid
            ? !everyTimeSet
              ? "Give every video a date and time."
              : "Move each highlighted video to its earliest allowed time."
            : null;

  /** Batch mode re-words two steps. Everything else reads the same on both
   *  answers, which is the point of riding the same step machine. */
  const batchTitle = !batch
    ? null
    : step === "video"
      ? "Add each video's file"
      : step === "clips"
        ? "Sort your clips into videos"
        : step === "reference"
          ? "Set up each video"
          : step === "schedule"
          ? "When should they go out?"
          : step === "platforms"
            ? "Where should they post?"
            : null;
  const batchHint = !batch
    ? null
    : step === "video"
      ? "One post per video. Drop several at once and Ripple adds the videos for you."
      : step === "caption"
        ? // ⚠️ THE OLD SENTENCE DESCRIBED ONE PAIR OF FIELDS. A batch has one
          // pair PER VIDEO now, and a hint that says "the caption" over a list
          // of four is a sentence about a screen that no longer exists.
          "One caption and its own hashtags for each video. Both are editable later."
        : step === "clips"
          ? // ⛳ SAYS "SKIP" IN THE FIRST FIVE WORDS. Owner: *"Uploading videos
          // and clips for the editor is optional for the planning flow"*, and a
          // creator who has to reach the bottom of a screen to learn it can be
          // skipped has already started hunting for files.
          "Optional, so you can skip this. Drop everything you shot, then say which clips belong to which video."
        : step === "schedule"
            ? // ⚠️ NOT "the rest follow the gap you pick" any more. The gap
              // FILLS the blocks and every one of them is then editable, so a
              // sentence describing the old derived-times rule would be a lie
              // about a control the creator can see.
              "Every video gets its own date and time. Set each one here."
            : step === "reference"
              ? // ⚠️ THE EDITOR IS ONLY NAMED TO SOMEONE WHO HAS ONE. The
                // standing rule is "no assignment, no editor language on any
                // surface", and a hint is a surface. Without one the
                // requirement cannot arise either, so there is nothing to warn
                // about and the sentence would be a mention of a feature that
                // does not exist for them.
                batchCanHandOff
                ? "A video going to your editor needs a reference to cut toward."
                : "Optional. Pick a video to model each one on, or skip it."
            : step === "platforms" && path === "plan"
              ? // ⛳ SAYS THE STEP IS OPTIONAL, because on the PLAN path it is —
                // `ComposerState.batch` drops the "pick at least one" rule so a
                // video can be planned now and aimed later. A Continue that is
                // enabled with nothing picked, on a screen that does not say
                // why, reads as a bug.
                //
                // Not shown on the POST path, where the step is required: the
                // copy would be a promise the create call then breaks.
                "Optional. Pick the accounts now, or leave it and choose them on each video later."
              : null;

  /**
   * One true sentence about when this batch goes out, at EVERY count.
   *
   * Read off the real per-video times rather than the start-plus-gap rule, so
   * it stays true after a hand edit; and sorted, because a hand edit can put
   * video 3 before video 1 and "from … to …" must name the actual ends.
   */
  const batchScheduleSummary = (() => {
    const stamps = batchItems
      .map((i) => new Date(timesByRef[i.ref] ?? "").getTime())
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => a - b);
    const nice = (ms: number) =>
      new Date(ms).toLocaleString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    // ⚠️ NEVER COUNTS ONLY THE FILLED ONES. "1 video, going out …" for a batch
    // of two with one box cleared is a lie about how many are going out.
    if (stamps.length < batchItems.length)
      return "Pick a date and time for each one.";
    if (stamps.length === 0) return "Pick a date and time for each one.";
    if (stamps.length === 1) return `1 video, going out ${nice(stamps[0]!)}.`;
    const first = stamps[0]!;
    const last = stamps[stamps.length - 1]!;
    // Everything on one instant is a real answer, and it is not a range.
    if (first === last)
      return `${stamps.length} videos, all going out ${nice(first)}.`;
    return `${stamps.length} videos, ${nice(first)} to ${nice(last)}.`;
  })();

  /**
   * `Sun 24 Aug, 09:00` for the video that will publish then.
   *
   * ⚠️ INDEXED BY THE VIDEO'S PLACE ON THE LIST, never by the file's place in
   * the queue — those stopped being the same number the moment a file could be
   * re-pointed, and a slot showing another slot's date is exactly the
   * mis-binding this whole change exists to make visible.
   *
   * A time the creator set by hand on the schedule step wins over the
   * start-plus-gap guess, so walking Back does not show them a date they
   * already overrode.
   */
  const batchTimeLabel = (_index: number, ref?: string): string | null => {
    const start = new Date(ref ? timesByRef[ref] ?? "" : "");
    if (Number.isNaN(start.getTime())) return null;
    return start.toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div className="mx-auto w-full max-w-2xl py-4 sm:py-6">
      {/* ⛳ THE REFUSAL THE STATE ABOVE HELD, THAT NOTHING EVER READ.
          `setPlanRefusal` was wired into both failure paths (`ensureDraft` and
          the finish PATCH) but the panel was never mounted, so a plan/trial or
          accounts-gate 403 un-busied the button and changed NOTHING on screen:
          no toast (the toast is the `else` branch), no panel, no error. The
          creator with a campaign but no linked account — a state this file
          documents as normal and common — pressed Schedule and watched nothing
          happen.

          Placed here, above the progress dots rather than inside a step's
          card, for the same reason `PostPlannerTable` puts it above its
          toolbar: a refusal is a WALL that outlives the step you were on, and
          it must survive the `goBack` the creator reaches for next. Same
          component, same `planRefusalAction` decision — see
          `components/accounts/AccountsContent.tsx` for the third caller. */}
      {editorRefusal && <div className="mb-3 space-y-3">
        <p className="text-body-sm text-themed">Your post is already saved in the planner. Only the editing request needs to be retried.</p>
        <EditorSubmitRefusalNotice refusal={editorRefusal} onBuyCredits={handleBuyCredits} />
        {pendingEditorPostId && assets.length > 0 ? <Button variant="secondary" disabled={submitting} onClick={() => void handleFinish()}>Retry editing request</Button> : null}
      </div>}
      {planRefusal && (
        <PlanRefusalNotice
          testId="composer-plan-refusal"
          title={planRefusal.message}
          action={planRefusal.action}
          className="mb-3"
        />
      )}
      {/* Progress — dots, not a wizard chrome bar. Gone once the batch has
          run: there is nothing left to walk, and a Back button that could
          re-send ten posts is a trap. */}
      {!outcomes && (
      <div className="mb-3 flex items-center gap-3">
        {(!review || currentIndex > 0) && <button
          type="button"
          onClick={goBack}
          className="inline-flex min-h-11 sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>}
        <div className="flex flex-1 items-center gap-1.5" aria-hidden>
          {steps.map((s, i) => (
            <span
              key={s}
              className={`h-1 flex-1 rounded-full transition-colors ${
                i <= currentIndex
                  ? "bg-[var(--color-primary)]"
                  : "bg-[var(--surface-hover)]"
              }`}
            />
          ))}
        </div>
        <span className="text-xs tabular-nums text-themed-dim">
          {currentIndex + 1}/{steps.length}
        </span>
      </div>
      )}

      <Card className="p-4 sm:p-5">
        <h2 className="text-[15px] font-medium text-themed">
          {outcomes
            ? "How it went"
            : (batchTitle ?? COMPOSER_STEP_TITLES[step])}
        </h2>
        {!review && <p className="mt-0.5 text-[13px] text-themed-muted">
          {outcomes
            ? "One line per video. Anything that did not make it says why."
            : (batchHint ?? COMPOSER_STEP_HINTS[step])}
        </p>}
        {/* Owner 2026-08-03: "there's no step for me to upload the video... I
            think that's a bug." Resolved as NOT a bug — the Plan flow plans
            first and films later by design — but the absence read as broken
            with no copy to say otherwise. This is the one line that makes it
            read as intentional.

            ⚠️ PLAN ONLY, and that is load-bearing as of 2026-08-23. `reference`
            is now in POST_TAIL too (owner: *"the rerfernce video attachment
            should be in both posting flows"*), and on Post the very NEXT step
            is the video upload — so this sentence would be a flat lie on the
            one path where the file is already in hand. */}
        {step === "reference" && !batch && path === "plan" && (
          <p className="mt-1 text-[12px] text-themed-dim">
            You&apos;ll upload the video later. This just plans it.
          </p>
        )}

        <div className="mt-4">
          {outcomes ? (
            /* ⛳ PARTIAL FAILURE IS THE NORMAL CASE. One line per video, and
               a retry that re-runs ONLY what `retryableHandoffRefs` names. */
            <BatchResults
              outcomes={outcomes}
              labels={batchLabels}
              notices={batchNotices}
              summaryLine={boostedBatchSummaryLine(
                outcomes.flatMap(o => (o.status === "created" ? [batchNotices[o.ref]] : [])),
                outcomes.filter(o => o.status === "failed").length,
                path === "post" ? "scheduled" : "planned",
              )}
              /* ⛳ "COULD hand off", not "did". A creator with an editor who
                 planned two videos and filmed neither needs to be told to add
                 the footage, which is the sentence this selects. Whether the
                 clips actually went is per video and already on each line. */
              handsOff={batchHandsOff}
              retrying={running}
              /* ⚠️ THE SAME SET THE BUTTON COUNTED. `BatchResults` renders
                 "Try the N that failed again" from `retryableHandoffRefs`;
                 re-running every failure instead sent N+1, which both lied on
                 screen and re-sent codes that are excluded from that set for a
                 reason (a day cap that re-fails, a refusal that re-fails). */
              onRetry={() => void runBatch(retryableHandoffRefs(outcomes))}
              onDone={() => {
                resetAll();
                onCreated();
              }}
            />
          ) : (
           <>
          {step === "campaign" && (
            <CampaignStep
              campaigns={campaigns}
              campaignId={campaignId}
              onCampaignChange={handleCampaignChange}
            />
          )}

          {/* ── TWO AREAS, NOT ONE CONTROL ────────────────────────────────
              Owner 2026-08-18: *"there should be an area for clips uplaod vs
              final video upload it should be differentiated"*. The upload box
              and the hand-off button used to sit in one unlabelled stack, so
              a finished cut and raw footage looked like the same thing. Each
              now sits in its own headed area that says what happens to the
              file. The clips area is absent entirely when this creator cannot
              hand off (no assigned editor, or auto editing switched off) —
              there is nothing to differentiate FROM in that case. */}
          {step === "video" && (
            <div className="space-y-4">
              {/* ⛳ THE SINGLE PATH IS UNTOUCHED. `batch` is false for every
                  creator who answered "Just one", so this is the same
                  component, the same uploader and the same props it has always
                  been. */}
              {batch ? (
                <BatchVideoQueue
                  items={queue.map((q) => ({
                    ...q,
                    goesOut: batchTimeLabel(
                      board.findIndex((v) => v.id === q.key),
                      q.key,
                    ),
                  }))}
                  videos={board.map((v) => ({
                    id: v.id,
                    label: nameFor(v.id),
                    dealName:
                      campaigns.find((c) => c.id === campaignForRef(v.id))
                        ?.name ?? null,
                    creatorRequireApproval:
                      resolvedBatchSettings(v.id).creatorRequireApproval ?? newPostApproval,
                    approvalRequiredByBrand: (() => {
                      const rowCampaign = campaignById.get(campaignForRef(v.id));
                      return Boolean(rowCampaign?.brandId && rowCampaign.brand?.orgType === "BRAND" && rowCampaign.requireApproval === true && rowCampaign.approvalMode !== "NONE");
                    })(),
                  }))}
                  onAdd={addQueueFiles}
                  onRemove={removeQueueItem}
                  onAssign={assignQueueItem}
                  onRequireApproval={(id, value) =>
                    updateBatchSettings(id, (current) => ({ ...current, creatorRequireApproval: value }))
                  }
                  blocked={batchBlockHere}
                />
              ) : (
                <UploadArea
                  testId="composer-final-video-area"
                  title={FINAL_VIDEO_AREA_TITLE}
                >
                  <VideoStep
                    videoId={videoId}
                    videoName={videoName}
                    uploading={uploading}
                    uploadPct={uploadPct}
                    fileInputRef={fileInputRef}
                    onPick={(f) => void handleFile(f)}
                    onPickSaved={handleSavedVideo}
                    onCancel={() => uploadAbortRef.current?.abort()}
                    onClear={() => {
                      setVideoId(null);
                      setVideoName("");
                      setVideoDurationSec(null);
                    }}
                  />
                </UploadArea>
              )}

              {/* Cover for the finished cut. Only once there IS a cut — there
                  is nothing to scrub before the upload lands. Batch rows get
                  theirs on the caption step, next to that video's copy. */}
              {!premiumRail && !batch && videoId && <VideoCoverPicker videoId={videoId} />}

              {/* ── Require approval, OFF by default ─────────────────────
                  It sits on THIS step because this is the step that produces
                  the file the hold would hold. Only the POST path has it.

                  ⛔ NO `description`, on EITHER branch and on either of the
                  batch/single wordings. Owner, 2026-08-31, from a screenshot:
                  the "On: Ripple holds this post at Pending approval…"
                  sentence is gone. The label plus the switch's own on/off
                  state carry it. Do not put one back. */}
              {!batch && <div className="flex flex-col gap-1">
                <Toggle
                  checked={requireApproval}
                  onChange={(next) => {
                    approvalTouchedRef.current = true;
                    setRequireApproval(next);
                  }}
                  tone="blue"
                  size="sm"
                  className="rounded-xl border border-themed px-3 py-2.5 !mx-0"
                  testId="composer-require-approval"
                  label="Require approval before publishing"
                />
                <ApprovalDefaultSettingsLink className="ml-3" />
              </div>}

              {/* NO raw-clips area here. The `video` step is POST-ONLY
                  (POST_TAIL has "video" where PLAN_TAIL has "clips"; both
                  carry "reference" — lib/planner/composer-steps.ts), so anything
                  rendered here appears ONLY in the Post flow. Owner,
                  2026-08-19: *"the clips should only be in plan flow not post
                  flow, post flow is only final post upload"*. Handing clips to
                  an editor lives on the Plan path's dedicated `clips` step
                  below, which is the whole reason that step exists. */}
            </div>
          )}

          {/* PLAN path only, and only for a creator who can hand off — see
              the `clips` step in lib/planner/composer-steps.ts. This is the
              step the Plan flow never had (owner 2026-08-18: *"for the plan
              flow I still dont see the page for uploading clips for auto
              editing"*). Same two pieces as the clips AREA above, given a
              screen of their own because on this path there is no finished
              video to sit beside. */}
          {/* ⛳ MATERIAL STEP ①: THE CLIPS THAT GO TO AN EDITOR.
              Owner, 2026-08-23: *"have two separate steps for uploading clips
              for sending to the editor for the video and then also a final
              video upload. They should not be a part of the same step"*.

              The auto-editing toggle that used to sit here is GONE. It existed
              to say which KIND of material you were adding, and the step you
              are standing on says that now. It also forced one answer on the
              whole batch, which made the mix the owner asked for — clips on
              one video, a finished cut on the next — impossible to express.

              ⚠️ THIS WHOLE STEP IS ABSENT for a creator with NO DESTINATION,
              not disabled and not empty. `stepsForPath` drops it, so they
              never see a clips hand-off on this surface at all. That is the
              standing rule and it is enforced in the step list, which is the
              only place that cannot be forgotten at a call site.

              ⚠️ "NO DESTINATION" STOPPED MEANING "NO ASSIGNED EDITOR" ON
              2026-08-27, and the old wording here read as though it still did.
              `stepsForPath` is driven by `clipsAccess.allowed`, which is an
              assignment OR a pool-eligible plan, so a creator with nobody
              assigned DOES stand on this step. Everything below that names a
              destination is gated on `batchCanHandOff` (`hasAssignedEditor`),
              which is the narrower of the two answers, so the two halves of
              the step disagreed and the gap rendered as silence. The
              `!batchCanHandOff` block below is the other half. */}
          {step === "clips" && batch && !clipsEditing.awaiting && (
            <div className="space-y-4">
              {/* ── AUTO EDITING, ON BY DEFAULT ──────────────────────────
                  Owner, 2026-08-23: *"for this step I already told you
                  mutliple times there should be a toggle for auto editing turn
                  it on by defualt but allow the user to turn it off"*.

                  OFF is not cosmetic: the clips still upload and still sit on
                  each planned video, and only the hand-off is skipped. The
                  description says exactly that, so the state is legible
                  without pressing anything.

                  ⚠️ ABSENT, NOT DISABLED, for a creator with nobody assigned —
                  and for them this whole STEP is absent too, so there is no
                  editor language anywhere on their flow. */}
              {/* ⛳ ONE DECISION, ONE CARD. Owner, 2026-08-27: *"this ui in
                  the planning video flow is broken"* — part of what made it
                  read as rubble was that "who edits these" arrived as TWO
                  stacked bordered boxes above a third bordered dropzone above
                  a stack of bordered video cards: five frames of equal weight
                  and no hierarchy anywhere. The editor question is one
                  question, so it is one frame, with the editor row hung under
                  its own toggle on a hairline rather than floated beside it.
                  The organiser then follows as the second and only other
                  thing on the step. */}
              {batchCanHandOff && (
                <div className="rounded-xl border border-themed">
                  <Toggle
                    checked={autoEditing}
                    onChange={setAutoEditing}
                    tone="blue"
                    size="sm"
                    className="px-3 py-2.5 !mx-0"
                    testId="composer-batch-auto-editing"
                    label={
                      editorName
                        ? `Send these clips to ${editorName}`
                        : "Send these clips to my editor"
                    }
                    description={
                      autoEditing
                        ? "On: every video that has clips on it goes to your editor. They cut it and send the finished video back."
                        : "Off: your clips still upload and stay on these videos in your planner. Nothing goes to your editor until you send it from the video."
                    }
                  />
                  {/* ⛳ THE EDITOR SELECTOR. Owner: *"also why is there no
                      editor selector"* — the single-video clips step had one
                      and the split lost it. Same source of truth as that one
                      (`useSendClipsAccess`), never a second list.

                      Only when the toggle is ON: choosing who receives clips
                      that are not being sent is noise. With exactly one editor
                      it still SAYS who, rather than making them guess. */}
                  {autoEditing && (
                    <div className="flex items-center gap-2 border-t border-themed px-3 py-2">
                      <span className="text-xs font-medium text-themed-muted">
                        Editor
                      </span>
                      {clipsAccess.editors.length > 1 ? (
                        <SelectField
                          value={editorId ?? ""}
                          onValueChange={setPickedEditorId}
                          aria-label="Choose the editor"
                          data-testid="composer-batch-editor-picker"
                          placeholder={editorName ?? "Your editor"}
                          className="h-8 flex-1 px-2 py-1 text-xs"
                          options={clipsAccess.editors.map((e) => ({
                            value: e.userId,
                            label: e.name ?? "Your editor",
                          }))}
                        />
                      ) : (
                        <span
                          className="text-xs text-themed"
                          data-testid="composer-batch-editor-only"
                        >
                          {editorName ?? "Your editor"}
                        </span>
                      )}
                    </div>
                  )}
                  {/* ⛳ HOW MANY, AND WHEN. Owner, verbatim: *"Where is the
                      button to send to the editor in the planning flow at this
                      step? I don't understand what the point of it is if
                      you're just gonna sort the clips and then not send it to
                      the editor"*.

                      The hand-off is real and it is three steps away — the
                      LAST step's button reads "Send 3 videos to Priya Raman"
                      (`batchHandoffLabel`) and `runPlanItem` issues the PATCH.
                      Nothing on THIS screen said so, so a creator sorting
                      clips had no way to know the sorting was for anything.
                      This is the sentence, not a second send button: a button
                      here would hand over a batch whose videos have no
                      reference, no caption and no time yet. */}
                  {autoEditing && (
                    <p
                      className="border-t border-themed px-3 py-2 text-xs text-themed-muted"
                      data-testid="composer-batch-handoff-summary"
                    >
                      {batchVideosWithClips === 0
                        ? "Nothing is assigned yet. A video with no clips on it is planned and stays in your Planner."
                        : // ⚠️ THE SECOND SENTENCE IS CONDITIONAL. "The rest
                          // stay in your Planner" over a board where every
                          // card has clips names a remainder that does not
                          // exist, which is how a true count starts reading
                          // like a bug.
                          `${batchVideosWithClips} of your ${board.length} video${board.length === 1 ? "" : "s"} ${batchVideosWithClips === 1 ? "has" : "have"} clips and ${batchVideosWithClips === 1 ? "goes" : "go"} to ${editorName ?? "your editor"} when you finish this flow.${batchVideosWithClips < board.length ? " The rest stay in your Planner." : ""}`}
                    </p>
                  )}
                </div>
              )}

              {/* ⛔ THE POOL CREATOR, WHO SAW NOTHING AT ALL UNTIL NOW.
                  ═════════════════════════════════════════════════════════════
                  This step is in the flow when `clipsAccess.allowed` is true,
                  and since the owner's 2026-08-27 ruling — *"on v2 though it
                  doesnt matter if you have an assigned editor vs not, you as
                  the creator should be able to submit videos to either your
                  assigned editor or to Ripple editors"* — `allowed` is an OR:
                  an assignment **or** a pool-eligible plan.

                  Every control above it, though, is gated on
                  `batchCanHandOff`, which is `hasAssignedEditor` and NOT
                  `allowed`. So a pool-eligible creator with no assignment got
                  the organiser, a bare Continue, and no mention of an editor,
                  a destination or a cost anywhere: they sorted clips into a
                  void. That is the report this block answers.

                  ⛔ IT IS A SENTENCE, NOT A SEND BUTTON, AND THAT IS
                  DELIBERATE. Batch-to-pool is a real feature and it is not
                  built: `BatchSendToEditorEntry` documents why the rail is
                  closed (N jobs at 4 credits each needs one quote and one
                  refund path), and the one flow that DOES charge for a batch
                  of pool edits — `BatchPlanPanel` → `POST /api/posts/batch-plan`
                  → `assignBatchEditRequest` → `createEditRequest` — is mounted
                  nowhere outside /review/harness. Wiring a button here would
                  start charging N x 4 credits in a flow that charges nothing
                  today, which is not a change this screen gets to make. What
                  it CAN do is stop being silent about where the clips go.

                  ⛔ NO PRICE IS QUOTED HERE (2026-10-23). Editing is included
                  in Pro and Max; a credit figure shows only on a send button,
                  past the month's included edits. */}
              {!batchCanHandOff && (
                <div
                  className="rounded-xl border border-themed px-3 py-2.5"
                  data-testid="composer-batch-pool-destination"
                >
                  <p className="text-sm font-medium text-themed">
                    These go to Ripple editors, one video at a time
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-themed-muted">
                    Sorting here puts each clip on the video it belongs to,
                    and they stay on it in your Planner. You have no editor
                    assigned, so a whole batch cannot go in one press yet. Open
                    a video in your Planner when you are ready and use
                    &quot;{clipsAccess.label}&quot;.
                  </p>
                </div>
              )}
              <BatchOrganiseScreen
                material={staged}
                videos={board}
                onAdd={addStagedFiles}
                onRemove={removeStagedFile}
                onAssign={assignStagedFile}
                onNewVideo={addBoardVideo}
                onRemoveVideo={removeBoardVideo}
                blocked={batchBlockHere}
                // Only cards with clips: runPlanItem plans a clip-less video
                // without the HAND_OFF PATCH, so its note would be dropped.
                noteFor={
                  batchHandsOff
                    ? (id) =>
                        batchItems?.find((it) => it.ref === id)?.files.length
                          ? (handOffNoteByRef[id] ?? "")
                          : null
                    : undefined
                }
                onNoteChange={
                  batchHandsOff
                    ? (id, text) =>
                        setHandOffNoteByRef((prev) => ({ ...prev, [id]: text }))
                    : undefined
                }
              />
            </div>
          )}

          {/* ⛳ THE LIST OF VIDEOS — its own step, batch only.
              Owner, 2026-08-23: *"adding videos should be a different step
              entirely along with the editing and finsihed video step"*.

              It replaced BOTH the count screen's number question and the
              per-material "+ New video" buttons. Those were the same decision
              in three places, and two of them sat on steps that later
              corrections deleted — a Plan batch was one instruction away from
              having no way to grow its list at all.

              It also replaced the campaign step for batches: *"it shouldnt
              make me select a campaign for the first step becuase each video
              can be a different ugc deal"*. The deal picker is on the row. */}
          {step === "videos" && (
            <VideosStep
              videos={board}
              campaigns={campaigns}
              campaignFor={campaignForRef}
              /* THE SAME liveness predicate the platforms step selects with, so
                 the count in this dropdown can never promise accounts the next
                 screen refuses to offer. Identical to `CampaignStep`'s. */
              accountCountFor={(id) => {
                const c = campaignById.get(id);
                return c
                  ? c.connectedAccounts.filter(composerAccountCanPost).length
                  : null;
              }}
              onCampaign={(id, nextCampaignId) => {
                setCampaignByRef(prev => ({ ...prev, [id]: nextCampaignId }));
                const nextCampaign = campaignById.get(nextCampaignId);
                const nextRail = nextCampaign?.fulfilment === "BOOSTED" ? "BOOSTED" : "NORMAL";
                setBatchSettingsByRef(prev => ({
                  ...prev,
                  [id]: {
                    ...seedBatchPostSettings(nextRail, eligibleAccounts(nextCampaign?.connectedAccounts ?? [], nextRail)),
                    creatorRequireApproval: prev[id]?.creatorRequireApproval ?? requireApprovalDefault ?? undefined,
                  },
                }));
              }}
              /* ⛳ NAMING, ON BOTH BATCH PATHS FROM ONE PLACE. `stepsForPath`
                 heads every batch with this step, Plan and Post alike, so the
                 owner's *"allow naming videos for both batch flows"* is one
                 pair of props rather than two implementations to drift. */
              nameFor={(id) => board.find((v) => v.id === id)?.name ?? ""}
              onName={renameVideo}
              onAdd={addBoardVideo}
              onRemove={removeBoardVideo}
              canAdd={board.length < MAX_MATERIAL_VIDEOS}
              max={MAX_MATERIAL_VIDEOS}
            />
          )}

          {/* ── THE WHOLE CLIPS SECTION, REPLACED ONCE THE JOB IS OUT ────
              Owner, 2026-08-27: *"when I say sent to editors the whole section
              should transform to 'awaiting final video' … right now im able to
              hit send clips to editor multiple times, also make sure to change
              this in the plannign flow too aswell as the slideout"*.

              This is the "plannign flow" half. It renders INSTEAD OF the upload
              area, the hand-off panel, the send control AND the editor toggle
              below, because every one of those is an offer to start a job that
              has already started. Guarded on server state (`useAwaitingEditor`
              reads the row and its `EditRequest`), never on a local "I pressed
              send" flag, so a refresh shows the same thing. */}
          {step === "clips" && clipsEditing.awaiting && (
            <AwaitingFinalVideoCard
              claimed={clipsEditing.claimed}
              destinationName={clipsEditing.destinationName}
              creditsCharged={clipsEditing.creditsCharged}
              deadlineLabel={clipsEditing.deadlineLabel}
              onCancel={clipsEditing.cancel}
              cancelling={clipsEditing.cancelling}
            />
          )}

          {step === "clips" && !batch && !clipsEditing.awaiting && assets.length === 0 && !assetsUploading && !pendingEditorPostId && (
            <UploadArea
              testId="composer-clips-step-area"
              title={RAW_CLIPS_AREA_TITLE}
            >
              {/* MANY files, mixed types — not the one-video picker this step
                  used to render. Owner, 2026-08-19: *"for editing people are
                  going to upload multiple clips, videos, images, sounds, etc"*
                  and *"theres not even an option to drag files to upload to
                  send to editor"*. The single-video attach prop went with
                  it: the assets ARE the hand-off now, so there is no one video
                  id to pin onto the post first. */}
              <ClipsHandoffPanel postId={postId} ensurePostId={ensureDraft}>
                {/* ⛳ THE SEND CONTROL'S WAY BACK TO `clipsEditing`. This step
                    frames its own UploadArea rather than mounting
                    `RawClipsArea`, so it has to hand `refresh` down itself or
                    this surface alone would keep the send button up after a
                    successful send while the slide-out flipped correctly. Same
                    provider, same hook, so the two flows cannot drift. */}
                <AwaitingEditorRefreshProvider value={clipsEditing.refresh}>
                  <SendClipsToEditorButton
                    onChooseReference={() => setPickerOpen(true)}
                    referenceVideoId={reference?.referenceVideoId ?? null}
                    postId={postId}
                    ensurePostId={ensureDraft}
                    creativePhase="NOT_STARTED"
                    hasVideo={false}
                    beforeHandOff={async (_id, recipient) => {
                      if (reference?.referenceVideoId)
                        return null;
                      // Open in place: changing steps would unmount the clips
                      // panel and lose the creator's upload list and brief.
                      setPickerOpen(true);
                      return "Choose a reference video before sending clips to an editor.";
                    }}
                    size="panel"
                  />
                </AwaitingEditorRefreshProvider>
              </ClipsHandoffPanel>
            </UploadArea>
          )}

          {/* ⛳ ONE BLOCK PER PLANNED VIDEO: its campaign, then its reference.
              Owner, 2026-08-23: *"each video should get a refernce video"* and
              *"for vdieos I can also choose different campaigns for different
              videos"*.

              ⚠️ THE TWO CONTROLS SIT IN ONE BLOCK BECAUSE ONE FEEDS THE OTHER.
              The picker's "This campaign" tab reads
              `GET /api/campaigns/[id]/inspiration`, so the reference a video
              can choose depends on the campaign that video is on. Splitting
              them across two steps would let a creator pick a reference, then
              change the campaign, and be left holding another campaign's
              inspiration — wrong in a way that never looks like a bug. Here the
              campaign is one control to the left of the button that opens the
              picker, and changing it rescopes the next open immediately.

              The campaign STEP is still the batch default; this is the
              override, so ten videos on one campaign is still one answer. */}
          {step === "reference" && batch && (
            <div className="space-y-2">
              <ul
                data-testid="composer-video-setup"
                className="max-h-96 overflow-y-auto rounded-md border border-themed"
              >
                {batchItems.map((item, i) => {
                  const picked = referenceByRef[item.ref];
                  const needed = referenceGaps.includes(item.label);
                  return (
                    <li
                      key={item.ref}
                      data-testid={`composer-video-setup-${item.ref}`}
                      className="flex flex-wrap items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
                    >
                      <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                        {i + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs text-themed">
                        {item.label}
                        {/* ⛳ THE REQUIREMENT, ON THE VIDEO IT APPLIES TO. Never
                            a batch-wide banner: a mixed batch is legitimate and
                            only the hand-offs need one. */}
                        {needed && (
                          <span
                            className="ml-2 text-[var(--color-warning)]"
                            data-testid={`composer-reference-required-${item.ref}`}
                          >
                            needs a reference
                          </span>
                        )}
                      </span>
                      {/* ⚠️ THE DEAL PICKER MOVED TO THE `videos` STEP.
                          It lived here while the campaign step was the batch
                          default and this was the only per-video list. The
                          list has its own step now and owns the deal, so a
                          second picker here would be two controls for one
                          decision — the exact thing the campaign step was
                          removed for. */}
                      <button
                        type="button"
                        onClick={() => setPickerForRef(item.ref)}
                        data-testid={`composer-pick-reference-${item.ref}`}
                        className={`min-h-8 max-w-[12rem] shrink-0 truncate rounded-md border px-2 py-1 text-xs transition-colors ${
                          picked
                            ? "border-themed text-themed hover:bg-[var(--surface-hover)]"
                            : needed
                              ? "border-[color-mix(in_srgb,var(--color-warning)_50%,transparent)] text-themed hover:bg-[var(--surface-hover)]"
                              : "border-dashed border-themed text-themed-muted hover:text-themed"
                        }`}
                      >
                        {picked
                          ? (picked.snapshot.title?.trim() || "Reference added")
                          : "Add reference"}
                      </button>
                      {picked && (
                        <button
                          type="button"
                          onClick={() =>
                            setReferenceByRef(({ [item.ref]: _gone, ...rest }) => rest)
                          }
                          aria-label={`Remove the reference on ${item.label}`}
                          className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {batchSpansCampaigns && (
                <p className="text-xs text-themed-dim">
                  {/* ⚠️ EXPLICIT `{" "}`. Without it this renders "2UGC
                      deals" — the space after the expression is eaten. Spotted
                      on screen at 1440, not by any test. */}
                  These videos are on {batchCampaignIds.length}{" "}
                  UGC deals. Each one only posts to the accounts its own UGC
                  deal allows, and uses its own UGC deal&apos;s hashtags.
                </p>
              )}
            </div>
          )}

          {step === "reference" && !batch && (
            <ReferenceStep
              reference={reference}
              onOpenPicker={() => void openPicker()}
              onClear={() => setReference(null)}
            />
          )}

          {/* Owner 2026-08-08: "there should be a toggle for auto editing on
              then it allows importing material which is required, for
              autoediting material is required not optional, if the toggle is
              off then dont allow user to upload material."

              Its own step rather than a tray on the reference step — argued in
              lib/planner/composer-steps.ts. It blocks ONLY when the toggle and
              the tray disagree; with the toggle off (the default) a creator
              still walks straight past, exactly as before. */}
          {/* ⛔ SINGLE VIDEO ONLY, AND THE `!batch` IS THE 2026-08-27 FIX.
              Owner, with a screenshot of the batch clips step: *"this ui in
              the planning video flow is broken"*.

              It was rendering UNDER the batch organiser, and in a batch every
              one of its three parts was dead weight:
                • `hasReferenceVideo={reference !== null}` is the SINGLE
                  video's reference. A batch keeps its references in
                  `referenceByRef` (one per row, set on the `reference` step),
                  so `reference` is ALWAYS null here and the step ALWAYS
                  refused — a permanent "ONE STEP BACK / Pick a reference
                  first" plate wedged between the video list and the "New
                  video" button it looked like it was about.
                • the refusal disables the uploader, so the second dropzone
                  under it could never accept a file. Two dropzones, one of
                  them permanently dead.
                • the "Have an editor edit this for me" checkbox duplicated
                  the batch's OWN "Send these clips to …" toggle six inches
                  above it, with the opposite default and no effect.
              `canAdvance("clips", …)` is unaffected: its pairing rule is
              `autoEdit === assetCount > 0`, and in a batch both stay at their
              defaults (false, 0), so it reads true exactly as before. */}
          {/* Keep an already-staged legacy upload on its original submission
              path. Fresh drafts use only the handoff above; never mount both
              uploaders or hide a transfer already in progress. */}
          {step === "clips" && !batch && !clipsEditing.awaiting && (assets.length > 0 || assetsUploading || pendingEditorPostId !== null) && (
            <ComposerAssetsStep
              gate={editGate}
              hasReferenceVideo={reference !== null}
              assets={assets}
              autoEdit={autoEdit}
              videoCount={editorVideoCount}
              onVideoCountChange={setEditorVideoCount}
              notes={editorNotes}
              uploading={assetsUploading}
              error={assetsError}
              onPickFiles={(files) => void handleAssetFiles(files)}
              onRemove={handleAssetRemove}
              onToggleAutoEdit={setAutoEdit}
              onNotesChange={setEditorNotes}
              // The row slideout deliberately does NOT pass this — it renders
              // its own buy-credits button beneath the same step. See the prop's
              // docblock in ComposerAssetsStep.
              onBuyCredits={() => void handleBuyCredits()}
            />
          )}

          {/* Caption AND hashtags — one step, one Continue (owner,
              2026-08-02). They are one thought and they publish as one blob:
              the hashtags are appended to the description at posting time. */}
          {/* ⛳ ONE BLOCK PER VIDEO IN A BATCH — owner, 2026-08-23: *"in batch
              vids in both flows, each video is a differnt caption and
              hashtags"*. Same shape as the schedule step: the video's NAME and
              its UGC deal at the top of each block, so you always know which
              one you are writing for. */}
          {step === "caption" && batch && (
            <div className="space-y-3" data-testid="composer-batch-copy">
              <ul className="max-h-[28rem] space-y-3 overflow-y-auto">
                {batchItems.map((item, i) => {
                  const rowCampaign =
                    campaigns.find((c) => c.id === campaignForRef(item.ref)) ?? null;
                  const rowSettings = resolvedBatchSettings(item.ref);
                  const fromReference =
                    referenceByRef[item.ref]?.snapshot?.title?.trim();
                  return (
                    <li
                      key={item.ref}
                      data-testid={`composer-copy-${item.ref}`}
                      className="space-y-2 rounded-xl border border-themed p-3"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="w-5 shrink-0 text-xs tabular-nums text-themed-dim">
                          {i + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
                          {item.label}
                        </span>
                        {rowCampaign && (
                          <span className="min-w-0 max-w-full flex-1 sm:flex-none">
                            <DealOptionRow
                              compact
                              campaign={{ ...rowCampaign, fulfilment: rowSettings.rail }}
                            />
                          </span>
                        )}
                      </div>
                      <textarea
                        value={captionByRef[item.ref] ?? ""}
                        onChange={(e) =>
                          setCaptionByRef((prev) => ({
                            ...prev,
                            [item.ref]: e.target.value,
                          }))
                        }
                        rows={2}
                        maxLength={2200}
                        placeholder="Enter a caption for your video"
                        aria-label={`Caption for ${item.label}`}
                        data-testid={`composer-caption-${item.ref}`}
                        className="max-h-40 w-full resize-none overflow-y-auto rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                      />
                      <div className="flex items-center gap-2">
                        <Hash
                          className="h-3.5 w-3.5 shrink-0 text-themed-dim"
                          aria-hidden
                        />
                        <input
                          type="text"
                          value={hashtagsByRef[item.ref] ?? ""}
                          onChange={(e) =>
                            setHashtagsByRef((prev) => ({
                              ...prev,
                              [item.ref]: e.target.value,
                            }))
                          }
                          placeholder="#grwm #fyp"
                          aria-label={`Hashtags for ${item.label}`}
                          data-testid={`composer-hashtags-${item.ref}`}
                          className="min-w-0 flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                        />
                      </div>
                      {/* ⛳ WHERE THE PREFILL CAME FROM, said once per block.
                          A box that filled itself with no explanation reads as
                          something Ripple decided rather than something the
                          creator can change. */}
                      {fromReference && (
                        <p className="text-xs text-themed-dim">
                          Caption started from this video&apos;s reference. Edit
                          it freely.
                        </p>
                      )}
                      {/* Cover choice rides with the copy for this video, so a
                          batch is still one pass down the list. Only rows that
                          already have an uploaded file can have one. */}
                      {rowSettings.rail === "NORMAL" && item.videoId && (
                        <VideoCoverPicker videoId={item.videoId} />
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-themed-dim">
                Each video posts its own caption. Hashtags start from that
                video&apos;s UGC deal, clear one to post without any.
              </p>
            </div>
          )}

          {/* ⚠️ THE SINGLE FLOW IS UNCHANGED. One video is one caption, so a
              list of one block would be a screen wrapping one field. */}
          {step === "caption" && !batch && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="composer-caption"
                  className="block text-xs font-medium text-themed-muted"
                >
                  Caption
                </label>
                {/* ⛳ THE SAME SIZE AS THE HASHTAG FIELD, THEN IT GROWS.
                    Owner, 2026-08-23: *"caption field should be like the
                    hashtag one it should be smaller"*. It was `rows={6}`, so a
                    one-line caption reserved six lines of the screen and the
                    two fields did not read as a pair.

                    It starts at one row — the hashtag input's height, the same
                    padding, the same radius — and grows with what is typed, so
                    the space is spent only once there is something in it. The
                    cap keeps a 40-line caption from taking the whole step;
                    past that it scrolls. */}
                <textarea
                  id="composer-caption"
                  ref={captionRef}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  rows={1}
                  maxLength={2200}
                  placeholder="Enter a caption for your video"
                  aria-label="Caption"
                  className="max-h-52 w-full resize-none overflow-y-auto rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="composer-hashtags"
                  className="flex items-center gap-1.5 text-xs font-medium text-themed-muted"
                >
                  <Hash className="h-3.5 w-3.5" aria-hidden />
                  Hashtags
                </label>
                <input
                  id="composer-hashtags"
                  type="text"
                  value={hashtags}
                  onChange={(e) => {
                    hashtagsTouchedRef.current = true;
                    setHashtags(e.target.value);
                  }}
                  placeholder="#grwm #fyp"
                  aria-label="Hashtags"
                  className="w-full rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
                />
                <p className="text-xs text-themed-dim">
                  They post after the caption. Leave it blank if you&apos;d
                  rather not use any.
                </p>
              </div>
            </div>
          )}

          {step === "platforms" && (
            batch ? (
              <div className="space-y-4" data-testid="composer-batch-platforms">
                {batchItems.map((item) => {
                  const rowCampaign = campaignById.get(campaignForRef(item.ref));
                  const row = resolvedBatchSettings(item.ref);
                  const rowAccounts = (rowCampaign?.connectedAccounts ?? []).filter(
                    (account) =>
                      !composerAccountIsStale(account) &&
                      selectablePlatform(account.platform, row.rail) &&
                      accountMatchesRail(account, row.rail),
                  );
                  const selected = rowAccounts.filter((account) =>
                    row.selectedAccountIds.includes(account.id),
                  );
                  const setMap = <T,>(
                    key: "tiktokByAccount" | "youtubeByAccount" | "instagramByAccount",
                    action: React.SetStateAction<Record<string, T>>,
                  ) => updateBatchSettings(item.ref, (current) => ({
                    ...current,
                    [key]: typeof action === "function"
                      ? action(current[key] as Record<string, T>)
                      : action,
                  }));
                  const youtubeForRow = (id: string) =>
                    row.youtubeByAccount[id] ?? {
                      ...DEFAULT_YOUTUBE_SETTINGS,
                      title: resolveYouTubeTitle({ caption: captionOf(item.ref) }) || item.label,
                    };
                  return (
                    <section key={item.ref} className="rounded-xl border border-themed p-3" data-testid={`composer-batch-platform-${item.ref}`}>
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div><p className="text-sm font-medium text-themed">{item.label}</p><p className="text-xs text-themed-dim">{rowCampaign?.name ?? "No UGC deal"}</p></div>
                      </div>
                      <PlatformsStep
                        hasCampaigns={campaigns.length > 0}
                        accounts={rowAccounts}
                        trackingAccounts={trackingOnlyAccounts(rowCampaign?.connectedAccounts ?? [])}
                        accountIds={row.selectedAccountIds}
                        onToggleAccount={(id) => updateBatchSettings(item.ref, (current) => ({ ...current, selectedAccountIds: current.selectedAccountIds.includes(id) ? current.selectedAccountIds.filter((x) => x !== id) : [...current.selectedAccountIds, id] }))}
                        onConnectAccounts={onConnectAccounts}
                        advancedOpen={advancedOpen}
                        onToggleAdvanced={() => setAdvancedOpen((value) => !value)}
                        tiktokSelected={selected.filter((account) => account.platform.toUpperCase() === "TIKTOK")}
                        youtubeSelected={selected.filter((account) => account.platform.toUpperCase() === "YOUTUBE")}
                        instagramSelected={selected.filter((account) => account.platform.toUpperCase() === "INSTAGRAM")}
                        tiktokByAccount={row.tiktokByAccount}
                        resolveYouTube={youtubeForRow}
                        instagramByAccount={row.instagramByAccount}
                        setTiktokByAccount={(action) => setMap("tiktokByAccount", action)}
                        setYoutubeByAccount={(action) => setMap("youtubeByAccount", action)}
                        setInstagramByAccount={(action) => setMap("instagramByAccount", action)}
                      />
                    </section>
                  );
                })}
              </div>
            ) : (
            <PlatformsStep
              hasCampaigns={campaigns.length > 0}
              accounts={availableAccounts}
              accountGroups={accountGroups}
              /* THE SAME NODE the schedule step mounts — one rail state, one
                 control, shown wherever the creator is. Here it sits directly
                 above the list it rewrites, which is the point of the whole
                 change; there it sits beside the price it sets. */
              /* ⛳ NO DEAL, NO ACCOUNTS TO OFFER — and it says why rather than
                 showing an empty list. The deal is what authorises an account,
                 so with none chosen anywhere there is genuinely nothing to
                 show. It does NOT block: the step is optional in a batch and
                 the accounts can be set on each video later. */
              /* ⛳ AN EMPTY RAIL SAYS WHICH RAIL IS EMPTY. A boosted deal can
                 hold partner handles and none of the creator's own, or the
                 reverse, so the generic "No live accounts on this UGC deal
                 yet." would be a flat lie on a deal that plainly has accounts.
                 Deferred to the stale-account message when there is one: "these
                 need reconnecting" is the more actionable fact. */
              emptyNote={
                batch && batchCampaignIds.length === 0
                  ? "Each video posts to the accounts its own UGC deal allows. Pick a deal on the videos step, or choose the accounts later on each video."
                  : listRail && staleAccounts.length === 0
                    ? emptyRailNotice()
                    : undefined
              }
              /* Connecting an account IS the fix on the normal rail. It is NOT
                 on the boosted rail: only the Ripple team can add a partner
                 handle, so the button would be a false affordance. */
              emptyNoteConnect={listRail === "NORMAL"}
              staleAccounts={staleAccounts}
              trackingAccounts={trackingAccounts}
              accountIds={accountIds}
              onToggleAccount={(id) =>
                setAccountIds((prev) =>
                  prev.includes(id)
                    ? prev.filter((x) => x !== id)
                    : [...prev, id],
                )
              }
              onConnectAccounts={onConnectAccounts}
              advancedOpen={advancedOpen}
              onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
              tiktokSelected={tiktokSelected}
              youtubeSelected={youtubeSelected}
              instagramSelected={instagramSelected}
              tiktokByAccount={tiktokByAccount}
              videoDurationSec={videoDurationSec}
              onTikTokValidityChange={checkTikTokDuration}
              resolveYouTube={resolveYouTube}
              instagramByAccount={instagramByAccount}
              setTiktokByAccount={setTiktokByAccount}
              setYoutubeByAccount={setYoutubeByAccount}
              setInstagramByAccount={setInstagramByAccount}
            />
            )
          )}

          {step === "schedule" && (
            <div className="space-y-3">
              {/* ⛳ THE START TIME. For ONE post it is the time. For a batch it
                  is the top of the bulk fill below, and the videos' own blocks
                  are what actually publish. */}
              {!batch && <div className="space-y-1.5">
                <DateTimePicker
                  value={scheduledAt}
                  onChange={(v) => {
                    scheduledTouchedRef.current = true;
                    setScheduledAt(v);
                  }}
                  min={localDatetimeIn(minLeadMinutes)}
                  minLeadMinutes={minLeadMinutes}
                />
                {leadTimeWarning && (
                  <p
                    role="status"
                    data-testid="lead-time-warning"
                    className={LEAD_WARNING_CLASS}
                  >
                    {leadTimeWarning}
                  </p>
                )}
              </div>}
              {/*
                Owner, verbatim: "for the scheduling section of the plan post
                flow, if the person selected auto editing, mention how editing
                might take up to 24 hours and to take that into account when
                scheduling."

                ⚠️ RE-ADDED 2026-08-26 — the V2/production merge kept
                `autoEditNoticeVisible` and dropped the only place it was read,
                so the flag went dead and the notice silently stopped
                rendering. Pinned by
                components/posts/composer/__tests__/auto-edit-schedule-notice.test.ts.

                ONLY when auto-edit is genuinely on for THIS post, which needs
                all three conditions — the Plan path (the Post path has no
                editing request at all), at least one staged asset (with nothing
                attached `sendToEditor` is never called, so the toggle is inert),
                and the toggle itself. Those are the exact same three the
                handoff in `handleFinish` runs on, so the notice appears if and
                only if an auto-edit request will actually be raised.

                The words live in lib/posts/edit-gates.ts next to the gates they
                describe, so the promise made here and the hold enforced there
                cannot drift apart.
              */}
              {autoEditNoticeVisible && (
                <p className="text-control text-themed-muted">
                  {AUTO_EDIT_SCHEDULE_NOTICE}
                </p>
              )}
              {/* ⛳ ONE BLOCK PER PLANNED VIDEO, and the names match the two
                  material steps exactly — Video 1 is Video 1 all the way
                  through. A 40px row, not a card: N date pickers must not turn
                  this step into a page of tall boxes (RIPPLE-LINEAR-SPEC
                  density). */}
              {batch && batchItems.length > 0 && (
                <div className="space-y-1.5">
                  <ul
                    data-testid="composer-batch-times"
                    className="max-h-72 overflow-y-auto rounded-md border border-themed sm:max-h-96"
                  >
                    {batchItems.map((item, i) => {
                      const rowSettings = resolvedBatchSettings(item.ref);
                      const rowLead = batchLeadFor(item.ref);
                      return (
                        <li
                          key={item.ref}
                          data-testid={`composer-batch-time-${item.ref}`}
                          className="flex flex-wrap items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
                        >
                          <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                            {i + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-themed">
                            {item.label}
                          </span>
                          {/* ⛳ THE APP'S OWN PICKER, NOT THE BROWSER'S —
                              owner, 2026-08-23: *"im not sure why youre using
                              the google calendar, use the already availble
                              calendar component for individual scheduling"*.
                              This row was the last raw `datetime-local` in the
                              composer; the "Start at" field above has used
                              `DateTimePicker` all along, so the two controls on
                              one step did not even match each other.

                              `size="sm"` keeps the 40px row density the step
                              was built for. The picker runs on theme tokens
                              (there is no `theme` prop and no light branch —
                              deliberately, see its own file), so it is correct
                              in both themes without being told which one. */}
                          <DateTimePicker
                            value={timesByRef[item.ref] ?? ""}
                            onChange={(v) => setOneTime(item.ref, v)}
                            min={localDatetimeAt(Date.now() + rowLead.ms)}
                            minLeadMinutes={rowLead.ms / 60_000}
                            size="sm"
                            className="shrink-0"
                            triggerAriaLabel={`Date and time for ${item.label}`}
                          />
                          {batchLeadWarnings[item.ref] && (
                            <p className="basis-full pl-8 text-xs text-[var(--color-danger)]" role="status" data-testid={`composer-batch-lead-${item.ref}`}>
                              {batchLeadWarnings[item.ref]}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {/* ⚠️ TRUE AT EVERY COUNT, INCLUDING ONE. This used to read
                      "1 video, from Sun, Aug 23, 12:17 PM to Sun, Aug 23,
                      12:17 PM" — a range whose two ends are the same instant.
                      It also quoted the DERIVED times, so after a hand edit it
                      described a schedule that was not going to happen. Both
                      are read off the real per-video times now. */}
                  <p className="text-xs text-themed-dim" data-testid="composer-batch-span">
                    {batchScheduleSummary}
                  </p>
                  {/* ⛳ THE REASON LIVES ON THE STEP THAT OWNS THE CONTROL. A
                      disabled Continue whose reason is nowhere near the boxes
                      that fix it is the shape this composer already had to fix
                      once, on the platforms step. */}
                  {batchBlockHere && (
                    <p
                      role="status"
                      data-testid="composer-batch-times-blocked"
                      className="rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-[12px] text-themed"
                      style={{
                        backgroundColor:
                          "color-mix(in srgb, var(--color-warning) 10%, transparent)",
                      }}
                    >
                      {batchBlockHere}
                    </p>
                  )}
                </div>
              )}
              <p className="text-xs text-themed-dim">
                {batch
                  ? "Times are in your timezone. You can move any of them later by dragging it in the Planner."
                  : "Times are in your timezone. You can move it later by dragging it in the Planner."}
              </p>
              {/* PLAN path only. The Plan flow has no video step by design
                  (lib/planner/composer-steps.ts: campaign → reference →
                  caption → platforms → schedule), so a creator plans a video
                  and never sees the words "upload clips" anywhere in the flow
                  — the owner's report, 2026-08-18. This says where the upload
                  lives instead of leaving the flow silent about it. */}
              {path === "plan" && !flowOptions.autoEditingAvailable && (
                <PlanFlowEditorHandoffNote />
              )}
            </div>
          )}
          </>
          )}
        </div>

        {review && (step === "platforms" || step === "schedule") && tiktokSelected.length > 0 && (
          <div className="mt-4 space-y-3">
            <TikTokPreviewCard
              accounts={tiktokSelected.map(({ id, username }) => ({
                accountId: id,
                username,
                settings: tiktokByAccount[id] ?? DEFAULT_TIKTOK_SETTINGS,
              }))}
              caption={buildFinalCaption(caption, reviewHashtags, null)}
              videoThumbnailUrl={review.video.previewUrl}
              onVideoDuration={(duration) => {
                setPreviewError(false);
                setVideoDurationSec(duration);
              }}
              onVideoError={() => setPreviewError(true)}
            />
            {previewError && <p role="alert" className={LEAD_WARNING_CLASS}>Video preview unavailable. Ask for a new review link.</p>}
            {step === "schedule" && (
              <TikTokDisclaimer isBrandedContent={tiktokSelected.some(({ id }) => tiktokByAccount[id]?.isBrandedContent)} />
            )}
          </div>
        )}
        {!outcomes && (
        <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-themed pt-5">
          {/* ── THE REFUSAL: OFF SCREEN, STILL ANNOUNCED ────────────────────
              Owner, 2026-08-31, from a screenshot of "Upload a video to
              continue." — the grey line beside a disabled Continue is gone
              from the layout, but NOT from the DOM.

              It was there for a reason that has not gone away: a greyed
              control with only a `title` is dead on touch and unread by a
              screen reader that never focuses a disabled button. So the
              sentence is kept as visually-hidden text, wired to the button
              with `aria-describedby`, with `title` on top for the pointer.

              ⛔ Do not make `blockedReason` return null to hide it — see the
              docblock on that function. The whole family of six behaves this
              one way; do not give one of them a visible line back. */}
          {blocked && (
            <span id={blockedReasonId} className="sr-only" data-testid="composer-blocked-reason">
              {blocked}
            </span>
          )}
          {isLastStep && <PostingPausedNote className="mr-auto" />}
          <Button
            type="button"
            variant="primary"
            onClick={goNext}
            title={blocked ?? undefined}
            aria-describedby={blocked ? blockedReasonId : undefined}
            // Only the LAST step publishes ("Schedule it"). Gating every step
            // would strand a creator mid-flow, and walking the flow is exactly
            // what maintenance mode keeps open.
            requiresPosting={isLastStep}
            disabled={
              !canAdvance(step, state) ||
              ((exceedsTikTokDuration || needsTikTokPreview) && (step === "platforms" || step === "schedule")) ||
              submitting ||
              running ||
              uploading ||
              // ⛳ THE WHOLE BATCH, REFUSED AS ONE THING. Nothing is created
              // while this is set, so a refused batch can never become N-1
              // refusals after a partial success.
              batchBlockHere !== null
            }
          >
            {submitting || running ? (
              <span className="inline-flex items-center gap-2">
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Scheduling"
                  size={14}
                />
                {running
                  ? `Sending ${batchItems.length} video${batchItems.length === 1 ? "" : "s"}…`
                  : "Scheduling…"}
              </span>
            ) : isLastStep ? (
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4" />
                {!batch ? (
                  "Schedule it"
                ) : (
                  // ⛳ ONLY PROMISES THE EDITOR WHEN EVERY VIDEO IS GOING
                  // THERE. A mixed batch — some with clips, some already cut —
                  // schedules all of them and sends only the ones with clips,
                  // so "Send 3 videos to Maya" would be a lie on the one
                  // control that commits the batch.
                  batchSendsClips &&
                    batchItems.every((i) => i.files.length > 0)
                    ? batchHandoffLabel(batchItems.length, clipsAccess.editorName)
                    : `Schedule ${batchItems.length} video${
                        batchItems.length === 1 ? "" : "s"
                      }`
                )}
              </span>
            ) : (
              "Continue"
            )}
          </Button>
        </div>
        )}
      </Card>

      {/* ⛳ ONE PICKER, TWO MODES.
          Single flow: a draft exists, so it attaches as it always has.
          Batch: no row exists yet, so it runs PICK-ONLY and `runPlanItem`
          replays the attach against the row the batch really creates. Building
          a second picker for the batch would fork the reference UI in two. */}
      {(batch ? pickerForRef !== null : Boolean(postId)) && (
        <InspirationPickerPanel
          postId={batch ? null : postId}
          open={batch ? pickerForRef !== null : pickerOpen}
          onClose={() => {
            setPickerForRef(null);
            setPickerOpen(false);
          }}
          onPickOnly={
            batch
              ? (picked) => {
                  const ref = pickerForRef;
                  if (!ref) return;
                  setReferenceByRef((prev) => ({ ...prev, [ref]: picked }));
                  setPickerForRef(null);
                }
              : undefined
          }
          /* ⚠️ THE CAMPAIGN OF THE VIDEO BEING SET UP, not the batch default.
             The picker's "This campaign" tab reads that campaign's own
             inspiration, so handing it the default here would quietly show one
             campaign's library while setting up a video on another. */
          campaignId={
            (batch && pickerForRef
              ? campaignForRef(pickerForRef)
              : campaignId) || null
          }
          // This composer IS a campaign flow — a campaign is chosen as one of
          // its steps. So the picker keeps its campaign + niche tabs even
          // before that step is reached, and says "no campaign picked yet"
          // rather than hiding two tabs the user is about to want.
          //
          // With NO campaigns at all there is nothing to scope by and nothing
          // the user can do about it from here, so the two tabs would be a
          // permanent apology — show the plain catalogue instead.
          campaignScoped={campaigns.length > 0}
          // The campaign is read by the PLATFORMS step, which is downstream of
          // the reference step this picker opens from on BOTH rails
          // (lib/planner/composer-steps.ts) — and while the slideout is open
          // that control is not even on screen. Handing the picker the list
          // plus the setter lets the campaign be chosen where it is needed;
          // it writes the SAME `campaignId` the platforms step reads, so the
          // choice is already made when the user gets there. Without this the
          // two campaign tabs are unreachable for anyone with 2+ campaigns
          // (with exactly one, the auto-select above has already chosen).
          /* ⚠️ NOT IN A BATCH. Inside the picker this control changes the
             campaign for the WHOLE composer, and in a batch the campaign is per
             video with its own control one step behind this panel. Two controls
             writing different scopes of the same idea is how a creator changes
             one video and moves ten. */
          campaignOptions={batch ? undefined : campaigns}
          onCampaignChange={
            batch
              ? undefined
              : (id) => {
                  campaignSeedConsumed.current = true;
                  setCampaignId(id);
                  // Accounts belong to a campaign — the same reset the
                  // platforms step does, so a switch can never leave a foreign
                  // account picked.
                  setAccountIds([]);
                }
          }
          onPicked={(update) => {
            setReference({
              referenceVideoId: update.referenceVideoId,
              type: update.type,
              snapshot: update.snapshot,
            });
            // The server auto-fills the draft's caption from the reference
            // (hashtags stripped) and its script from the stored transcript.
            // Reflect the caption here so the next step opens pre-filled
            // instead of blank — that pre-fill IS the Inspiration tie-in.
            if (
              typeof update.description === "string" &&
              update.description.trim() &&
              !caption.trim()
            ) {
              setCaption(update.description);
            }
            setPickerOpen(false);
          }}
        />
      )}
    </div>
  );
}

// ─── Step 0 card ────────────────────────────────────────────────────────────

function PathCard({
  icon,
  title,
  subtitle,
  onClick,
  disabled = false,
  className = "",
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly onClick: () => void;
  /** POSTING_PAUSED closes the Post path. The Plan path stays open — planning
   * is exactly what maintenance mode preserves. */
  readonly disabled?: boolean;
  /** Grid placement only. The card's own look is not a caller's business. */
  readonly className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...postingPausedControlProps(disabled)}
      className={`${className} group flex w-full items-center gap-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] px-3 py-2.5 text-left transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:border-themed disabled:bg-[var(--field-disabled-bg)] disabled:hover:bg-[var(--field-disabled-bg)]`}
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--surface-hover)] text-themed-muted transition-colors group-hover:text-[var(--link)] group-disabled:text-[var(--text-faint)]">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-themed group-disabled:text-[var(--text-faint)]">{title}</span>
        <span className="block text-[12px] leading-snug text-themed-muted group-disabled:text-[var(--text-faint)]">{subtitle}</span>
      </span>
    </button>
  );
}

/**
 * A headed upload area. The heading is the whole point: it is what makes
 * "final video" and "raw clips" two different things instead of one box.
 */
/**
 * ⛔ NO `hint` PROP. Owner, 2026-08-31: *"remove the subtext"* on both the
 * "Final video" and "Raw clips for your editor" cards. The prop is gone rather
 * than passed an empty string, so a new sentence cannot be reintroduced by
 * accident.
 */
function UploadArea({
  testId,
  title,
  children,
}: {
  readonly testId: string;
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className="rounded-md border border-themed p-3"
    >
      <h3 className="mb-2.5 text-[13px] font-medium text-themed">{title}</h3>
      {children}
    </section>
  );
}

// ─── Step ①a — video ────────────────────────────────────────────────────────

function VideoStep({
  videoId,
  videoName,
  uploading,
  uploadPct,
  fileInputRef,
  onPick,
  onPickSaved,
  onCancel,
  onClear,
}: {
  readonly videoId: string | null;
  readonly videoName: string;
  readonly uploading: boolean;
  readonly uploadPct: number;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onPick: (file: File) => void;
  readonly onPickSaved: (video: SavedVideo) => void;
  readonly onCancel: () => void;
  readonly onClear: () => void;
}) {
  const [savedVideos, setSavedVideos] = useState<SavedVideo[] | null>(null);
  const [checkingVideo, setCheckingVideo] = useState(false);
  const [unavailableVideo, setUnavailableVideo] = useState(false);
  const [libraryState, setLibraryState] = useState<"idle" | "loading" | "error">("idle");
  const loadSavedVideos = async (open: boolean) => {
    if (!open || savedVideos || libraryState === "loading") return;
    setLibraryState("loading");
    try {
      const response = await fetch("/api/videos?ready=1");
      const videos = response.ok ? await safeJson<SavedVideo[]>(response) : null;
      if (!Array.isArray(videos)) throw new Error("Saved videos unavailable");
      setSavedVideos(videos);
      setLibraryState("idle");
    } catch {
      setLibraryState("error");
    }
  };
  const chooseSavedVideo = async (id: string) => {
    setCheckingVideo(true);
    setUnavailableVideo(false);
    try {
      const response = await fetch(`/api/videos?ready=1&id=${encodeURIComponent(id)}`);
      const video = response.ok ? await safeJson<SavedVideo>(response) : null;
      if (!video) throw new Error("Saved video unavailable");
      onPickSaved(video);
    } catch {
      setUnavailableVideo(true);
    } finally {
      setCheckingVideo(false);
    }
  };
  const savedVideoStatus = libraryState === "error" ? "Couldn't load saved videos"
    : libraryState === "loading" ? "Loading saved videos" : "No saved videos";

  if (videoId) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_5%,transparent)] px-4 py-3">
        <Check className="h-4 w-4 shrink-0 text-[var(--color-success)]" />
        <span className="min-w-0 flex-1 truncate text-sm text-themed">
          {videoName || "Video uploaded"}
        </span>
        <button
          type="button"
          onClick={onClear}
          aria-label="Remove this video"
          className="rounded-md p-1 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  if (uploading) {
    return (
      <div className="space-y-3 rounded-xl border border-themed px-4 py-5">
        <div className="flex items-center gap-2 text-sm text-themed">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Uploading"
            size={14}
          />
          Uploading… {Math.round(uploadPct)}%
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
          <div
            className="h-full rounded-full bg-[var(--color-primary)] transition-all"
            style={{ width: `${Math.min(100, Math.max(0, uploadPct))}%` }}
          />
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs font-medium text-themed-muted underline underline-offset-2 hover:text-themed"
        >
          Cancel upload
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={checkingVideo}
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_3%,transparent)]] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <UploadCloud className="h-7 w-7 text-themed-dim" />
        <span className="text-sm font-medium text-themed">
          Choose a video file
        </span>
        <span className="text-xs text-themed-dim">MP4 or MOV, up to 500 MB</span>
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = "";
        }}
      />
      <SelectField
        value=""
        aria-label="Choose saved video"
        placeholder={<span className="text-themed">{checkingVideo ? "Checking video" : "Choose saved video"}</span>}
        className="h-8 flex-1 px-2 py-1 text-xs"
        contentClassName="[&_[data-disabled]]:opacity-100"
        disabled={checkingVideo}
        onOpenChange={(open) => void loadSavedVideos(open)}
        onValueChange={(id) => void chooseSavedVideo(id)}
        options={savedVideos?.length
          ? savedVideos.map(({ id, filename }) => ({
              value: id, title: filename, textValue: filename,
              label: <span className="block truncate">{filename}</span>,
            }))
          : [{
              value: "status", disabled: true,
              label: <span className="text-themed" role={libraryState === "error" ? "alert" : "status"}>{savedVideoStatus}</span>,
            }]}
      />
      {unavailableVideo && <p role="alert" className={LEAD_WARNING_CLASS}>This saved video is unavailable. Choose another video.</p>}
    </div>
  );
}

// ─── Step ①b — reference (optional, always shown) ───────────────────────────

function ReferenceStep({
  reference,
  onOpenPicker,
  onClear,
}: {
  readonly reference: { readonly snapshot: ReferenceVideoSnapshot } | null;
  readonly onOpenPicker: () => void;
  readonly onClear: () => void;
}) {
  if (reference) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-themed px-4 py-3">
        <Sparkles className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
        <span className="min-w-0 flex-1 truncate text-sm text-themed">
          {reference.snapshot.title?.trim() || "Reference attached"}
        </span>
        <button
          type="button"
          onClick={onClear}
          aria-label="Remove this reference"
          className="rounded-md p-1 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onOpenPicker}
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_3%,transparent)]] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <Sparkles className="h-7 w-7 text-themed-dim" />
        <span className="text-sm font-medium text-themed">
          Choose a reference video
        </span>
        <span className="text-xs text-themed-dim">
          Its caption and script load in for you
        </span>
      </button>
      <p className="text-center text-xs text-themed-dim">
        Optional when posting yourself or using an assigned editor. Choose one
        before sending clips to Ripple editors.
      </p>
    </div>
  );
}

// ─── Step ① — campaign ──────────────────────────────────────────────────────

/**
 * The FIRST decision, on both paths (owner, 2026-08-02).
 *
 * Rendered only when there is more than one campaign — `stepsForPath` drops
 * the whole step otherwise, so this component never has to render a
 * one-option list or an empty one.
 *
 * A radio group rather than the `<select>` this used to be inside the
 * platforms step: it is now a screen of its own, and the summary line under
 * each name is what makes the ordering legible — you can see what the choice
 * is about to scope before you make it.
 */
function CampaignStep({
  campaigns,
  campaignId,
  onCampaignChange,
}: {
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  readonly campaignId: string;
  readonly onCampaignChange: (id: string) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="UGC Deal"
      className="max-h-[22rem] space-y-2 overflow-y-auto"
    >
      {campaigns.map((c) => {
        const selected = c.id === campaignId;
        // The SAME predicate the platforms step selects with, so this count
        // can never promise accounts the next screen refuses to offer.
        const live = c.connectedAccounts.filter(composerAccountCanPost).length;
        return (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onCampaignChange(c.id)}
            /* ⛳ THE DEAL'S OWN COLOUR, ITS LOGO, ITS ACCOUNT COUNT AND ITS
               BOOSTED MARK ALL COME FROM `DealOptionRow` NOW. Owner,
               2026-08-27: *"I like the single plan flow step of choosign the
               campagin I like the component you have for that … the dropdown
               needs to be custom with the deal name, logo, and boosted status
               with the deal color aswell, match it to similar to the single
               video plan flow"*. This screen is the one they liked, so it is
               the one that was EXTRACTED — the batch step's dropdown now
               mounts the identical row rather than a second copy of it. The
               rendered result here is unchanged. */
            style={dealEdgeStyle(c.color)}
            className={`relative flex w-full items-center gap-3 overflow-hidden rounded-xl border py-3 pl-4 pr-4 text-left transition-all ${
              selected
                ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                : "border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            <DealEdge />
            <DealOptionRow
              campaign={c}
              accountCount={live}
              meta={c.defaultHashtags?.trim() || null}
            />
            {selected && (
              <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            )}
          </button>
        );
      })}
    </div>
  );
}
// ⛳ THE PLATFORMS STEP LIVES IN `ComposerPlatformsStep.tsx`, AND SO DOES THE
// GLYPH. Both were extracted so batch-post could not grow a second copy; the
// catch-up merge left THIS file's copies in place and dropped the import, which
// is precisely the drift the extraction exists to prevent (and the copy here
// was the newer one — grouped-by-deal accounts, the stale-account reconnect
// path, the "no deal picked" note, the themed Facebook glyph — so the shared
// module took THAT body rather than the other way round).
// Pinned by components/posts/composer/__tests__/advanced-settings-stay-mounted.



/**
 * The Plan flow's one line about the editor.
 *
 * The PLAN path deliberately has no video step, so there is nothing here to
 * upload and no hand-off to offer yet — a button would be a false affordance.
 * What was missing was any mention at all: the owner planned a video and
 * reported *"in the plan flow I didnt see uploading clips nor in the
 * slideout"*. This closes the flow half of that; the slide-out half is the
 * now-always-rendered `SendClipsToEditorButton`.
 *
 * Gated on `canSeeAutoEditingUi` — the ASSIGNED-EDITOR rule (owner: *"dont
 * gate it to plans gate it to people with assigned editors"*), NOT
 * `access.allowed` / `canUseEditing`, which also admits any Pro-tier plan.
 * A creator with no editor is told nothing here rather than being pointed at
 * a control that would refuse them; the slide-out is where that refusal is
 * explained, next to the thing it refuses.
 */
function PlanFlowEditorHandoffNote() {
  const access = useSendClipsAccess();
  if (access.status !== "ready") return null;
  if (!canSeeAutoEditingUi(access.allowed, access.autoEditingEnabled))
    return null;
  return (
    <p
      data-testid="plan-flow-editor-handoff-note"
      className="rounded-lg border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] px-3 py-2 text-xs text-[var(--link)]"
    >
      {`Filming this one yourself? Once it's shot, open the video in your Planner and use "${access.label}" to hand the footage over.`}
    </p>
  );
}

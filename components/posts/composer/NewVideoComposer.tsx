"use client";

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
 */

import {
  PostingPausedNote,
  postingPausedControlProps,
  usePostingPaused,
} from "@/components/PostingPausedGate";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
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
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  canSeeAutoEditingUi,
  FINAL_VIDEO_AREA_TITLE,
  FINAL_VIDEO_AREA_HINT,
  RAW_CLIPS_AREA_TITLE,
  rawClipsAreaHint,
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
import {
  BatchSourceScreen,
  nextStagedRef,
  stagedItemLabel,
  type StagedItem,
} from "@/components/posts/composer/BatchSourceScreen";
import {
  evaluateBatchPlan,
  MAX_BATCH_ITEMS,
  newBatchRunId,
  type BatchPlanGate,
  type BatchSource,
} from "@/lib/planner/batch-plan";
import { resolveItemSource } from "@/lib/planner/batch-plan-run";
import {
  assignMaterial,
  dropMaterial,
  MAX_BATCH_HANDOFF_ITEMS,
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
import { formatHandle } from "@/lib/platform-display";
import {
  COMPOSER_STEP_HINTS,
  COMPOSER_STEP_TITLES,
  blockedReason,
  canAdvance,
  nextStep,
  platformGapMessage,
  previousStep,
  stepIndex,
  stepsForPath,
  type ComposerPath,
  type ComposerStepId,
  type PlatformSettingsGap,
} from "@/lib/planner/composer-steps";
import type { ReferenceVideoSnapshot } from "@/lib/planner/reference-video";

// ─── Wire shapes ────────────────────────────────────────────────────────────

export interface ComposerAccount {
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
}

/**
 * "This account cannot publish, so do not offer it as a target."
 *
 * Both clauses matter: `tokenExpired` is the SAME flag the accounts page
 * renders its "Needs Reconnect" badge from, and `tokenExpiresAt` is the
 * original (still correct for direct providers, merely never true for
 * aggregator rows, which all carry a NULL expiry) local check.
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
  if (account.tokenExpired === true) return true;
  return account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt) <= new Date()
    : false;
}

export interface ComposerCampaign {
  readonly id: string;
  readonly name: string;
  readonly defaultHashtags?: string | null;
  readonly connectedAccounts: ReadonlyArray<ComposerAccount>;
}

export interface NewVideoComposerProps {
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  /** Called after a post is scheduled, so the Planner refetches. */
  readonly onCreated: () => void;
  /** Opens the accounts modal — the only fix for "no accounts connected". */
  readonly onConnectAccounts: () => void;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function PlatformGlyph({ platform }: { readonly platform: string }) {
  const cls = "w-4 h-4";
  switch (platform.toUpperCase()) {
    case "INSTAGRAM":
      return <InstagramIcon className={`${cls} text-[var(--color-instagram)]`} />;
    case "TIKTOK":
      return <TikTokIcon className={`${cls} text-themed`} />;
    case "YOUTUBE":
      return <YouTubeIcon className={cls} />;
    case "FACEBOOK":
      return <FacebookIcon className={`${cls} text-[var(--chart-facebook)]`} />;
    default:
      return <Film className={`${cls} text-themed-dim`} />;
  }
}

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

// ─── Component ──────────────────────────────────────────────────────────────

export function NewVideoComposer({
  campaigns,
  onCreated,
  onConnectAccounts,
}: NewVideoComposerProps) {
  const toast = useToast();

  /** Shared by the clips step, the clips area on the video step, and the
   *  Plan-path fallback note. One fetch (a provider is mounted above on
   *  /posts/create; the hook fetches for itself anywhere else). */
  const clipsAccess = useSendClipsAccess();
  /** POSTING_PAUSED, from the shell provider. Closes the Post path and the
   * final "Schedule it" submit; the Plan path stays open. */
  const postingPausedNow = usePostingPaused();

  const [path, setPath] = useState<ComposerPath | null>(null);
  /**
   * "Require approval before publishing", ON by default.
   *
   * Owner, 2026-08-19: *"this option should be on by defualt, make it opt out
   * instead of opt in"*, and asked where: *"It should only appear in the post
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
  const [requireApproval, setRequireApproval] = useState(true);
  const [step, setStep] = useState<ComposerStepId>("campaign");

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
   * ⛳ AUTO EDITING — THE BATCH'S ONE FORK, AND IT REPLACED A WHOLE SECOND CARD.
   *
   * Owner, 2026-08-23: *"add auto editing step too with a toggle thats on by
   * defualt, for batching combine those 2 options of having vids vs not"* and
   * *"it's on single one already but not on batch for some reason"*.
   *
   * The Plan count screen used to carry a THIRD card, "Videos I already have",
   * which ran its own three screens outside the step machine. It existed for
   * one reason: "Many at once" refused to continue until every video on the
   * board had a clip in it, so a creator holding finished cuts had nowhere to
   * go. The owner read the two cards as duplicates and asked for one of them to
   * be deleted.
   *
   * They were not duplicates — they were one job split by a gate. The gate is
   * gone (`lib/planner/batch-handoff.ts`), and what is left of the difference
   * is exactly this toggle:
   *
   *   ON  (default) the material you add is RAW FOOTAGE. The organiser board
   *                 shows, you say which clips belong to which video, and each
   *                 video's clips go to your editor. This is the old
   *                 "Many at once".
   *   OFF           the material you add is FINISHED VIDEOS, one per planner
   *                 row, staged by upload or by one Google Drive folder scan.
   *                 This is the old "Videos I already have".
   *   either way    you may add NOTHING and still get the rows. That is the new
   *                 capability, and it is the whole reason one card now works.
   *
   * ⚠️ ON BY DEFAULT, but only ever OFFERED to a creator who has an editor.
   * `batchHandsOff` ANDs this with `canSeeAutoEditingUi`, so a creator with no
   * editor assigned never sees the toggle, never sees the organiser, and has
   * nowhere to submit clips — the standing rule, unchanged.
   */
  const [autoEditing, setAutoEditing] = useState(true);

  /**
   * THE FINISHED-VIDEO TRAY — the auto-editing-OFF half of the material step.
   *
   * Straight from the retired third card, which is why it is `StagedItem` and
   * `BatchSourceScreen` rather than a new shape: same staging model, same
   * `MAX_BATCH_ITEMS` ceiling, same one-time Drive folder scan, same per-item
   * `ref` that survives a retry.
   */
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

  const [planItems, setPlanItems] = useState<readonly StagedItem[]>([]);
  const [planSource, setPlanSource] = useState<BatchSource>("upload");
  const [folderUrl, setFolderUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");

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

  /** Hours between one batch item and the next. */
  const [gapHours, setGapHours] = useState(24);

  /** Non-null once the run has finished: the results screen replaces the step. */
  const [outcomes, setOutcomes] = useState<readonly BatchHandoffOutcome[] | null>(
    null,
  );
  const [running, setRunning] = useState(false);

  // ─── Collected values ─────────────────────────────────────────────────────
  const [postId, setPostId] = useState<string | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoName, setVideoName] = useState<string>("");
  const [caption, setCaption] = useState("");
  const [hashtags, setHashtags] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  // Default to tomorrow morning-ish rather than "now": a schedule time must be
  // in the future, and a pre-filled past time is a guaranteed error toast.
  const [scheduledAt, setScheduledAt] = useState(() => localDatetimeIn(60));

  const [reference, setReference] = useState<{
    readonly snapshot: ReferenceVideoSnapshot;
  } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  // The REF is the real lock — two fast clicks both pass a state-only guard.
  const submittingRef = useRef(false);
  const draftingRef = useRef(false);

  // Per-platform settings, keyed by accountId (same shape PlannerSlideout uses).
  const [tiktokByAccount, setTiktokByAccount] = useState<
    Record<string, TikTokSettings>
  >({});
  const [youtubeByAccount, setYoutubeByAccount] = useState<
    Record<string, YouTubeSettings>
  >({});
  const [instagramByAccount, setInstagramByAccount] = useState<
    Record<string, InstagramSettings>
  >({});

  // ─── Derived ──────────────────────────────────────────────────────────────

  const campaign = useMemo(
    () => campaigns.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );

  /** Live accounts for the chosen campaign — the only selectable targets. */
  const availableAccounts = useMemo(
    () =>
      (campaign ? campaign.connectedAccounts : []).filter(
        (a) => !composerAccountIsStale(a),
      ),
    [campaign],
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

  const selectedAccounts = useMemo(
    () => availableAccounts.filter((a) => accountIds.includes(a.id)),
    [availableAccounts, accountIds],
  );

  const tiktokSelected = selectedAccounts.filter(
    (a) => a.platform.toUpperCase() === "TIKTOK",
  );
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
        title: resolveYouTubeTitle({ caption }),
      },
    [youtubeByAccount, caption],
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
  const settingsGaps = useMemo<ReadonlyArray<PlatformSettingsGap>>(() => {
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
  }, [tiktokSelected, tiktokByAccount, youtubeSelected, resolveYouTube]);

  /** Stable identity for the gap SET — the effect's real dependency. */
  const settingsGapKey = settingsGaps
    .map((g) => `${g.reason}:${g.username}`)
    .join("|");

  /**
   * The flow's SHAPE is data-dependent: the campaign step exists only when
   * choosing one is a real decision. Memoised so the "current step fell out of
   * the flow" guard below has stable deps.
   */
  const flowOptions = useMemo(
    () => ({
      campaignCount: campaigns.length,
      // The Plan path's clips step exists only for a creator who can actually
      // hand off — an assigned editor AND their own auto-editing switch on.
      // While the access fetch is in flight this is false, so the flow starts
      // as today's and GAINS a step rather than showing one that leads
      // nowhere. The "current step fell out of the flow" guard below already
      // handles a step list that changes under it.
      //
      // ⛳ A PLAN BATCH ALWAYS HAS THE CLIPS STEP, because in a batch that step
      // is the ORGANISER and the organiser is where the batch's videos come
      // from. Without it a plan batch would have to ask "how many videos?" up
      // front, which is the one question this board exists so nobody has to
      // answer. It is not a hand-off gate: the material attaches to the rows
      // either way (`POST /api/posts/[id]/edit-assets` is ownership-scoped, not
      // editor-scoped), and only the HAND_OFF PATCH is conditional — see
      // `batchHandsOff` below.
      autoEditingAvailable:
        (batch && path === "plan") ||
        (clipsAccess.status === "ready" &&
          canSeeAutoEditingUi(
            clipsAccess.hasAssignedEditor,
            clipsAccess.autoEditingEnabled,
          )),
    }),
    [
      batch,
      campaigns.length,
      clipsAccess.status,
      clipsAccess.hasAssignedEditor,
      clipsAccess.autoEditingEnabled,
      path,
    ],
  );
  const steps = useMemo(
    () => (path ? stepsForPath(path, flowOptions) : []),
    [path, flowOptions],
  );
  /**
   * THE MATERIAL STEP — where a batch's files live, per path.
   *
   * `video` on the Post path (finished videos), `clips` on the Plan path (the
   * organiser). Everything batch-specific keys off this one name rather than
   * repeating the two-way branch at each site.
   */
  const batchStep: ComposerStepId = path === "post" ? "video" : "clips";

  /**
   * ⛳ ONE BOARD SHAPE, SO ONE GATE SERVES BOTH BATCHES.
   *
   * `lib/planner/batch-handoff.ts` measures a batch as videos-plus-material. On
   * the Plan path that is literally the organiser's board. On the Post path each
   * finished video is its own one-file group, so the same function counts the
   * same things and quotes the same sentences. Rebuilding that arithmetic for
   * "the other kind of batch" is how two batches end up with two refusal rules.
   */
  const batchVideos = useMemo<readonly MaterialVideo[]>(
    () =>
      path === "post"
        ? queue.map((q) => ({ id: q.key, materialPaths: [q.key] }))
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
    canSeeAutoEditingUi(
      clipsAccess.hasAssignedEditor,
      clipsAccess.autoEditingEnabled,
    );

  /**
   * Does THIS batch end at an editor? `batchCanHandOff` AND the creator left
   * the toggle on. This is the one boolean the merged material step forks on:
   * true means raw clips and the organiser, false means finished videos and the
   * staging tray.
   */
  const batchHandsOff = batchCanHandOff && autoEditing;

  const batchGate = useMemo<BatchHandoffGate | null>(() => {
    if (!batch) return null;
    // Fail closed ONLY where an editor is actually involved: a null gate is
    // `GATE_UNKNOWN`, and refusing a Post batch because an unrelated editor
    // fetch is in flight would be a wall with nothing behind it.
    if (batchHandsOff && clipsAccess.status !== "ready") return null;
    return {
      allowed: batchHandsOff ? clipsAccess.allowed : true,
      // `null` while the fetch is in flight, which fails OPEN on the day cap
      // exactly as `SendClipsAccessState.remainingPostsToday` documents. The
      // server still charges the cap per row.
      remainingPostsToday: clipsAccess.remainingPostsToday,
    };
  }, [batch, batchHandsOff, clipsAccess]);

  const batchOffer = useMemo(
    () => evaluateBatchHandoff(batchGate, batchVideos, batchMaterial),
    [batchGate, batchVideos, batchMaterial],
  );

  /**
   * The day cap for the finished-video half of the batch, in the shape
   * `evaluateBatchPlan` wants.
   *
   * Read off the SAME `useSendClipsAccess` fetch every other allowance on this
   * surface reads, rather than a second endpoint: one number, one door. `null`
   * while it is in flight, which is `GATE_UNKNOWN` and fails CLOSED — the panel
   * offers no run button until it knows.
   */
  const planBatchGate = useMemo<BatchPlanGate | null>(
    () =>
      clipsAccess.status === "ready"
        ? { remainingPostsToday: clipsAccess.remainingPostsToday }
        : null,
    [clipsAccess.status, clipsAccess.remainingPostsToday],
  );

  /** An upload that is still running, or one that never landed. */
  const queueUploading = queue.some((q) => q.progress !== null);
  const queueBroken = queue.some((q) => q.progress === null && !q.videoId);

  /**
   * The finished-video half's own refusal, from the rule the retired third card
   * already used. A different ceiling (`MAX_BATCH_ITEMS`, 50) because a row
   * carrying a finished cut sends nothing to an editor: the 10-video bound
   * exists for the editor's sake and does not apply here.
   */
  const planOffer = useMemo(
    () =>
      evaluateBatchPlan(
        planBatchGate,
        // ⛳ ONLY A ROW THAT CARRIES A VIDEO COSTS QUOTA. `countPostsCreatedToday`
        // counts rows with a non-null `videoId`, so a row staged with nothing
        // attached is free — and it has to stay free, or planning an empty
        // week would be refused by a cap it never consumes.
        planItems.map((i) => ({ ref: i.ref, hasVideo: Boolean(i.source) })),
      ),
    [planBatchGate, planItems],
  );

  /**
   * ⛳ THE WHOLE BATCH, REFUSED AS ONE THING, BEFORE ANYTHING IS CREATED.
   *
   * One sentence, shown next to the control it blocks. Never N-1 refusals after
   * a partial success: this is evaluated on the step that HOLDS the files, so
   * the batch cannot reach the run at all while it is refused.
   *
   * ⚠️ WHICH rule writes the sentence depends on the material step's fork.
   * Raw clips heading to an editor are measured by
   * `lib/planner/batch-handoff.ts` (10 videos, 4 GB, one clip in one video);
   * finished videos heading nowhere but the planner are measured by
   * `lib/planner/batch-plan.ts` (50 items, the day cap). Two branches, two
   * ceilings, one sentence on screen.
   */
  const batchBlocked: string | null = !batch
    ? null
    : batch && path === "plan" && !batchHandsOff
      ? // ⛳ THE FINISHED-VIDEO BRANCH. A video with nothing IN it is fine —
        // that gate is what the merge removed. A batch with no ITEMS at all is
        // not: on this branch one staged video IS one row, so zero staged
        // videos is zero rows, and letting it through offered "Schedule 0
        // videos" and then a results screen reading "Nothing to send."
        planItems.length === 0
        ? "Add at least one video, or make a row to fill in later."
        : !planOffer.offered
        ? planOffer.detail
        : (planOffer.blocked?.detail ?? null)
      : !batchOffer.offered
        ? batchOffer.detail
        : batchOffer.videoCount === 0
          ? path === "post"
            ? "Add at least one video."
            : // ⚠️ NOT "put some material in it" any more. The board may be
              // empty of clips on purpose; only a board with no VIDEOS on it
              // has nothing to create.
              "Add at least one video to the board."
          : (batchOffer.blocked?.detail ??
            (queueUploading
              ? "Wait for the uploads to finish."
              : queueBroken
                ? "One of these did not upload. Take it out, then try it again."
                : null));

  const state = {
    campaignId,
    // In a POST batch the step machine's "is there a video?" question is
    // answered by the queue. ANY landed upload satisfies it; the rest of the
    // queue's health is `batchBlocked`, which says what to do about it.
    videoId: batch && path === "post"
      ? (queue.find((q) => q.videoId)?.videoId ?? null)
      : videoId,
    caption,
    accountIds,
    scheduledAt,
    settingsGaps,
    // Relaxes exactly one rule — "pick at least one account" on the platforms
    // step. It is how the retired third card's rows (no caption, no accounts)
    // survive inside the step machine. See `ComposerState.batch`.
    batch,
  };
  const isLastStep = path !== null && nextStep(path, step, flowOptions) === null;

  // Auto-pick the only campaign there is — a picker with one option is not a
  // decision, it is a speed bump. This is exactly what lets `stepsForPath`
  // drop the campaign step for that creator without leaving the flow unscoped.
  useEffect(() => {
    if (!campaignId && campaigns.length === 1) setCampaignId(campaigns[0].id);
  }, [campaigns, campaignId]);

  // `campaigns` arrives from a fetch and can change mid-flow (a refetch, a
  // campaign created in another tab). If that removes the step we are standing
  // on, `stepIndex` goes to -1 and `nextStep` returns null — which would make
  // Continue read "Schedule it" and SUBMIT. Snap back to the first step
  // instead; it is the only step guaranteed to exist.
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
  const hashtagsTouchedRef = useRef(false);
  useEffect(() => {
    if (hashtagsTouchedRef.current) return;
    setHashtags(campaign?.defaultHashtags?.trim() ?? "");
  }, [campaign]);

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
    if (settingsGapKey) setAdvancedOpen(true);
  }, [settingsGapKey]);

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
          toast.error("Too many requests — wait a moment and try again.");
        } else {
          const body = await safeJson<{ error?: string }>(res);
          toast.error(body?.error ?? "Couldn't start a new post.");
        }
        return null;
      }
      const draft = await safeJson<{ id?: string }>(res);
      if (!draft?.id) {
        toast.error("Couldn't start a new post.");
        return null;
      }
      setPostId(draft.id);
      return draft.id;
    } catch {
      toast.error("Network error starting a new post.");
      return null;
    } finally {
      draftingRef.current = false;
    }
  }, [postId, campaignId, toast]);

  const resetAll = useCallback(() => {
    setPath(null);
    setStep("campaign");
    setPostId(null);
    setVideoId(null);
    setVideoName("");
    setCaption("");
    // Re-seed rather than blank: `campaignId` deliberately SURVIVES a reset
    // (creators post to the same campaign over and over), so the seeding
    // effect below cannot re-fire — its only dep is `campaign`, which did not
    // change. Blanking here is what used to make the SECOND post of a session
    // silently lose the campaign's default hashtags.
    setHashtags(campaign?.defaultHashtags?.trim() ?? "");
    hashtagsTouchedRef.current = false;
    setAccountIds([]);
    setScheduledAt(localDatetimeIn(60));
    setReference(null);
    setUploadPct(0);
    setAdvancedOpen(false);
    setTiktokByAccount({});
    setYoutubeByAccount({});
    setInstagramByAccount({});
    setCountFor(null);
    setBatch(false);
    setQueue([]);
    setStaged([]);
    setBoard([]);
    // The merged material step's other half, and its toggle. `autoEditing`
    // goes back to ON because that is the DEFAULT, not the last answer: a
    // creator who switched it off for one batch is not switching it off for
    // every batch after it.
    setAutoEditing(true);
    setPlanItems([]);
    setPlanSource("upload");
    setFolderUrl("");
    setScanError("");
    setGapHours(24);
    setOutcomes(null);
    // ⛳ A FRESH BATCH IS A FRESH IDENTITY. Every staged item is gone, so the
    // next batch's refs are new and could not collide with the old claims
    // anyway — but carrying a spent id forward would make "which run is this"
    // unanswerable from the row.
    batchRunIdRef.current = "";
  }, [campaign]);

  // ─── Upload ───────────────────────────────────────────────────────────────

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

  const addQueueFiles = useCallback(
    (files: readonly File[]) => {
      // The cap is the batch gate's own, so the queue can never build a batch
      // `evaluateBatchHandoff` would then refuse for a reason the creator
      // watched themselves create.
      const room = MAX_BATCH_HANDOFF_ITEMS - queue.length;
      if (room <= 0) return;
      if (files.length > room) {
        toast.error(
          `One batch carries at most ${MAX_BATCH_HANDOFF_ITEMS} videos. The first ${room} went in.`,
        );
      }
      for (const file of files.slice(0, room)) {
        stagedKeyRef.current += 1;
        const key = `queued-${stagedKeyRef.current}`;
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
    },
    [patchQueue, queue.length, toast],
  );

  const removeQueueItem = useCallback(
    (key: string) => setQueue((prev) => prev.filter((q) => q.key !== key)),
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

  const addBoardVideo = useCallback(
    () => setBoard((prev) => [...prev, newMaterialVideo(prev)]),
    [],
  );

  /** The material goes back to the pile, never in the bin: the creator can
   *  re-file it in one press, and losing it to a mis-click is the worse
   *  failure. `removeMaterialVideo` is where that rule lives. */
  const removeBoardVideo = useCallback(
    (videoId: string) => setBoard((prev) => removeMaterialVideo(prev, videoId)),
    [],
  );

  // ─── Batch: the finished-video tray (auto editing OFF) ────────────────────

  /**
   * Straight from the retired third card. DELIBERATELY NOT TRUNCATED at
   * `MAX_BATCH_ITEMS`: dropping the extras silently discards files the creator
   * picked on purpose and makes the "too many" rule unreachable. Staging the
   * 51st and refusing the batch as ONE thing ("take out 1") says the same thing
   * once, where the fix is.
   */
  /**
   * ⛳ ONE PLANNER ROW WITH NOTHING ATTACHED. The tray's answer to the
   * organiser board's "New video", and what makes the material step genuinely
   * optional on this branch — the only branch a creator with no editor sees.
   *
   * No `source`, so nothing uploads, nothing imports, and no day cap is
   * charged. `runPlanItem` guards every upload on that field already.
   */
  const addEmptyPlanRow = useCallback(
    () =>
      setPlanItems((prev) => [
        ...prev,
        { ref: nextStagedRef(), filename: "" },
      ]),
    [],
  );

  const addPlanFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    setPlanItems((prev) => [
      ...prev,
      ...Array.from(files).map((file) => ({
        ref: nextStagedRef(),
        source: "upload" as const,
        filename: file.name,
        file,
      })),
    ]);
  }, []);

  const removePlanItem = useCallback((ref: string) => {
    setPlanItems((prev) => prev.filter((i) => i.ref !== ref));
  }, []);

  /**
   * ONE-TIME Drive folder scan — not the watched folder, which lives in
   * Accounts. Ported unchanged from the retired third card so the capability
   * survives the merge rather than being quietly dropped with the card.
   */
  const scanFolder = useCallback(async () => {
    setScanError("");
    setScanning(true);
    try {
      const res = await fetch("/api/videos/from-drive-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderUrl }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        files?: { id: string; name: string }[];
        truncated?: boolean;
        error?: unknown;
      };
      if (!res.ok) {
        setScanError(
          typeof body.error === "string"
            ? body.error
            : "Couldn't read that folder. Make sure it is shared with anyone who has the link.",
        );
        return;
      }
      const found = body.files ?? [];
      if (found.length === 0) {
        setScanError("No videos in that folder.");
        return;
      }
      // ⚠️ THE SCAN IS CAPPED AND A HAND-PICKED UPLOAD IS NOT. 51 files chosen
      // one by one is a mistake worth naming; a shared folder holding 300 cuts
      // is not a mistake, it is a folder.
      setPlanItems(
        found.slice(0, MAX_BATCH_ITEMS).map((f) => ({
          ref: nextStagedRef(),
          source: "drive" as const,
          filename: f.name,
          driveFileId: f.id,
        })),
      );
      if (body.truncated) {
        toast.warning(
          "That folder is very large, so only the first pages were read.",
        );
      } else if (found.length > MAX_BATCH_ITEMS) {
        toast.warning(
          `That folder has ${found.length} videos. The first ${MAX_BATCH_ITEMS} were staged.`,
        );
      }
    } catch {
      setScanError("Network error reading that folder.");
    } finally {
      setScanning(false);
    }
  }, [folderUrl, toast]);

  // ─── Batch: the run ───────────────────────────────────────────────────────

  /**
   * The batch, resolved into the items the run will walk, in board order.
   *
   * `ref` is the client's stable per-item key — the same one
   * `retryableHandoffRefs` hands back, so a retry re-runs the item it names and
   * never the one that happens to sit at that index now.
   */
  const batchItems = useMemo(() => {
    if (path === "post") {
      return queue.map((q) => ({
        ref: q.key,
        label: q.filename,
        videoId: q.videoId,
        files: [] as readonly File[],
        // Declared so all three branches are ONE shape, as the note below
        // promises. A Post batch is finished videos by definition, so it never
        // carries a tray source.
        source: undefined as BatchSource | undefined,
        file: undefined as File | undefined,
        driveFileId: undefined as string | undefined,
      }));
    }
    // ⛳ THE PLAN PATH'S TWO SHAPES, ONE ITEM MODEL. Auto editing ON reads the
    // organiser board (raw clips, matched per video); OFF reads the finished
    // video tray (one staged cut per row). Everything downstream — the labels,
    // the results screen, the retry — sees the same `ref` + `label` shape, so
    // only `runPlanItem` has to know which kind it is holding.
    if (!batchHandsOff) {
      return planItems.map((it, i) => ({
        ref: it.ref,
        // `stagedItemLabel` so a row with nothing attached is called the same
        // thing on the results screen as it was in the tray.
        label: stagedItemLabel(it, i),
        videoId: null as string | null,
        files: [] as readonly File[],
        source: it.source,
        file: it.file,
        driveFileId: it.driveFileId,
      }));
    }
    const fileByPath = new Map(staged.map((m) => [m.storagePath, m.file]));
    return board.map((v, i) => ({
      ref: v.id,
      label: `Video ${i + 1}`,
      videoId: null as string | null,
      files: v.materialPaths
        .map((pth) => fileByPath.get(pth))
        .filter((f): f is File => Boolean(f)),
      source: undefined as BatchSource | undefined,
      file: undefined as File | undefined,
      driveFileId: undefined as string | undefined,
    }));
  }, [path, queue, staged, board, batchHandsOff, planItems]);

  /**
   * ⛳ "video" OR "row" — SAY WHICH ONE IS ACTUALLY THERE.
   *
   * The tray can now hold rows with nothing attached, and offering those as
   * "Schedule 2 videos" is a lie on the one control that commits the batch.
   * Same rule the tray's own count line uses: every item carries something, or
   * they are rows. The hand-off branch is unaffected: a board video is called
   * "Video 1" whether or not it has clips in it, and it has its own label.
   */
  const batchNoun = useMemo(
    () =>
      batchItems.every((i) => i.videoId || i.source || i.files.length > 0)
        ? "video"
        : "row",
    [batchItems],
  );

  const batchLabels = useMemo(
    () => Object.fromEntries(batchItems.map((i) => [i.ref, i.label])),
    [batchItems],
  );

  /**
   * The body every batch row shares — the caption, the hashtags, the targets
   * and the per-platform settings the single flow collected on the very same
   * steps. One object, so a batch row and a single row are the same post.
   */
  const batchCommonBody = useCallback((): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      description: caption,
      hashtags: hashtags.trim() ? hashtags.trim() : null,
    };
    if (campaignId) body.campaignId = campaignId;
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
    return body;
  }, [
    caption,
    campaignId,
    hashtags,
    instagramByAccount,
    instagramSelected,
    resolveYouTube,
    tiktokByAccount,
    tiktokSelected,
    youtubeSelected,
  ]);

  /**
   * ONE finished video → ONE post, in ONE atomic request.
   *
   * `POST /api/posts` writes the row, its targets and its publish job together,
   * so a failure here commits NOTHING and `ROW_FAILED` is the honest code: a
   * retry cannot duplicate anything. That is why this path does not use the
   * draft-then-PATCH sequence the Plan batch below has to use.
   */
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
            ...batchCommonBody(),
            videoId: item.videoId,
            accountIds,
            scheduledAt: at.toISOString(),
            creatorRequireApproval: requireApproval,
          }),
        });
        if (res.ok) {
          const created = await safeJson<{ id?: string }>(res);
          return { ref: item.ref, status: "created", postId: created?.id ?? "" };
        }
        const body = await safeJson<{ error?: unknown }>(res);
        // A 400 answers with `fieldErrors`, an OBJECT — never render it as a
        // sentence.
        const message =
          typeof body?.error === "string"
            ? body.error
            : "Ripple could not create this post.";
        if (res.status === 429) return fail("RATE_LIMITED", message);
        if (res.status === 403) return fail("DAY_CAP_REACHED", message);
        // POSTING_PAUSED answers 410 AFTER the row is written, so the row
        // EXISTS and we cannot see its id. `UNKNOWN_COMMIT` is exactly that
        // state, and it is deliberately not retryable.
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
    [accountIds, batchCommonBody, requireApproval],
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
        readonly source?: BatchSource;
        readonly file?: File;
        readonly driveFileId?: string;
      },
      at: Date,
    ): Promise<BatchHandoffOutcome> => {
      /**
       * ⛳ SOURCE FIRST, ROW SECOND — the finished-video branch only.
       *
       * A row is committed the moment `POST /api/posts/draft` answers, and from
       * there this function may never report `failed` again. So a finished cut
       * has to become a `videoId` BEFORE the row exists: an upload that dies
       * after the row was minted would otherwise leave an empty planner row
       * with no way to report it as a failure. This is the same phase order the
       * retired third card used, and the same shared resolver, so an upload and
       * a Drive import behave identically here and there.
       */
      let finishedVideoId: string | null = null;
      if (item.source) {
        const sourced = await resolveItemSource(
          { source: item.source, file: item.file, driveFileId: item.driveFileId },
          {
            uploadVideo: (file, onProgress, signal) =>
              uploadVideoFile(file, { onProgress, signal }),
            fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
            isCancelled: isUploadCancelled,
          },
          () => {},
          undefined,
        );
        if (!sourced.ok) {
          return {
            ref: item.ref,
            status: "failed",
            phase: "upload",
            code:
              sourced.code === "RATE_LIMITED"
                ? "RATE_LIMITED"
                : sourced.code === "CANCELLED"
                  ? "CANCELLED"
                  : "UPLOAD_FAILED",
            message: sourced.message,
          };
        }
        finishedVideoId = sourced.videoId;
      }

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
            ...(campaignId ? { campaignId } : {}),
            items: [
              {
                ref: item.ref,
                scheduledAt: at.toISOString(),
                // Set AT CREATION rather than by the PATCH below, so the row
                // never exists without its video: the day cap counts rows that
                // carry one, and a PATCH that failed used to lose it.
                ...(finishedVideoId ? { videoId: finishedVideoId } : {}),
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

      for (const file of item.files) {
        try {
          await uploadEditAssetFile(id, file);
        } catch {
          return landed(
            `${file.name} did not upload, so this one was not sent. Open the row to add it.`,
          );
        }
      }

      try {
        const res = await fetch(`/api/posts/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...batchCommonBody(),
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
            ...(accountIds.length > 0
              ? { postToAccountIds: accountIds }
              : {}),
            scheduledAt: at.toISOString(),
          }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: unknown }>(res);
          return landed(
            typeof body?.error === "string"
              ? body.error
              : "The row was created but its caption and accounts did not save. Open it to finish.",
          );
        }
      } catch {
        return landed(
          "The row was created but its caption and accounts did not save. Open it to finish.",
        );
      }

      if (!batchHandsOff) return landed();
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
      if (item.files.length === 0) return plannedOnly();

      try {
        const res = await fetch(`/api/posts/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ footageAction: "HAND_OFF" }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: unknown }>(res);
          return landed(
            typeof body?.error === "string"
              ? body.error
              : "The row was created but it did not reach your editor. Send it from the row.",
          );
        }
      } catch {
        return landed(
          "The row was created but it did not reach your editor. Send it from the row.",
        );
      }
      return landed();
    },
    [accountIds, batchCommonBody, batchHandsOff, campaignId],
  );

  /**
   * Run the batch, or just the refs a retry named.
   *
   * ⛳ NOTHING IS CREATED WHILE `batchBlocked` IS SET — that check happens on
   * the step that holds the files, so the whole batch is refused as ONE thing
   * before this function can be reached. What CAN happen here is a partial
   * success, which is why every item gets its own outcome instead of one toast.
   */
  const runBatch = useCallback(
    async (only?: readonly string[]) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setRunning(true);
      try {
        const items = only
          ? batchItems.filter((i) => only.includes(i.ref))
          : batchItems;
        const start = new Date(scheduledAt).getTime();
        const results: BatchHandoffOutcome[] = [];
        for (const item of items) {
          // The SPACING IS KEYED TO THE ITEM'S PLACE IN THE BATCH, not to its
          // place in this run: a retry of item 4 must land on slot 4's time,
          // not on the start time.
          const slot = batchItems.findIndex((b) => b.ref === item.ref);
          // A long batch can outlive its own start time. The floor keeps the
          // server's "must be in the future" rule from failing the tail.
          const at = new Date(
            Math.max(start + slot * gapHours * 3_600_000, Date.now() + 5 * 60_000),
          );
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
    [batchItems, gapHours, path, runPlanItem, runPostItem, scheduledAt],
  );

  // ─── Reference picker ─────────────────────────────────────────────────────

  const openPicker = useCallback(async () => {
    // InspirationPickerPanel requires a non-null postId — it PATCHes the
    // attach itself. So the draft has to exist before it can open.
    const id = await ensureDraft();
    if (!id) return;
    setPickerOpen(true);
  }, [ensureDraft]);

  // ─── Finish ───────────────────────────────────────────────────────────────

  const handleFinish = useCallback(async () => {
    if (submittingRef.current) return;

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
      preflightError("Pick at least one account.");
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
    const when = new Date(scheduledAt);
    if (Number.isNaN(when.getTime()) || when <= new Date()) {
      preflightError("Pick a schedule time in the future.");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const id = await ensureDraft();
      if (!id) return;

      const body: Record<string, unknown> = {
        description: caption,
        hashtags: hashtags.trim() ? hashtags.trim() : null,
        postToAccountIds: accountIds,
        scheduledAt: when.toISOString(),
      };
      if (campaignId) body.campaignId = campaignId;
      // POST path only. The Plan flow never renders the toggle, so sending its
      // default from there would arm a hold the creator was never asked about.
      if (path === "post") body.creatorRequireApproval = requireApproval;
      if (videoId) body.videoId = videoId;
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

      const res = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await safeJson<{ error?: string }>(res);
        toast.error(err?.error ?? "Couldn't schedule the post.");
        return;
      }
      toast.success(
        videoId ? "Scheduled — Ripple will post it for you." : "Added to your planner.",
      );
      resetAll();
      onCreated();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Network error scheduling the post.",
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    accountIds,
    caption,
    campaignId,
    ensureDraft,
    hashtags,
    instagramByAccount,
    instagramSelected,
    onCreated,
    preflightError,
    resetAll,
    resolveYouTube,
    scheduledAt,
    settingsGaps,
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
    const from = path;
    resetAll();
    setCountFor(from);
  }, [flowOptions, path, resetAll, step]);

  /**
   * Enter a path on ITS first step — which is `campaign` unless it was dropped
   * for having nothing to decide. Never hard-code `video`.
   *
   * `many` is answered on the count screen and decided BEFORE the step list is
   * read, because a Plan batch's step list differs (see `flowOptions`).
   */
  const startPath = useCallback(
    (p: ComposerPath, many: boolean) => {
      setPath(p);
      setBatch(many);
      setCountFor(null);
      setStep(
        stepsForPath(p, {
          ...flowOptions,
          autoEditingAvailable:
            (many && p === "plan") || flowOptions.autoEditingAvailable,
        })[0],
      );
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
          <PathCard
            icon={<Layers className="h-4 w-4" />}
            title="Many at once"
            subtitle={
              many
                ? "Upload finished videos and space them out"
                : // ⛳ ONE BATCH ANSWER NOW, so this sentence has to cover both
                  // of the old ones. "Add the footage now or later" IS the
                  // merge: the material step no longer demands anything.
                  "Several videos in one go. Add the footage now or later."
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
              MAX_BATCH_ITEMS of them, and rows with nothing attached at all.
              The fork is the auto-editing toggle on the material step — see
              `autoEditing`. */}
        </div>
        {/* ⚠️ REMOVED 2026-08-21. This slot used to print "You have no editor
            assigned yet, so these stay in your planner with their material on
            them" to a creator with no assignment. Owner: *"make sure if theres
            no editors assigned to creators htey dont see a place to submit
            clips for videos to be edited across all surfaces"*. Naming an
            editor they do not have, on a screen with no editing control left
            on it, is a mention of a surface that no longer exists for them.

            The batch itself is UNCHANGED and still works: it sorts material
            into planner rows, which is what it does for everyone. Nothing is
            handed anywhere (`batchHandsOff` is false without an assignment),
            so there is no missing outcome left to explain. */}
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
  const batchBlockHere = batch && step === batchStep ? batchBlocked : null;

  /** Batch mode re-words two steps. Everything else reads the same on both
   *  answers, which is the point of riding the same step machine. */
  const batchTitle =
    !batch
      ? null
      : step === batchStep
        ? path === "post"
          ? "Add your videos"
          : batchHandsOff
            ? "Sort your material into videos"
            : "Add the videos you want to plan"
        : step === "schedule"
          ? "When should they go out?"
          : step === "platforms"
            ? "Where should they post?"
            : null;
  const batchHint =
    !batch
      ? null
      : step === batchStep
        ? path === "post"
          ? "One post per file. Ripple spaces them out for you."
          : batchHandsOff
            ? "Drop everything you shot, then say which clips belong to which video. A video you have not filmed yet can stay empty."
            : "One planner row per video. Add them now, or make the rows and come back when they are ready."
        : step === "schedule"
          ? "The first one goes out at this time. The rest follow the gap you pick."
          : step === "platforms"
            ? // ⛳ SAYS THE STEP IS OPTIONAL, because as of the batch merge it
              // is — `ComposerState.batch` drops the "pick at least one" rule so
              // the rows the retired third card used to make (no caption, no
              // accounts) can be made here. A Continue that is enabled with
              // nothing picked, on a screen that does not say why, reads as a
              // bug.
              "Optional. Pick the accounts now, or leave it and choose them on each row later."
            : null;

  /** `Sun 24 Aug, 09:00` for the row that will publish then. */
  const batchTimeLabel = (index: number): string | null => {
    const start = new Date(scheduledAt);
    if (Number.isNaN(start.getTime())) return null;
    return new Date(
      start.getTime() + index * gapHours * 3_600_000,
    ).toLocaleString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div className="mx-auto w-full max-w-2xl py-4 sm:py-6">
      {/* Progress — dots, not a wizard chrome bar. Gone once the batch has
          run: there is nothing left to walk, and a Back button that could
          re-send ten posts is a trap. */}
      {!outcomes && (
      <div className="mb-3 flex items-center gap-3">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex min-h-11 sm:min-h-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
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
        <p className="mt-0.5 text-[13px] text-themed-muted">
          {outcomes
            ? "One line per video. Anything that did not make it says why."
            : (batchHint ?? COMPOSER_STEP_HINTS[step])}
        </p>
        {/* Owner 2026-08-03: "there's no step for me to upload the video... I
            think that's a bug." Resolved as NOT a bug — the Plan flow plans
            first and films later by design (`reference` only ever appears in
            PLAN_TAIL, never POST_TAIL) — but the absence read as broken with
            no copy to say otherwise. This is the one line that makes it read
            as intentional. */}
        {step === "reference" && (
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
              onCampaignChange={(id) => {
                setCampaignId(id);
                // A different campaign means a different account roster —
                // keeping the old ids would carry a selection the new
                // campaign may not even own.
                setAccountIds([]);
              }}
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
                  items={queue.map((q, i) => ({
                    ...q,
                    goesOut: batchTimeLabel(i),
                  }))}
                  onAdd={addQueueFiles}
                  onRemove={removeQueueItem}
                  blocked={batchBlockHere}
                />
              ) : (
                <UploadArea
                  testId="composer-final-video-area"
                  title={FINAL_VIDEO_AREA_TITLE}
                  hint={FINAL_VIDEO_AREA_HINT}
                >
                  <VideoStep
                    videoId={videoId}
                    videoName={videoName}
                    uploading={uploading}
                    uploadPct={uploadPct}
                    fileInputRef={fileInputRef}
                    onPick={(f) => void handleFile(f)}
                    onCancel={() => uploadAbortRef.current?.abort()}
                    onClear={() => {
                      setVideoId(null);
                      setVideoName("");
                    }}
                  />
                </UploadArea>
              )}

              {/* ── Require approval, ON by default ──────────────────────
                  It sits on THIS step because this is the step that produces
                  the file the hold would hold. Only the POST path has it. */}
              <Toggle
                checked={requireApproval}
                onChange={setRequireApproval}
                tone="blue"
                size="sm"
                className="rounded-xl border border-themed px-3 py-2.5 !mx-0"
                testId="composer-require-approval"
                label="Require approval before publishing"
                description={
                  // A batch arms this on EVERY row it creates, so the sentence
                  // has to say so. One post's wording on ten posts reads like
                  // a per-row control that is not there.
                  batch
                    ? requireApproval
                      ? "On: Ripple holds every one of these at Pending approval. Each publishes once you approve it here, or someone approves it through its review link."
                      : "Off: Ripple publishes these at their scheduled times without waiting for anyone."
                    : requireApproval
                      ? "On: Ripple holds this post at Pending approval. It publishes once you approve it here, or someone approves it through this post's review link."
                      : "Off: Ripple publishes this post at its scheduled time without waiting for anyone."
                }
              />

              {/* NO raw-clips area here. The `video` step is POST-ONLY
                  (POST_TAIL has "video", PLAN_TAIL has "reference" + "clips"
                  in its place — lib/planner/composer-steps.ts), so anything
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
          {/* ⛳ THE MERGED MATERIAL STEP. One step, one toggle, two bodies.
              This is what replaced the Plan count screen's third card — see
              `autoEditing` for the whole argument. */}
          {step === "clips" && batch && (
            <div className="space-y-4">
              {/* ── Auto editing, ON by default ──────────────────────────
                  Owner: *"add auto editing step too with a toggle thats on by
                  defualt"* and *"it's on single one already but not on batch
                  for some reason"*.

                  ⚠️ RENDERED ONLY WHEN THERE IS AN EDITOR TO SEND TO. A
                  creator with nobody assigned must not see anywhere to submit
                  clips on any surface, so this is absent rather than disabled —
                  and with it absent `batchHandsOff` is false, which puts them
                  on the finished-video body with no clips control at all. */}
              {batchCanHandOff && (
                <Toggle
                  checked={autoEditing}
                  onChange={setAutoEditing}
                  tone="blue"
                  size="sm"
                  className="rounded-xl border border-themed px-3 py-2.5 !mx-0"
                  testId="composer-batch-auto-editing"
                  label={
                    clipsAccess.editorName
                      ? `Send these to ${clipsAccess.editorName}`
                      : "Send these to my editor"
                  }
                  description={
                    autoEditing
                      ? "On: add your raw footage and say which clips belong to which video. Each video goes to your editor with its own clips. You can leave a video empty and film it later."
                      : "Off: add videos that are already finished, one per row. Nothing goes to your editor."
                  }
                />
              )}

              {batchHandsOff ? (
                <BatchOrganiseScreen
                  material={staged}
                  videos={board}
                  onAdd={addStagedFiles}
                  onRemove={removeStagedFile}
                  onAssign={assignStagedFile}
                  onNewVideo={addBoardVideo}
                  onRemoveVideo={removeBoardVideo}
                  blocked={batchBlockHere}
                />
              ) : (
                /* The retired third card's own screen, reused rather than
                   rebuilt: same staging model, same MAX_BATCH_ITEMS ceiling,
                   same one-time Drive folder scan. Its footer is suppressed
                   because the composer's own Back and Continue drive this
                   step — one navigation control, never two. */
                <BatchSourceScreen
                  source={planSource}
                  onSource={setPlanSource}
                  items={planItems}
                  onAddEmptyRow={addEmptyPlanRow}
                  onAddFiles={addPlanFiles}
                  onRemove={removePlanItem}
                  folderUrl={folderUrl}
                  onFolderUrl={setFolderUrl}
                  scanning={scanning}
                  scanError={scanError}
                  onScan={() => void scanFolder()}
                  blocked={batchBlockHere}
                  onOpenDriveAutoPost={onConnectAccounts}
                />
              )}
            </div>
          )}

          {step === "clips" && !batch && (
            <UploadArea
              testId="composer-clips-step-area"
              title={RAW_CLIPS_AREA_TITLE}
              hint={rawClipsAreaHint(clipsAccess.editorName)}
            >
              {/* MANY files, mixed types — not the one-video picker this step
                  used to render. Owner, 2026-08-19: *"for editing people are
                  going to upload multiple clips, videos, images, sounds, etc"*
                  and *"theres not even an option to drag files to upload to
                  send to editor"*. The single-video attach prop went with
                  it: the assets ARE the hand-off now, so there is no one video
                  id to pin onto the post first. */}
              <ClipsHandoffPanel postId={postId} ensurePostId={ensureDraft}>
                <SendClipsToEditorButton
                  postId={postId}
                  ensurePostId={ensureDraft}
                  creativePhase="NOT_STARTED"
                  hasVideo={false}
                  size="panel"
                />
              </ClipsHandoffPanel>
            </UploadArea>
          )}

          {step === "reference" && (
            <ReferenceStep
              reference={reference}
              onOpenPicker={() => void openPicker()}
              onClear={() => setReference(null)}
            />
          )}

          {/* Caption AND hashtags — one step, one Continue (owner,
              2026-08-02). They are one thought and they publish as one blob:
              the hashtags are appended to the description at posting time. */}
          {step === "caption" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="composer-caption"
                  className="block text-xs font-medium text-themed-muted"
                >
                  Caption
                </label>
                <textarea
                  id="composer-caption"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  rows={6}
                  maxLength={2200}
                  placeholder="Say something about this video…"
                  aria-label="Caption"
                  className="w-full resize-y rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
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
            <PlatformsStep
              hasCampaigns={campaigns.length > 0}
              accounts={availableAccounts}
              staleAccounts={staleAccounts}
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
              resolveYouTube={resolveYouTube}
              instagramByAccount={instagramByAccount}
              setTiktokByAccount={setTiktokByAccount}
              setYoutubeByAccount={setYoutubeByAccount}
              setInstagramByAccount={setInstagramByAccount}
            />
          )}

          {step === "schedule" && (
            <div className="space-y-3">
              <DateTimePicker
                value={scheduledAt}
                onChange={setScheduledAt}
                min={localDatetimeIn(5)}
              />
              {/* ⛳ ONE GAP, NOT N DATES. A batch of ten asked for ten
                  date pickers is the long form this composer replaced; the
                  creator picks when the first one goes and how far apart the
                  rest sit, and every row shows the time it landed on. */}
              {batch && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="composer-batch-gap"
                    className="block text-xs font-medium text-themed-muted"
                  >
                    Gap between them
                  </label>
                  <select
                    id="composer-batch-gap"
                    value={gapHours}
                    onChange={(e) => setGapHours(Number(e.target.value))}
                    data-testid="composer-batch-gap"
                    className="w-full rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3 text-sm text-themed"
                  >
                    <option value={1}>1 hour apart</option>
                    <option value={3}>3 hours apart</option>
                    <option value={6}>6 hours apart</option>
                    <option value={12}>12 hours apart</option>
                    <option value={24}>1 day apart</option>
                    <option value={48}>2 days apart</option>
                    <option value={168}>1 week apart</option>
                  </select>
                  <p className="text-xs text-themed-dim">
                    {batchItems.length > 0
                      ? `${batchItems.length === 1 ? "1 video" : `${batchItems.length} videos`}, from ${batchTimeLabel(0) ?? "your start time"} to ${batchTimeLabel(batchItems.length - 1) ?? "the end"}.`
                      : "Nothing to space out yet."}
                  </p>
                </div>
              )}
              <p className="text-xs text-themed-dim">
                {batch
                  ? "Times are in your timezone. You can move any of them later by dragging its row in the Planner."
                  : "Times are in your timezone. You can move it later by dragging the row in the Planner."}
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

        {!outcomes && (
        <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-themed pt-5">
          {blocked && (
            <span className="mr-auto text-xs text-themed-dim">{blocked}</span>
          )}
          {isLastStep && <PostingPausedNote className="mr-auto" />}
          <Button
            type="button"
            variant="primary"
            onClick={goNext}
            // Only the LAST step publishes ("Schedule it"). Gating every step
            // would strand a creator mid-flow, and walking the flow is exactly
            // what maintenance mode keeps open.
            requiresPosting={isLastStep}
            disabled={
              !canAdvance(step, state) ||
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
                  ? `Sending ${batchItems.length} ${batchNoun}${batchItems.length === 1 ? "" : "s"}…`
                  : "Scheduling…"}
              </span>
            ) : isLastStep ? (
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4" />
                {!batch
                  ? "Schedule it"
                  : batchHandsOff
                    ? batchHandoffLabel(batchItems.length, clipsAccess.editorName)
                    : `Schedule ${batchItems.length} ${batchNoun}${
                        batchItems.length === 1 ? "" : "s"
                      }`}
              </span>
            ) : (
              "Continue"
            )}
          </Button>
        </div>
        )}
      </Card>

      {/* The reference picker — its own slide-out, opened from step ①. */}
      {postId && (
        <InspirationPickerPanel
          postId={postId}
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          campaignId={campaignId || null}
          // This composer IS a campaign flow — a campaign is chosen as one of
          // its steps. So the picker keeps its campaign + niche tabs even
          // before that step is reached, and says "no campaign picked yet"
          // rather than hiding two tabs the user is about to want.
          //
          // With NO campaigns at all there is nothing to scope by and nothing
          // the user can do about it from here, so the two tabs would be a
          // permanent apology — show the plain catalogue instead.
          campaignScoped={campaigns.length > 0}
          // The campaign lives at the PLATFORMS step, three steps after the
          // reference step this picker opens from (PLAN_STEPS,
          // lib/planner/composer-steps.ts) — and while the slideout is open
          // that control is not even on screen. Handing the picker the list
          // plus the setter lets the campaign be chosen where it is needed;
          // it writes the SAME `campaignId` the platforms step reads, so the
          // choice is already made when the user gets there. Without this the
          // two campaign tabs are unreachable for anyone with 2+ campaigns
          // (with exactly one, the auto-select above has already chosen).
          campaignOptions={campaigns}
          onCampaignChange={(id) => {
            setCampaignId(id);
            // Accounts belong to a campaign — the same reset the platforms
            // step does, so a switch can never leave a foreign account picked.
            setAccountIds([]);
          }}
          onPicked={(update) => {
            setReference({ snapshot: update.snapshot });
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
function UploadArea({
  testId,
  title,
  hint,
  children,
}: {
  readonly testId: string;
  readonly title: string;
  readonly hint: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className="rounded-md border border-themed p-3"
    >
      <h3 className="text-[13px] font-medium text-themed">{title}</h3>
      <p className="mt-0.5 mb-2.5 text-[12px] text-themed-dim">{hint}</p>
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
  onCancel,
  onClear,
}: {
  readonly videoId: string | null;
  readonly videoName: string;
  readonly uploading: boolean;
  readonly uploadPct: number;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onPick: (file: File) => void;
  readonly onCancel: () => void;
  readonly onClear: () => void;
}) {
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
    <>
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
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
    </>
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
        Not sure yet? Skip this — you can add one from the row later.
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
      aria-label="Campaign"
      className="max-h-[22rem] space-y-2 overflow-y-auto"
    >
      {campaigns.map((c) => {
        const selected = c.id === campaignId;
        // The SAME predicate the platforms step selects with, so this count
        // can never promise accounts the next screen refuses to offer.
        const live = c.connectedAccounts.filter(
          (a) => !composerAccountIsStale(a),
        ).length;
        const defaults = c.defaultHashtags?.trim();
        return (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onCampaignChange(c.id)}
            className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all ${
              selected
                ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                : "border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-themed">
                {c.name}
              </span>
              <span className="block truncate text-xs text-themed-dim">
                {live === 1 ? "1 account" : `${live} accounts`}
                {defaults ? ` · ${defaults}` : ""}
              </span>
            </span>
            {selected && (
              <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─── Step ④ — platforms ─────────────────────────────────────────────────────

function PlatformsStep({
  hasCampaigns,
  accounts,
  staleAccounts,
  accountIds,
  onToggleAccount,
  onConnectAccounts,
  advancedOpen,
  onToggleAdvanced,
  tiktokSelected,
  youtubeSelected,
  instagramSelected,
  tiktokByAccount,
  resolveYouTube,
  instagramByAccount,
  setTiktokByAccount,
  setYoutubeByAccount,
  setInstagramByAccount,
}: {
  readonly hasCampaigns: boolean;
  readonly accounts: ReadonlyArray<ComposerAccount>;
  /** Cannot publish. Rendered disabled, with the reason and a way out. */
  readonly staleAccounts: ReadonlyArray<ComposerAccount>;
  readonly accountIds: ReadonlyArray<string>;
  readonly onToggleAccount: (id: string) => void;
  readonly onConnectAccounts: () => void;
  readonly advancedOpen: boolean;
  readonly onToggleAdvanced: () => void;
  readonly tiktokSelected: ReadonlyArray<ComposerAccount>;
  readonly youtubeSelected: ReadonlyArray<ComposerAccount>;
  readonly instagramSelected: ReadonlyArray<ComposerAccount>;
  readonly tiktokByAccount: Record<string, TikTokSettings>;
  /** The SAME resolver the gate and the submit body use — see its definition. */
  readonly resolveYouTube: (accountId: string) => YouTubeSettings;
  readonly instagramByAccount: Record<string, InstagramSettings>;
  readonly setTiktokByAccount: React.Dispatch<
    React.SetStateAction<Record<string, TikTokSettings>>
  >;
  readonly setYoutubeByAccount: React.Dispatch<
    React.SetStateAction<Record<string, YouTubeSettings>>
  >;
  readonly setInstagramByAccount: React.Dispatch<
    React.SetStateAction<Record<string, InstagramSettings>>
  >;
}) {
  const hasAdvanced =
    tiktokSelected.length + youtubeSelected.length + instagramSelected.length >
    0;

  return (
    <div className="space-y-4">
      {/* The campaign picker used to live here. It is step ① now (owner,
          2026-08-02) — by the time this screen renders the flow is already
          scoped, so this step is purely "which accounts". */}
      {accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-themed px-4 py-8 text-center">
          <p className="text-sm text-themed-muted">
            {staleAccounts.length > 0
              ? staleAccounts.length === 1
                ? "This campaign's account needs to be reconnected before Ripple can publish to it."
                : `All ${staleAccounts.length} accounts on this campaign need to be reconnected before Ripple can publish to them.`
              : hasCampaigns
                ? "No live accounts on this campaign yet."
                : "Create a campaign first, then connect an account to it."}
          </p>
          {/* Connecting an account IS the fix in both branches now: the
              campaign is chosen before this screen exists, so the old
              "pick a campaign above" case — where offering a connect would
              have been a false affordance (§2.1) — can no longer occur. */}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={onConnectAccounts}
          >
            {staleAccounts.length > 0 ? "Reconnect" : "Connect an account"}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {accounts.map((a) => {
            const selected = accountIds.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => onToggleAccount(a.id)}
                aria-pressed={selected}
                className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all ${
                  selected
                    ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                    : "border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <PlatformGlyph platform={a.platform} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-themed">
                    {formatHandle(a.username)}
                  </span>
                  <span className="block text-xs capitalize text-themed-dim">
                    {a.platform.toLowerCase()}
                  </span>
                </span>
                {selected && (
                  <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Dead accounts, shown rather than hidden. Disabled, so they cannot
          become a publishing target, but named — "my account disappeared" is
          a worse failure than "my account says why it is unavailable". */}
      {accounts.length > 0 && staleAccounts.length > 0 && (
        <div className="space-y-2">
          {staleAccounts.map((a) => (
            <div
              key={a.id}
              data-testid="composer-stale-account"
              aria-disabled
              className="flex w-full items-center gap-3 rounded-xl border border-dashed border-themed px-4 py-3 text-left opacity-60"
            >
              <PlatformGlyph platform={a.platform} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-themed">
                  {formatHandle(a.username)}
                </span>
                <span className="block text-xs text-themed-dim">
                  Needs reconnect before it can publish
                </span>
              </span>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onConnectAccounts}
          >
            Reconnect
          </Button>
        </div>
      )}

      {/* ── Advanced settings (§9 Q32) ──────────────────────────────────
          Per-platform controls are moved BEHIND the fold, not cut. TikTok's
          are load-bearing (the server refuses a TikTok target without them),
          so the expander opens itself whenever a selected account's settings
          are incomplete — the `settingsGapKey` effect in the parent. That
          effect, not `handleFinish`, is what makes this comment true: the
          finish handler runs on the SCHEDULE step, where opening a disclosure
          that lives here reveals nothing. */}
      {hasAdvanced && (
        <div className="rounded-xl border border-themed">
          <button
            type="button"
            onClick={onToggleAdvanced}
            aria-expanded={advancedOpen}
            className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
          >
            <span className="flex-1">Advanced settings</span>
            <ChevronDown
              className={`h-4 w-4 text-themed-dim transition-transform ${
                advancedOpen ? "rotate-180" : ""
              }`}
              aria-hidden
            />
          </button>
          {/* ⚠️ MOUNTED ALWAYS, HIDDEN WHEN COLLAPSED — not `{advancedOpen && …}`.
              This panel is collapsed by default, and TikTokPostSettings owns
              the effect that mirrors the account's creator_info
              privacyLevelOptions onto `settings`. The submit gate
              (isTikTokSettingsValid) requires that mirror. While the panel was
              conditionally rendered, collapsed meant UNMOUNTED, the effect
              never ran, the mirror stayed [] — and Schedule was refused with
              "pick who can view this post" for a post whose privacy was
              already Public. Opening the panel then showed Public, because the
              <select> reads the live creator_info, so the message pointed at a
              control that was visibly already set. Verified against the live
              endpoint: it answers privacyLevelOptions
              ["PUBLIC_TO_EVERYONE","SELF_ONLY"] for a Post-for-Me account, so
              the data was never the problem — the mount was.
              `hidden` keeps the children mounted (unlike a conditional), so
              every per-platform effect runs from first render. */}
          {(tiktokSelected.length > 0 ||
            youtubeSelected.length > 0 ||
            instagramSelected.length > 0) && (
            <div
              hidden={!advancedOpen}
              className="space-y-5 border-t border-themed px-4 py-4">
              {tiktokSelected.map((a) => (
                <TikTokPostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={tiktokByAccount[a.id] ?? DEFAULT_TIKTOK_SETTINGS}
                  onChange={(next) =>
                    setTiktokByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
              {youtubeSelected.map((a) => (
                <YouTubePostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={resolveYouTube(a.id)}
                  onChange={(next) =>
                    setYoutubeByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
              {instagramSelected.map((a) => (
                <InstagramPostSettings
                  key={a.id}
                  accountId={a.id}
                  username={a.username}
                  settings={
                    instagramByAccount[a.id] ?? DEFAULT_INSTAGRAM_SETTINGS
                  }
                  onChange={(next) =>
                    setInstagramByAccount((prev) => ({ ...prev, [a.id]: next }))
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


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
  if (!canSeeAutoEditingUi(access.hasAssignedEditor, access.autoEditingEnabled))
    return null;
  return (
    <p
      data-testid="plan-flow-editor-handoff-note"
      className="rounded-lg border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] px-3 py-2 text-xs text-[var(--link)]"
    >
      {`Filming this one yourself? Once it's shot, open the row in your Planner and use "${access.label}" to hand the footage over.`}
    </p>
  );
}

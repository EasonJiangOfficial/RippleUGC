"use client";

import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";
import { newPostApprovalToSend, useRequireApprovalDefault } from "@/components/posts/use-require-approval-default";
import { ApprovalDefaultSettingsLink } from "@/components/posts/ApprovalDefaultSettingsLink";

/**
 * BatchPostPanel — "I have many finished videos", behind the Post card's fork.
 *
 * Owner, 2026-08: *"in the posting flow it should also ask batch or one and
 * creators should be able to upload multiple finished videos and schedule
 * them"*.
 *
 * ═══ IT IS `BatchPlanPanel`'S OPPOSITE, NOT ITS COUSIN ════════════════════
 * `BatchPlanPanel` stages clips into planner rows: no accounts, no targets,
 * nothing publishes, nothing is charged. This panel starts from FINISHED
 * videos, gives them accounts and a schedule, and every row it creates WILL go
 * out — so every row costs exactly what one single post costs.
 *
 * ═══ WHAT IT REUSES, AND WHY EACH ═════════════════════════════════════════
 *   `BatchSourceScreen`     — the staging question is identical, and a second
 *                             multi-file uploader is what this epic already
 *                             refused once by deleting `BatchDriveModal`.
 *   `PlatformsStep`         — the accounts roster and the TikTok/YouTube/
 *                             Instagram compliance controls, verbatim from the
 *                             single-post composer. A batch that publishes must
 *                             clear the SAME gates `POST /api/posts` enforces,
 *                             so it must offer the same controls to clear them
 *                             with.
 *   `BatchResultsScreen`    — partial failure is the normal case at N=20 and is
 *                             the hardest screen to get right; one copy.
 *   `runBatchPost`          — N calls to the REAL single-post route. There is no
 *                             `POST /api/posts/batch-post`, deliberately: see
 *                             lib/planner/batch-post-run.ts.
 *   `evaluateBatchPremium`  — still used by the batch-plan SERVER quote.
 *                             The client mark that used to call it is gone;
 *                             a boosted campaign stamps the rail, a normal
 *                             one does not, and the route 402s if the
 *                             creator cannot afford the batch.
 *
 * ═══ THREE SCREENS ════════════════════════════════════════════════════════
 *   ① SOURCE   — where are the videos?
 *   ② SCHEDULE — campaign, accounts + advanced settings, when they go out,
 *                and a caption per video.
 *   ③ RESULTS  — per-item outcome, and a retry for exactly the retryable ones.
 *
 * ⚠️ THE CAP WARNING READS `GET /api/posts/batch-plan`. That endpoint is a
 * plain "how many posts may this creator still create today" read over
 * `remainingPostsToday` — the SAME meter `canCreatePost` enforces inside
 * `POST /api/posts`. Reusing it is deliberate: a second endpoint answering the
 * same question is a second answer that can disagree with the enforcement.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Clock, Send } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { SelectField, type SelectFieldOption } from "@/components/ui/SelectField";
import { DealEdge, DealOptionRow, NO_DEAL_LABEL } from "@/components/posts/composer/DealOptionRow";
import type { ReviewLinkSurface } from "@/lib/review-link/types";
import {
  BatchSourceScreen,
  nextStagedRef,
  type StagedItem,
} from "@/components/posts/composer/BatchSourceScreen";
import { BatchResultsScreen } from "@/components/posts/composer/BatchResultsScreen";
import { boostedBatchSummaryLine, tapBoostedSaveNotices, type BoostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";
import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import {
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import {
  DEFAULT_YOUTUBE_SETTINGS,
  isYouTubeSettingsValid,
  type YouTubeSettings,
} from "@/components/posts/YouTubePostSettings";
import {
  DEFAULT_INSTAGRAM_SETTINGS,
  type InstagramSettings,
} from "@/components/posts/InstagramPostSettings";
import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  FOLLOW_BATCH_DEAL as FOLLOW_BATCH,
  MAX_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  newBatchRunId,
  retryableRefs,
  spreadSchedule,
  summarizeBatch,
  type BatchOutcome,
  type BatchSource,
} from "@/lib/planner/batch-plan";
import {
  batchPostSummaryLine,
} from "@/lib/planner/batch-post";
import type { BatchRunDeps, BatchRunProgress } from "@/lib/planner/batch-plan-run";
import {
  runBatchPost,
  runRatePaced,
  REVIEW_LINK_REFETCH_LIMIT,
  REVIEW_LINK_REFETCH_WINDOW_MS,
  type BatchPostRunItem,
} from "@/lib/planner/batch-post-run";
import type {
  ComposerAccount,
  ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import { isTrackingOnlyAccount } from "@/lib/connected-account/rails";

// ─── Props ──────────────────────────────────────────────────────────────────

export interface BatchPostPanelProps {
  /**
   * FULL composer campaigns, not `{id,name}` — this panel picks accounts, so it
   * needs each campaign's roster and each account's token expiry.
   */
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  /** Leave the batch flow, back to the one-or-many question. */
  readonly onBack: () => void;
  /** At least one post was scheduled — the planner must refetch. */
  readonly onScheduled: () => void;
  /** Opens the accounts modal — the only fix for "no accounts connected". */
  readonly onConnectAccounts: () => void;
  /** Opens Accounts on the Drive watcher — the real auto-post, not this scan. */
  readonly onOpenDriveAutoPost?: () => void;
  /** Pre-resolved allowance, for tests. Undefined ⇒ the panel fetches it. */
  readonly allowance?: DayAllowance | null;
  /** Transport overrides for the RUN, for tests. Same seam BatchPlanPanel has. */
  readonly runDeps?: Partial<BatchRunDeps>;
  /**
   * Test-only override for the review-link refetch's pacing wait
   * (`runRatePaced`'s `sleep`). Undefined ⇒ a real `setTimeout` — production
   * behaviour. Lets a test prove the >30-row pacing without a real 60s wait.
   */
  readonly reviewLinkSleep?: (ms: number) => Promise<void>;
}

/** `remaining: null` ⇒ uncapped (ADMIN). NOT zero — see the route's GET. */
interface DayAllowance {
  readonly limit: number | null;
  readonly remaining: number | null;
}

type Screen = "source" | "schedule" | "results";

/**
 * The deal dropdowns' rows. "" is the STORED "No UGC Deal" answer (null on a
 * row), so it is a real option, never the placeholder. Deals draw as
 * `DealOptionRow`, the same row VideosStep uses; `textValue` keeps typeahead.
 * The no-deal answer is VideosStep's `DealOptionRow(null)` row too (hollow
 * tile, "No UGC deal"): owner 2026-10-29, "the ui need to match". The
 * trigger's 3px deal edge (VideosStep's `DealEdge`) rides in the row, hidden
 * in the menu and shown only inside a trigger carrying {@link DEAL_TRIGGER}.
 */
const DEAL_TRIGGER = "relative overflow-hidden pl-3 [&_[data-deal-edge]]:inline";
const NO_DEAL_OPTION: SelectFieldOption = {
  value: "",
  label: <DealOptionRow compact campaign={null} />,
  textValue: NO_DEAL_LABEL,
};
const dealOption = (c: ComposerCampaign): SelectFieldOption => ({
  value: c.id,
  label: (
    <DealOptionRow
      compact
      campaign={c}
      trailing={
        <span data-deal-edge className="hidden">
          <DealEdge />
        </span>
      }
    />
  ),
  textValue: c.name,
});
/** A row's default, "X (same as batch)", drawn as the batch deal's own row.
 *  The deal name leads so a narrow (390px) trigger still shows it. */
const followBatchOption = (batchDeal: ComposerCampaign | undefined): SelectFieldOption => {
  const text = `${batchDeal?.name ?? NO_DEAL_LABEL} (same as batch)`;
  return {
    value: FOLLOW_BATCH,
    label: (
      <DealOptionRow
        compact
        campaign={batchDeal ?? null}
        label={text}
        testId="deal-option-follow-batch"
        trailing={
          batchDeal && (
            <span data-deal-edge className="hidden">
              <DealEdge />
            </span>
          )
        }
      />
    ),
    textValue: text,
  };
};

// ─── Component ──────────────────────────────────────────────────────────────

/**
 * ⛳ THE POST BATCH'S OWN ROW SHAPE — a NARROWING of the shared `StagedItem`.
 *
 * The shared staging screen serves both bulk flows, and the PLAN flow gained
 * "a row with nothing attached yet" (owner, 2026-08-23), which made
 * `StagedItem.source` optional and moved the caption off the row onto its own
 * step. Neither is true here: a POST batch row IS a finished cut, and it
 * carries its own caption, because `BatchPostRunItem` requires both.
 *
 * So this narrows the shared shape for this one flow rather than widening the
 * shared one with fields the plan flow has no use for. `readonly
 * PostStagedItem[]` is still assignable to the screen's `readonly StagedItem[]`.
 */
type PostStagedItem = StagedItem & {
  readonly source: BatchSource;
  /** This row's caption. Seeded from the filename; edited on the schedule screen. */
  readonly description: string;
};

export function BatchPostPanel({
  campaigns,
  onBack,
  onScheduled,
  onConnectAccounts,
  onOpenDriveAutoPost,
  allowance: providedAllowance,
  runDeps,
  reviewLinkSleep,
}: BatchPostPanelProps) {
  const toast = useToast();

  const [screen, setScreen] = useState<Screen>("source");
  const [source, setSource] = useState<BatchSource>("upload");
  const [items, setItems] = useState<readonly PostStagedItem[]>([]);

  // ── Drive scan ──────────────────────────────────────────────────────────
  const [folderUrl, setFolderUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");

  // ── The batch's ONE target set ──────────────────────────────────────────
  const [campaignId, setCampaignId] = useState(
    campaigns.length === 1 ? campaigns[0].id : "",
  );
  // Opt-out default (owner, 2026-08-10): every eligible account of whatever
  // campaign is already picked (the single-campaign case above) starts
  // selected. Empty when there's a real campaign choice still to make — the
  // deal dropdown below seeds this the same way the moment one is picked.
  const [accountIds, setAccountIds] = useState<readonly string[]>(() =>
    campaigns.length === 1
      ? eligibleAccounts(campaigns[0].connectedAccounts).map((a) => a.id)
      : [],
  );
  const [startAt, setStartAt] = useState(() => localDatetimeIn(60));
  const [intervalHours, setIntervalHours] = useState(
    String(DEFAULT_BATCH_INTERVAL_HOURS),
  );
  /**
   * ⛳ PER-VIDEO UGC DEAL (owner, 2026-08-10: *"campaign should be adjustable
   * per video for batch upload with both plan and posting flows"*).
   *
   * ref → the deal that row chose. A row ABSENT from this map follows the
   * batch-level pick above, and that absence is the whole mechanism: changing
   * the batch deal moves every row that never chose, and structurally cannot
   * touch one that did.
   *
   * ⚠️ `null` IS THE EXPLICIT "No UGC Deal" — a choice, and NOT the same as
   * being absent. It used to be `""`, which is falsy, and every serialization
   * site guarded itself with `dealByRef[ref] ? … : {}` — so the choice was
   * dropped on the wire and the row inherited the batch's deal. With a
   * brand-owned batch deal that flips `postNeedsApproval` (lib/approval/gate.ts)
   * onto its BRAND branch, which never reads `creatorRequireApproval`, so a
   * creator's own approval hold silently stopped applying. `null` is not
   * immune to a truthiness guard either — {@link resolveRowDeal} and the
   * `in`/`!== undefined` checks below are what actually keep the two apart.
   */
  const [dealByRef, setDealByRef] = useState<
    Readonly<Record<string, string | null>>
  >({});
  const [hashtags, setHashtags] = useState("");
  /**
   * "Require approval before publishing" — the creator's own pre-publish hold,
   * for every video in the batch.
   *
   * DEFAULT OFF via `NEW_POST_REQUIRE_APPROVAL` (owner, 2026-10-22: *"make
   * require approval off by defualt instead of on"*, superseding the 2026-08-10
   * default-ON ruling), matching the single-post composer. One toggle for N videos: the hold is a decision about the
   * WORKFLOW ("someone signs these off before they go out"), not about a clip,
   * and a batch exists precisely to stop asking the same question N times. A
   * creator who wants a different answer for one video edits that row in the
   * planner, where the per-post toggle already lives.
   *
   * ⚠️ NOT read directly on a brand-owned deal — see `brandApprovalManaged`.
   */
  const [requireApproval, setRequireApproval] = useState(NEW_POST_REQUIRE_APPROVAL);
  // The creator's Settings default (owner 2026-10-23) seeds it once known,
  // unless the creator already flipped it.
  const requireApprovalDefault = useRequireApprovalDefault();
  const approvalTouchedRef = useRef(false);
  useEffect(() => {
    if (requireApprovalDefault != null && !approvalTouchedRef.current) {
      setRequireApproval(requireApprovalDefault);
    }
  }, [requireApprovalDefault]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tiktokByAccount, setTiktokByAccount] = useState<
    Record<string, TikTokSettings>
  >({});
  const [youtubeByAccount, setYoutubeByAccount] = useState<
    Record<string, YouTubeSettings>
  >({});
  const [instagramByAccount, setInstagramByAccount] = useState<
    Record<string, InstagramSettings>
  >({});

  // ── Run ─────────────────────────────────────────────────────────────────
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<string, BatchRunProgress>>({});
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>([]);
  // post id → the posting partner's answer for that saved row (spec §2.7).
  const [noticesByPost, setNoticesByPost] = useState<Readonly<Record<string, BoostedSaveNotice>>>({});
  const recordNotice = useCallback((postId: string, notice: BoostedSaveNotice) => setNoticesByPost(prev => ({ ...prev, [postId]: notice })), []);
  const notices = useMemo(() => Object.fromEntries(outcomes.flatMap(o => o.status === "planned" && noticesByPost[o.postId] ? [[o.ref, noticesByPost[o.postId]]] : [])), [outcomes, noticesByPost]);
  /** ref → the live review link for that video's row, once we have its URL. */
  const [reviewLinks, setReviewLinks] = useState<
    Readonly<Record<string, ReviewLinkSurface>>
  >({});
  const abortRef = useRef<AbortController | null>(null);
  // The REF is the real lock — two fast clicks both pass a state-only guard.
  const runningRef = useRef(false);
  /**
   * ⛳ THE RUN'S LOGICAL OPERATION ID. Minted on the "Schedule these" press and
   * held CONSTANT across every retry of that run, so `(userId, batchRunId, ref)`
   * identifies the same commit on the server and a replay returns the original
   * post instead of scheduling — and charging — a second copy.
   *
   * A ref, not state: it must not re-render anything, and `retry` must read the
   * value `start` minted rather than one captured in a stale closure.
   */
  const batchRunIdRef = useRef<string>("");
  /**
   * ref → what the LAST attempt actually resolved, straight off `runBatchPost`'s
   * `retryItems`. This used to be thrown away and every retry rebuilt its items
   * from the original staged files — re-uploading a 400 MB clip that was already
   * a `Video` row, and orphaning the first upload. See `retry`.
   */
  const resolvedRef = useRef<Map<string, BatchPostRunItem>>(new Map());

  // ── The day cap, read BEFORE the button rather than explained after it ──
  const [allowance, setAllowance] = useState<DayAllowance | null>(
    providedAllowance ?? null,
  );
  useEffect(() => {
    if (providedAllowance !== undefined) {
      setAllowance(providedAllowance);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/posts/batch-plan");
        if (!res.ok) return;
        const body = (await res.json()) as DayAllowance;
        if (live) setAllowance(body);
      } catch {
        // A failed read leaves `allowance` null, which renders NO cap line.
        // Inventing "0 left" from a network error would block a creator who has
        // plenty of room; `canCreatePost` enforces the real cap regardless.
      }
    })();
    return () => {
      live = false;
    };
  }, [providedAllowance]);

  // ── Derived: the roster, exactly as the single-post composer derives it ──
  const campaign = useMemo(
    () => campaigns.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );
  /**
   * The deal THIS row posts under: its own choice, else the batch's. `""` is
   * "no deal" in this return type because that is what the rest of the panel
   * already means by an empty campaign id (`campaignId` starts `""`).
   */
  const dealFor = useCallback(
    (ref: string): string =>
      ref in dealByRef ? (dealByRef[ref] ?? "") : campaignId,
    [dealByRef, campaignId],
  );
  const isBrandOwned = useCallback(
    (id: string) => !!campaigns.find((c) => c.id === id)?.brandId,
    [campaigns],
  );
  /**
   * Does a BRAND own approval on a deal in play? Then the brand's setting
   * decides and the creator's per-post flag is never read server-side
   * (lib/approval/gate.ts — the brand branch wins outright). Rendering a
   * defeatable toggle for a batch that is ENTIRELY brand-owned would be a
   * control the server overrides, so the panel states the fact instead. Same
   * `brandId` signal the single-post composer reads.
   *
   * With per-row deals a batch can be MIXED, so the two questions are separate:
   * `any` decides whether to say so, `all` decides whether a toggle is offered
   * at all.
   */
  const dealsInPlay = useMemo(
    () => (items.length > 0 ? items.map((i) => dealFor(i.ref)) : [campaignId]),
    [items, dealFor, campaignId],
  );
  const anyBrandApprovalManaged = dealsInPlay.some(isBrandOwned);
  const allBrandApprovalManaged = dealsInPlay.every(isBrandOwned);
  /**
   * Is an approval hold in play for this batch at all? Only then is a review
   * link worth surfacing per row — that link is what a held post is waiting on.
   */
  const approvalInPlay = anyBrandApprovalManaged || requireApproval;
  /**
   * Per ROW: a brand deal's approval is the brand's (the server answers), a
   * creator row's is this batch's switch. Only these rows ask for a link.
   */
  const rowApprovalMayBeOn = useCallback(
    (ref: string) => requireApproval || isBrandOwned(dealFor(ref)),
    [requireApproval, isBrandOwned, dealFor],
  );
  /** Live accounts for the chosen campaign (expired tokens can't publish). */
  const availableAccounts = useMemo(() => {
    return eligibleAccounts(campaign ? campaign.connectedAccounts : []);
  }, [campaign]);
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
   * The YouTube settings that WILL be sent for an account nobody opened
   * Advanced settings for — one helper for the gate, the render and the body,
   * exactly as the single-post composer does it.
   *
   * ⚠️ THE TITLE CANNOT COME FROM A CAPTION HERE. Captions are per video and
   * this object is shared by the whole batch, so it falls back to the FIRST
   * item's caption and then to its filename. That is a real limitation of one
   * shared YouTube title across N videos, and it is the honest one: the
   * alternative is silently titling twenty videos after the first.
   */
  const resolveYouTube = useCallback(
    (accountId: string): YouTubeSettings =>
      youtubeByAccount[accountId] ?? {
        ...DEFAULT_YOUTUBE_SETTINGS,
        title: resolveYouTubeTitle({
          caption: items[0]?.description ?? "",
          videoName: items[0]?.filename ?? null,
        }),
      },
    [youtubeByAccount, items],
  );

  // ⛔ `fulfilment` RAW, DELIBERATELY — this is the MONEY flag, not the mark.
  // It is sent as `targets.premiumRail`, which the server prices. A deal picked
  // as Boosted but still PENDING (`boostRequestedAt` set, `fulfilment` NORMAL)
  // has been charged nothing and has no partner rail behind it, so widening
  // this to `isPartnerRailCampaign` would bill a batch for a service that does
  // not exist yet. The boosted MARK on the campaign step is a separate read.
  const premium =
    campaigns.find((c) => c.id === campaignId)?.fulfilment === "BOOSTED";

  // ── The compliance gate, mirrored client-side ───────────────────────────
  // `POST /api/posts` 400s a TikTok target with incomplete settings and a
  // YouTube target with no title/category/made-for-kids choice. Mirrored here
  // so the creator sees WHICH account is incomplete before twenty requests,
  // instead of twenty identical 400s. The server is still the authority.
  const settingsGap = useMemo<string | null>(() => {
    for (const a of tiktokSelected) {
      const s = tiktokByAccount[a.id];
      if (!s || !isTikTokSettingsValid(s)) {
        return `TikTok @${a.username}: pick who can view these posts under Advanced settings.`;
      }
    }
    for (const a of youtubeSelected) {
      if (!isYouTubeSettingsValid(resolveYouTube(a.id))) {
        return `YouTube ${a.username}: a title, visibility, category and a made-for-kids choice are required under Advanced settings.`;
      }
    }
    return null;
  }, [tiktokSelected, tiktokByAccount, youtubeSelected, resolveYouTube]);

  // TikTok settings must EXIST for every selected TikTok account — the server
  // 400s a target without them. Same effect the single composer runs.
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

  // ── Staging ─────────────────────────────────────────────────────────────

  const addFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      setItems((prev) => {
        const room = MAX_BATCH_ITEMS - prev.length;
        if (room <= 0) return prev;
        const added: PostStagedItem[] = [];
        for (const file of Array.from(files).slice(0, room)) {
          added.push({
            ref: nextStagedRef(),
            source: "upload",
            filename: file.name,
            file,
            // Seed the caption from the filename, the same signal the single
            // composer seeds from, so a batch row is never captionless by
            // accident.
            description: file.name.replace(/\.[^.]+$/, ""),
          });
        }
        if (Array.from(files).length > room) {
          toast.warning(
            `A batch holds ${MAX_BATCH_ITEMS} videos. The extras weren't added.`,
          );
        }
        return [...prev, ...added];
      });
    },
    [toast],
  );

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
            : "Couldn't read that folder. Make sure it's shared with anyone who has the link.",
        );
        return;
      }
      const found = body.files ?? [];
      if (found.length === 0) {
        setScanError("No videos in that folder.");
        return;
      }
      if (body.truncated) {
        toast.warning("That folder is very large. Only the first pages were read.");
      }
      setItems(
        found.slice(0, MAX_BATCH_ITEMS).map((f) => ({
          ref: nextStagedRef(),
          source: "drive" as const,
          filename: f.name,
          driveFileId: f.id,
          description: f.name.replace(/\.[^.]+$/, ""),
        })),
      );
      if (found.length > MAX_BATCH_ITEMS) {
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

  const removeItem = useCallback((ref: string) => {
    setItems((prev) => prev.filter((i) => i.ref !== ref));
    // Drop the row's deal override with the row — a stale ref would put a
    // removed file's deal back on a re-staged one that reused its key.
    setDealByRef((prev) => {
      if (!(ref in prev)) return prev;
      const next = { ...prev };
      delete next[ref];
      return next;
    });
  }, []);

  /**
   * The hashtags a row posts with: what the creator typed for the batch, or —
   * when they typed nothing — the DEAL THIS ROW IS ON. Per row because the deal
   * is per row: one shared string would post deal A's tags under deal B the
   * moment a row was moved.
   */
  const hashtagsFor = useCallback(
    (ref: string): string | undefined => {
      const typed = hashtags.trim();
      if (typed) return typed;
      const deal = campaigns.find((c) => c.id === dealFor(ref));
      return deal?.defaultHashtags?.trim() || undefined;
    },
    [campaigns, dealFor, hashtags],
  );

  const setDescription = useCallback((ref: string, description: string) => {
    setItems((prev) =>
      prev.map((i) => (i.ref === ref ? { ...i, description } : i)),
    );
  }, []);

  // ── The schedule ────────────────────────────────────────────────────────
  const times = useMemo(
    () =>
      spreadSchedule({
        startISO: new Date(startAt).toISOString(),
        intervalHours: Number(intervalHours),
        count: items.length,
      }),
    [startAt, intervalHours, items.length],
  );

  // ── The run ─────────────────────────────────────────────────────────────

  const targets = useMemo(
    () => ({
      accountIds,
      premiumRail: premium,
      // Omitted when EVERY row is on a brand-owned deal: the flag is inert
      // there, and sending it would persist a creator intent the gate never
      // consults. On a mixed batch it is sent — the brand rows ignore it, which
      // is the gate's own behaviour rather than something reproduced here.
      // Omitted, too, while neither the creator nor Settings has decided: the
      // server then applies the creator's stored default.
      ...(allBrandApprovalManaged ||
      newPostApprovalToSend(requireApproval, approvalTouchedRef.current, requireApprovalDefault) === undefined
        ? {}
        : { creatorRequireApproval: requireApproval }),
      ...(campaignId ? { campaignId } : {}),
      ...(hashtags.trim() ? { hashtags: hashtags.trim() } : {}),
      ...(tiktokSelected.length > 0
        ? {
            tiktokSettings: Object.fromEntries(
              tiktokSelected.map((a) => [
                a.id,
                tiktokByAccount[a.id] ?? DEFAULT_TIKTOK_SETTINGS,
              ]),
            ),
          }
        : {}),
      ...(youtubeSelected.length > 0
        ? {
            youtubeSettings: Object.fromEntries(
              youtubeSelected.map((a) => [a.id, resolveYouTube(a.id)]),
            ),
          }
        : {}),
      ...(instagramSelected.length > 0
        ? {
            instagramSettings: Object.fromEntries(
              instagramSelected.map((a) => [
                a.id,
                instagramByAccount[a.id] ?? DEFAULT_INSTAGRAM_SETTINGS,
              ]),
            ),
          }
        : {}),
    }),
    [
      accountIds,
      allBrandApprovalManaged,
      campaignId,
      hashtags,
      requireApproval,
      requireApprovalDefault,
      instagramByAccount,
      instagramSelected,
      premium,
      resolveYouTube,
      tiktokByAccount,
      tiktokSelected,
      youtubeSelected,
    ],
  );

  const execute = useCallback(
    async (runItems: readonly BatchPostRunItem[]) => {
      if (runItems.length === 0) return;
      if (runningRef.current) return;
      runningRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setScreen("results");
      setProgress({});

      // Every attempt of one run carries the SAME id. `start` mints it; this is
      // the belt-and-braces for a call that somehow arrives without one.
      if (!batchRunIdRef.current) batchRunIdRef.current = newBatchRunId();

      try {
        const { outcomes: result, retryItems } = await runBatchPost({
          items: runItems,
          batchRunId: batchRunIdRef.current,
          targets,
          deps: {
            uploadVideo: (file, onProgress, signal) =>
              uploadVideoFile(file, { onProgress, signal }),
            isCancelled: isUploadCancelled,
            ...runDeps,
            // B8: keep what the posting partner did with each saved row.
            fetch: tapBoostedSaveNotices(runDeps?.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)), recordNotice),
          },
          onProgress: (p) => setProgress((prev) => ({ ...prev, [p.ref]: p })),
          signal: controller.signal,
        });

        // ⛳ KEEP WHAT THE RUN RESOLVED. `retryItems` carries each failed
        // item's `videoId` — the upload that DID succeed. Merged, not replaced,
        // for the same reason the outcomes are.
        for (const i of retryItems) resolvedRef.current.set(i.ref, i);

        // ⚠️ MERGE BY `ref`, NEVER REPLACE. A retry runs only the failures, so
        // overwriting would erase every row that already succeeded and report
        // "3 of 3 scheduled" for a batch of twenty.
        setOutcomes((prev) => {
          const merged = new Map(prev.map((o) => [o.ref, o]));
          for (const o of result) merged.set(o.ref, o);
          return [...merged.values()];
        });

        // Refetch the planner only when something actually landed.
        if (result.some((o) => o.status === "planned")) onScheduled();

        // ⛳ THE PUBLIC REVIEW LINK PER ROW. Owner: *"for the approval thing
        // each public link should display with the files"*.
        //
        // WHY IT HAS TO BE FETCHED AT ALL: `POST /api/posts` already mints the
        // link (it awaits `syncReviewLinkForPostSafe` before answering) but
        // DELIBERATELY strips every link column from its 201 — see the
        // `REVIEW_LINK_RAW_COLUMNS` spread there. So the row exists with a live
        // token and we do not have its URL.
        //
        // WHY HERE AND NOT IN A RENDER EFFECT: this endpoint WRITES, and
        // lib/review-link/surface.ts states the rule — "a click, never a
        // render". This runs inside the creator's own "Schedule N videos"
        // press. `syncReviewLinkForPost` KEEPs a live token, so it returns the
        // SAME URL the post was born with rather than rotating it.
        //
        // Sequential and best-effort: a refusal leaves the ref absent, and the
        // row renders its honest "there is a link, press copy" state instead of
        // claiming there is none.
        //
        // ⛳ PACED, NOT PLAIN SEQUENTIAL (Codex finding). The route this hits
        // is rate-limited to 30/min, and a batch holds up to `MAX_BATCH_ITEMS`
        // (50) — a plain unpaced loop ran every row's request as fast as the
        // network allowed, so any batch above 30 "planned" rows got a 429 on
        // every row past the 30th and silently fell back to the not-yet state
        // for all of them. `runRatePaced` fixes it on the CLIENT (never raises
        // the server's limit): at most `REVIEW_LINK_REFETCH_LIMIT` requests per
        // `REVIEW_LINK_REFETCH_WINDOW_MS`, waiting out the rest of the window
        // before the next chunk.
        if (approvalInPlay) {
          const call = runDeps?.fetch ?? fetch;
          await runRatePaced(
            // Only rows whose approval MAY be on: a creator row with the hold
            // off has no link to ask for (owner 2026-10-23, "do A").
            result.filter(
              (o): o is Extract<BatchOutcome, { status: "planned" }> =>
                o.status === "planned" && rowApprovalMayBeOn(o.ref),
            ),
            async (o) => {
              const res = await call(
                `/api/posts/${encodeURIComponent(o.postId)}/review-link`,
                { method: "POST", signal: controller.signal },
              );
              // 409 = the server refused a link for this row (approval off on
              // the brand's deal, raw clips, switched off). A copy button can't
              // undo that, so the row shows nothing.
              if (res.status === 409) return;
              if (!res.ok) {
                // Transient (429, 5xx): the row keeps a copy that mints on click.
                setReviewLinks((prev) => ({
                  ...prev,
                  [o.ref]: { state: "NONE", url: null, expiresAt: null },
                }));
                return;
              }
              const body = (await res.json().catch(() => null)) as {
                reviewLink?: ReviewLinkSurface | null;
              } | null;
              const link = body?.reviewLink;
              if (link?.url) {
                setReviewLinks((prev) => ({ ...prev, [o.ref]: link }));
              }
            },
            {
              limit: REVIEW_LINK_REFETCH_LIMIT,
              windowMs: REVIEW_LINK_REFETCH_WINDOW_MS,
              sleep: reviewLinkSleep,
              signal: controller.signal,
            },
          );
        }
      } finally {
        setRunning(false);
        abortRef.current = null;
        runningRef.current = false;
      }
    },
    [approvalInPlay, onScheduled, recordNotice, rowApprovalMayBeOn, runDeps, targets],
  );

  /**
   * ⛳ THE WHOLE-BATCH REFUSAL. Nothing is created when it fires.
   *
   * The button is already disabled from the SAME predicates, so in one render
   * this is unreachable — it exists for the frame where the gate refetches
   * under a press. Both checks precede `execute`, which is what makes "refused
   * up front, with nothing created" true rather than merely likely: `runBatchPost`
   * is never entered, so no upload starts and no `POST /api/posts` is sent.
   */
  const start = useCallback(() => {
    if (accountIds.length === 0) {
      toast.error("Pick at least one account.");
      return;
    }
    if (settingsGap) {
      setAdvancedOpen(true);
      toast.error(settingsGap);
      return;
    }
    const when = new Date(startAt);
    if (Number.isNaN(when.getTime()) || when <= new Date()) {
      toast.error("Pick a start time in the future.");
      return;
    }
    // ⛳ A FRESH RUN. New logical operation id — a creator deliberately
    // scheduling the same staged files again is asking for new posts and must
    // get them; only a RETRY of this run reuses the id. The resolved-upload map
    // is cleared with it so a previous run's `videoId` cannot leak into a new
    // batch's items.
    batchRunIdRef.current = newBatchRunId();
    resolvedRef.current = new Map();

    void execute(
      items.map((item, i) => ({
        ref: item.ref,
        source: item.source,
        filename: item.filename,
        file: item.file,
        driveFileId: item.driveFileId,
        description: item.description,
        scheduledAt: times[i] ?? when.toISOString(),
        // The row's own deal, sent only when it overrode the batch's — and
        // `null` ("No UGC Deal") IS an override, so the test is presence, not
        // truthiness. See the `dealByRef` docblock.
        ...(item.ref in dealByRef
          ? { campaignId: dealByRef[item.ref] }
          : {}),
        ...(hashtagsFor(item.ref) ? { hashtags: hashtagsFor(item.ref) } : {}),
      })),
    );
  }, [
    accountIds,
    dealByRef,
    execute,
    hashtagsFor,
    items,
    settingsGap,
    startAt,
    times,
    toast,
  ]);

  const summary = useMemo(() => summarizeBatch(outcomes), [outcomes]);

  const retry = useCallback(() => {
    const failedRefs = new Set(retryableRefs(outcomes));
    // ⚠️ THE RESOLVED `videoId` IS CARRIED FORWARD. An item whose POST failed is
    // already a `Video` row; re-uploading would waste the transfer and orphan
    // the first one. `outcomes` never contains a `planned` ref here, which is
    // what stops a retry from scheduling — and charging — a second copy.
    const again = items
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => failedRefs.has(item.ref))
      .map(({ item, i }) => ({
        ref: item.ref,
        source: item.source,
        filename: item.filename,
        file: item.file,
        driveFileId: item.driveFileId,
        description: item.description,
        scheduledAt: times[i] ?? new Date(startAt).toISOString(),
        ...(item.ref in dealByRef
          ? { campaignId: dealByRef[item.ref] }
          : {}),
        ...(hashtagsFor(item.ref) ? { hashtags: hashtagsFor(item.ref) } : {}),
        // ⛳ REUSE WHAT THE LAST ATTEMPT RESOLVED. Straight off the run's
        // `retryItems`, which this panel used to discard: the clip is already a
        // `Video` row, so re-uploading it would repeat the transfer and orphan
        // the first one. Everything ABOVE is deliberately re-read from current
        // panel state — an edited caption or a moved deal should apply to the
        // retry — but the upload is a fact, not a preference.
        ...(resolvedRef.current.get(item.ref)?.videoId
          ? { videoId: resolvedRef.current.get(item.ref)!.videoId }
          : {}),
      }));
    void execute(again);
  }, [toast, dealByRef, execute, hashtagsFor, items, outcomes, startAt, times]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const capLine =
    allowance && allowance.remaining !== null && items.length > allowance.remaining
      ? `Your plan allows ${allowance.limit} posts a day and ${allowance.remaining} are left. ` +
        `The last ${items.length - allowance.remaining} will be refused today.`
      : null;

  return (
    <div className="mx-auto w-full max-w-3xl py-4 sm:py-6">
      <div className="mb-5 flex items-center gap-3">
        <button
          type="button"
          onClick={screen === "source" ? onBack : () => setScreen("source")}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-control text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <span className="text-micro uppercase text-themed-dim">
          Batch · {items.length}/{MAX_BATCH_ITEMS}
        </span>
      </div>

      <Card className="p-5 sm:p-6">
        {screen === "source" && (
          <BatchSourceScreen
            heading="Upload your finished videos"
            subtitle="Drop in every cut that is ready to go out. Each one becomes its own scheduled post."
            source={source}
            onSource={setSource}
            items={items}
            onAddFiles={addFiles}
            onRemove={removeItem}
            folderUrl={folderUrl}
            onFolderUrl={setFolderUrl}
            scanning={scanning}
            scanError={scanError}
            onScan={scanFolder}
            blocked={null}
            onOpenDriveAutoPost={onOpenDriveAutoPost}
            onNext={() => setScreen("schedule")}
          />
        )}

        {screen === "schedule" && (
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-themed">
                Where and when should these go out?
              </h2>
              {/* ⚠️ THE ACCOUNTS ARE STILL SHARED, AND THE COPY SAYS SO. The
                  deal is now per video, the accounts are not: `POST /api/posts`
                  scopes accounts to the USER, never to the campaign, so a row
                  on another deal still publishes to these same accounts. Saying
                  "one set of accounts for the whole batch" and then varying the
                  deal per row would leave the sentence half true. */}
              <p className="mt-1 text-body-sm text-themed-muted">
                One set of accounts for the whole batch. Each video can still
                go under its own UGC Deal. Ripple posts each video at its own
                time.
              </p>
            </div>

            {campaigns.length > 1 && (
              <div>
                {/* A div, not a <label>: a label forwards a click on its text to the
                    dropdown's trigger button, which opens the menu from outside it. */}
                <span className="mb-1.5 block text-control text-themed-muted">
                  UGC Deal for all of them
                </span>
                <SelectField
                  value={campaignId}
                  onValueChange={(id) => {
                    setCampaignId(id);
                    // A different campaign means a different account roster —
                    // keeping the old ids would carry a selection the new
                    // campaign may not even own. Opt-out default: seed with
                    // every eligible account of the NEW campaign.
                    const next = campaigns.find((c) => c.id === id);
                    setAccountIds(
                      eligibleAccounts(next ? next.connectedAccounts : []).map(
                        (a) => a.id,
                      ),
                    );
                  }}
                  aria-label="UGC Deal"
                  className={DEAL_TRIGGER}
                  options={[NO_DEAL_OPTION, ...campaigns.map(dealOption)]}
                />
              </div>
            )}

            <PlatformsStep
              hasCampaigns={campaigns.length > 0}
              accounts={availableAccounts}
              trackingAccounts={(campaign?.connectedAccounts ?? []).filter(isTrackingOnlyAccount)}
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

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="mb-1.5 block text-control text-themed-muted">
                  First one at
                </span>
                {/* `w-full` so the trigger fills its grid cell like the number
                    input beside it — its intrinsic width otherwise left a
                    ragged gap mid-row. */}
                <DateTimePicker
                  value={startAt}
                  onChange={setStartAt}
                  className="w-full"
                />
              </div>
              <label className="block">
                <span className="mb-1.5 block text-control text-themed-muted">
                  Hours between each
                </span>
                <Input
                  type="number"
                  min={MIN_BATCH_INTERVAL_HOURS}
                  max={MAX_BATCH_INTERVAL_HOURS}
                  step={0.25}
                  value={intervalHours}
                  onChange={(e) => setIntervalHours(e.target.value)}
                  aria-label="Hours between each"
                />
              </label>
            </div>

            <label className="block">
              <span className="mb-1.5 block text-control text-themed-muted">
                Hashtags for all of them
              </span>
              <Input
                value={hashtags}
                onChange={(e) => setHashtags(e.target.value)}
                placeholder="#ugc #fyp"
                aria-label="Hashtags for the batch"
              />
            </label>

            {/* ─── Require approval — the SAME creator hold the single-post
                composer offers, worded identically on purpose: two surfaces
                that read differently are two features as far as a creator is
                concerned. ONE toggle for the whole batch (see the state's
                docblock), DEFAULT ON.

                On a brand-owned deal there is no toggle at all — the brand's
                setting decides, `postNeedsApproval` never reads the creator
                flag, and a control the server overrides is worse than none.
                The line that replaces it says which it is. */}
            {anyBrandApprovalManaged && (
              <p
                data-testid="batch-post-approval-brand-managed"
                className="rounded-xl border border-themed px-3 py-2 text-control text-themed-muted"
              >
                {allBrandApprovalManaged
                  ? "This UGC Deal's brand decides whether these posts are held for approval. It isn't your choice to make here."
                  : "Videos on a brand-owned UGC Deal are held for approval by that brand; the switch below doesn't apply to them."}
              </p>
            )}
            {!allBrandApprovalManaged && (
              <div className="flex flex-col gap-1">
                <div className="rounded-xl border border-themed p-3">
                  <Toggle
                    checked={requireApproval}
                    onChange={(next) => {
                      approvalTouchedRef.current = true;
                      setRequireApproval(next);
                    }}
                    tone="emerald"
                    testId="batch-post-require-approval-toggle"
                    label="Require approval before publishing"
                    /* ⛔ NO `description`. Owner, 2026-08-31, from a screenshot of
                       the same control in the composer. Removed here too because
                       this sentence was byte-identical across three surfaces, and
                       copy that survives on one of them is copy that comes back
                       to the others. Label + switch state carry it. */
                  />
                </div>
                <ApprovalDefaultSettingsLink className="ml-3" />
              </div>
            )}

            {capLine && (
              <p
                data-testid="batch-post-cap-warning"
                className="flex items-start gap-1.5 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-3 py-2 text-control text-themed"
              >
                <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                {capLine}
              </p>
            )}

            {/* NO height cap. A `max-h-72` here clipped the third row mid
                filename and hid every row after it: macOS overlay scrollbars
                draw nothing at rest, so `overflow-y-auto` read as a broken
                list, and the per-video caption/deal of most of the batch was
                unreachable. The panel already sits in a scrolling page — let
                that scroll. */}
            <ul className="divide-y divide-[var(--hairline)] rounded-xl border border-themed">
              {items.map((item, i) => (
                <li key={item.ref} className="p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-control text-themed">
                      {item.filename}
                    </span>
                    <span className="shrink-0 text-mono-data text-themed-dim">
                      {formatWhen(times[i])}
                    </span>
                  </div>
                  {/* ⛳ THIS VIDEO'S DEAL. Rendered only when there is a choice
                      to make. "Follow" is a real option and the default one:
                      picking it REMOVES the row's override, which is what keeps
                      the row tracking the batch select afterwards. */}
                  {campaigns.length > 1 && (
                    <SelectField
                      value={
                        item.ref in dealByRef
                          ? (dealByRef[item.ref] ?? "")
                          : FOLLOW_BATCH
                      }
                      onValueChange={(v) => {
                        setDealByRef((prev) => {
                          const next = { ...prev };
                          // `""` is the "No UGC Deal" option; it is STORED, as
                          // null, because choosing it is an override. Only
                          // FOLLOW_BATCH removes the row from the map.
                          if (v === FOLLOW_BATCH) delete next[item.ref];
                          else next[item.ref] = v === "" ? null : v;
                          return next;
                        });
                      }}
                      aria-label={`UGC Deal for ${item.filename}`}
                      data-testid={`batch-post-row-deal-${item.ref}`}
                      className={`mt-2 ${DEAL_TRIGGER}`}
                      options={[
                        followBatchOption(campaigns.find((c) => c.id === campaignId)),
                        NO_DEAL_OPTION,
                        ...campaigns.map(dealOption),
                      ]}
                    />
                  )}
                  <Input
                    value={item.description}
                    onChange={(e) => setDescription(item.ref, e.target.value)}
                    placeholder="Caption"
                    aria-label={`Caption for ${item.filename}`}
                    className="mt-2"
                  />
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {/* The reason is rendered inline rather than fired as a toast on
                  press, the same discipline the composer's Continue uses. The
                  invariant is still re-checked in `start`: a disabled attribute
                  is a presentation fact, and a balance can move under it. */}
              {(settingsGap || accountIds.length === 0) && (
                <span className="mr-auto text-control text-themed-dim">
                  {accountIds.length === 0
                    ? "Pick at least one account."
                    : settingsGap}
                </span>
              )}
              <Button
                onClick={start}
                className="h-auto min-h-10 max-w-full whitespace-normal"
                disabled={
                  items.length === 0 ||
                  accountIds.length === 0 ||
                  settingsGap !== null ||
                  running
                }
                data-batch-post-run=""
              >
                <Send className="mr-1.5 h-4 w-4" aria-hidden />
                Schedule {items.length} video{items.length === 1 ? "" : "s"}
              </Button>
            </div>
          </div>
        )}

        {screen === "results" && (
          <BatchResultsScreen
            items={items}
            outcomes={outcomes}
            progress={progress}
            running={running}
            runningTitle="Scheduling your batch…"
            doneTitle="Batch finished"
            summaryLine={boostedBatchSummaryLine(outcomes.flatMap(o => o.status === "planned" ? [notices[o.ref]] : []), summary.failed, "scheduled") ?? batchPostSummaryLine(summary)}
            notices={notices}
            retryable={summary.retryable}
            onRetry={retry}
            onStop={stop}
            onDone={onBack}
            // Undefined when no hold is in play — no link block, no fetch.
            reviewLinks={approvalInPlay ? reviewLinks : undefined}
          />
        )}
      </Card>
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/**
 * Accounts eligible to be pre-selected: a live (non-expired) token — the SAME
 * predicate `availableAccounts` uses for what the roster can show at all.
 * Mirrors `NewVideoComposer`'s helper of the same name (each composer surface
 * already duplicates this filter inline; this keeps the duplication at one
 * line rather than introducing a shared module for it).
 */
function eligibleAccounts(
  accounts: ReadonlyArray<ComposerAccount>,
): ComposerAccount[] {
  // A tracking-only account (added by username) is never a posting target.
  return accounts.filter(
    (a) =>
      !isTrackingOnlyAccount(a) &&
      (!a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()),
  );
}

/** Short local rendering of a scheduled instant, or an em dash. */
function formatWhen(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

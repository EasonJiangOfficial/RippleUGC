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
  /**
   * Stored against the retired provider (Post for Me -> Outstand cutover, see
   * lib/accounts/provider-cutover.ts). Server-computed: the cutover reads
   * NON_ADMIN_PROVIDER, which the browser cannot see.
   */
  readonly needsProviderReconnect?: boolean;
}

/**
 * "This account cannot publish, so do not offer it as a target."
 *
 * All three clauses matter and none of them is new: `tokenExpired` and
 * `needsProviderReconnect` are the SAME two flags the accounts page renders
 * its "Needs Reconnect" badge from, and `tokenExpiresAt` is the original
 * (still correct for direct providers, merely never true for Post for Me,
 * whose rows all carry a NULL expiry) local check.
 *
 * The bug this replaces: filtering on `tokenExpiresAt` alone excluded nothing
 * — every stored account has a NULL expiry — so the composer listed 503 dead
 * accounts as live publishing targets while the accounts modal, two clicks
 * away, flagged the very same rows red.
 */
export function composerAccountIsStale(account: ComposerAccount): boolean {
  if (account.tokenExpired === true) return true;
  if (account.needsProviderReconnect === true) return true;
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
      return <FacebookIcon className={`${cls} text-[#1877F2]`} />;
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
      autoEditingAvailable:
        clipsAccess.status === "ready" &&
        canSeeAutoEditingUi(
          clipsAccess.hasAssignedEditor,
          clipsAccess.autoEditingEnabled,
        ),
    }),
    [
      campaigns.length,
      clipsAccess.status,
      clipsAccess.hasAssignedEditor,
      clipsAccess.autoEditingEnabled,
    ],
  );
  const steps = useMemo(
    () => (path ? stepsForPath(path, flowOptions) : []),
    [path, flowOptions],
  );
  const state = {
    campaignId,
    videoId,
    caption,
    accountIds,
    scheduledAt,
    settingsGaps,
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
    // `selectedAccounts`, NOT `accountIds`. An id can only be picked while the
    // account is live, but `campaigns` is refetched while this composer stays
    // mounted (the Reconnect button on this very step opens the accounts modal,
    // whose close refetches) — so a picked account can go stale underneath the
    // selection. Sending its id schedules a post that can never publish, which
    // is the whole defect this staleness pass exists to stop.
    const postToAccountIds = selectedAccounts.map((a) => a.id);
    if (postToAccountIds.length === 0) {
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
        postToAccountIds,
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
    selectedAccounts,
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
      void handleFinish();
      return;
    }
    const next = nextStep(path, step, flowOptions);
    if (next) setStep(next);
  }, [flowOptions, handleFinish, isLastStep, path, step]);

  const goBack = useCallback(() => {
    if (!path) return;
    const prev = previousStep(path, step, flowOptions);
    if (prev) setStep(prev);
    else resetAll();
  }, [flowOptions, path, resetAll, step]);

  /** Enter a path on ITS first step — which is `campaign` unless it was
   *  dropped for having nothing to decide. Never hard-code `video`. */
  const startPath = useCallback(
    (p: ComposerPath) => {
      setPath(p);
      setStep(stepsForPath(p, flowOptions)[0]);
    },
    [flowOptions],
  );

  // ─── The fork (step 0) ────────────────────────────────────────────────────

  if (path === null) {
    return (
      <div className="mx-auto w-full max-w-2xl py-4 sm:py-8">
        <h2 className="text-center text-lg font-semibold text-themed">
          What are you making?
        </h2>
        <p className="mt-1 text-center text-sm text-themed-muted">
          Pick one — you can change everything later.
        </p>
        <div className="mt-6 grid gap-3 sm:mt-8 sm:grid-cols-2 sm:gap-4">
          {/* The Post path ends in a publish, so maintenance mode closes it.
              The Plan path stays open on purpose: planning is the thing the
              pause is designed to preserve. */}
          <PathCard
            icon={<UploadCloud className="h-6 w-6" />}
            title="Post"
            subtitle="I have the video"
            onClick={() => startPath("post")}
            disabled={postingPausedNow}
          />
          <PathCard
            icon={<Clapperboard className="h-6 w-6" />}
            title="Plan"
            subtitle="I need to plan it"
            onClick={() => startPath("plan")}
          />
        </div>
        <PostingPausedNote className="mt-3 text-center" />
      </div>
    );
  }

  // ─── One step at a time ───────────────────────────────────────────────────

  const currentIndex = stepIndex(path, step, flowOptions);
  const blocked = blockedReason(step, state);

  return (
    <div className="mx-auto w-full max-w-2xl py-4 sm:py-6">
      {/* Progress — dots, not a wizard chrome bar. */}
      <div className="mb-5 flex items-center gap-3">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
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
                  : "bg-black/10 dark:bg-white/10"
              }`}
            />
          ))}
        </div>
        <span className="text-xs tabular-nums text-themed-dim">
          {currentIndex + 1}/{steps.length}
        </span>
      </div>

      <Card className="p-5 sm:p-6">
        <h2 className="text-base font-semibold text-themed">
          {COMPOSER_STEP_TITLES[step]}
        </h2>
        <p className="mt-1 text-sm text-themed-muted">
          {COMPOSER_STEP_HINTS[step]}
        </p>
        {/* Owner 2026-08-03: "there's no step for me to upload the video... I
            think that's a bug." Resolved as NOT a bug — the Plan flow plans
            first and films later by design (`reference` only ever appears in
            PLAN_TAIL, never POST_TAIL) — but the absence read as broken with
            no copy to say otherwise. This is the one line that makes it read
            as intentional. */}
        {step === "reference" && (
          <p className="mt-1 text-xs text-themed-dim">
            You&apos;ll upload the video later — this just plans it.
          </p>
        )}

        <div className="mt-5">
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
                  requireApproval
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
          {step === "clips" && (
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
                  className="w-full resize-y rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-blue-600/40 dark:bg-white/5"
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
                  className="w-full rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-blue-600/40 dark:bg-white/5"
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
              <p className="text-xs text-themed-dim">
                Times are in your timezone. You can move it later by dragging
                the row in the Planner.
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
        </div>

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
            disabled={!canAdvance(step, state) || submitting || uploading}
          >
            {submitting ? (
              <span className="inline-flex items-center gap-2">
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Scheduling"
                  size={14}
                />
                Scheduling…
              </span>
            ) : isLastStep ? (
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4" />
                Schedule it
              </span>
            ) : (
              "Continue"
            )}
          </Button>
        </div>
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
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly onClick: () => void;
  /** POSTING_PAUSED closes the Post path. The Plan path stays open — planning
   * is exactly what maintenance mode preserves. */
  readonly disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...postingPausedControlProps(disabled)}
      className="group flex flex-col items-center gap-2 rounded-2xl border border-themed bg-white px-6 py-8 text-center transition-all hover:-translate-y-0.5 hover:border-[var(--color-primary)] hover:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 disabled:cursor-not-allowed disabled:opacity-100 disabled:hover:translate-y-0 disabled:hover:border-themed disabled:hover:shadow-none disabled:!bg-neutral-100 disabled:!text-neutral-500 dark:bg-white/[0.04] dark:hover:bg-white/[0.07] dark:disabled:!bg-neutral-900 dark:disabled:!text-neutral-500 dark:disabled:!border-neutral-800"
    >
      <span className="text-themed-muted transition-colors group-hover:text-[var(--color-primary)]">
        {icon}
      </span>
      <span className="text-base font-semibold text-themed">{title}</span>
      <span className="text-sm text-themed-muted">{subtitle}</span>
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
      className="rounded-2xl border border-themed p-4"
    >
      <h3 className="text-sm font-semibold text-themed">{title}</h3>
      <p className="mt-0.5 mb-3 text-xs text-themed-dim">{hint}</p>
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
      <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3">
        <Check className="h-4 w-4 shrink-0 text-emerald-500" />
        <span className="min-w-0 flex-1 truncate text-sm text-themed">
          {videoName || "Video uploaded"}
        </span>
        <button
          type="button"
          onClick={onClear}
          aria-label="Remove this video"
          className="rounded-md p-1 text-themed-dim transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/10"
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
        <div className="h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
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
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-blue-600/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
          className="rounded-md p-1 text-themed-dim transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/10"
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
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-blue-600/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
                ? "border-[var(--color-primary)] bg-blue-600/10"
                : "border-themed bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10"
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
                    ? "border-[var(--color-primary)] bg-blue-600/10"
                    : "border-themed bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10"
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
            className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-medium text-themed transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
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
      className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-700 dark:text-blue-300"
    >
      {`Filming this one yourself? Once it's shot, open the row in your Planner and use "${access.label}" to hand the footage over.`}
    </p>
  );
}

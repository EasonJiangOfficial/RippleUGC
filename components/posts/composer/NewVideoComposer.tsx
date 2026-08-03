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
import { safeJson } from "@/lib/safe-json";
import {
  COMPOSER_STEP_HINTS,
  COMPOSER_STEP_TITLES,
  blockedReason,
  canAdvance,
  nextStep,
  previousStep,
  stepIndex,
  stepsForPath,
  type ComposerPath,
  type ComposerStepId,
} from "@/lib/planner/composer-steps";
import type { ReferenceVideoSnapshot } from "@/lib/planner/reference-video";

// ─── Wire shapes ────────────────────────────────────────────────────────────

export interface ComposerAccount {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
  readonly tokenExpiresAt: string | null;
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

  const [path, setPath] = useState<ComposerPath | null>(null);
  const [step, setStep] = useState<ComposerStepId>("video");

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

  /** Live accounts for the chosen campaign (expired tokens can't publish). */
  const availableAccounts = useMemo(() => {
    const source = campaign ? campaign.connectedAccounts : [];
    return source.filter(
      (a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date(),
    );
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

  const steps = path ? stepsForPath(path) : [];
  const state = { videoId, caption, accountIds, scheduledAt };
  const isLastStep = path !== null && nextStep(path, step) === null;

  // Auto-pick the only campaign there is — a picker with one option is not a
  // decision, it is a speed bump.
  useEffect(() => {
    if (!campaignId && campaigns.length === 1) setCampaignId(campaigns[0].id);
  }, [campaigns, campaignId]);

  // Seed hashtags from the campaign's defaults, but never overwrite typing.
  const hashtagsTouchedRef = useRef(false);
  useEffect(() => {
    if (hashtagsTouchedRef.current) return;
    const defaults = campaign?.defaultHashtags?.trim();
    if (defaults) setHashtags(defaults);
  }, [campaign]);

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
    setStep("video");
    setPostId(null);
    setVideoId(null);
    setVideoName("");
    setCaption("");
    setHashtags("");
    hashtagsTouchedRef.current = false;
    setAccountIds([]);
    setScheduledAt(localDatetimeIn(60));
    setReference(null);
    setUploadPct(0);
    setAdvancedOpen(false);
    setTiktokByAccount({});
    setYoutubeByAccount({});
    setInstagramByAccount({});
  }, []);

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

    if (accountIds.length === 0) {
      toast.error("Pick at least one account.");
      return;
    }
    const when = new Date(scheduledAt);
    if (Number.isNaN(when.getTime()) || when <= new Date()) {
      toast.error("Pick a schedule time in the future.");
      return;
    }
    // Mirror the server's TikTok gate client-side so the user sees WHICH
    // account is incomplete instead of a generic 400 after a round-trip.
    for (const a of tiktokSelected) {
      const s = tiktokByAccount[a.id];
      if (!s || !isTikTokSettingsValid(s)) {
        setAdvancedOpen(true);
        toast.error(
          `TikTok @${a.username}: pick who can view this post under Advanced settings.`,
        );
        return;
      }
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
      if (videoId) body.videoId = videoId;
      if (tiktokSelected.length > 0) {
        body.tiktokSettings = Object.fromEntries(
          tiktokSelected.map((a) => [a.id, tiktokByAccount[a.id]]),
        );
      }
      if (youtubeSelected.length > 0) {
        body.youtubeSettings = Object.fromEntries(
          youtubeSelected.map((a) => [
            a.id,
            youtubeByAccount[a.id] ?? {
              ...DEFAULT_YOUTUBE_SETTINGS,
              title: caption.slice(0, 95),
            },
          ]),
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
    resetAll,
    scheduledAt,
    tiktokByAccount,
    tiktokSelected,
    toast,
    videoId,
    youtubeByAccount,
    youtubeSelected,
  ]);

  const goNext = useCallback(() => {
    if (!path) return;
    if (isLastStep) {
      void handleFinish();
      return;
    }
    const next = nextStep(path, step);
    if (next) setStep(next);
  }, [handleFinish, isLastStep, path, step]);

  const goBack = useCallback(() => {
    if (!path) return;
    const prev = previousStep(path, step);
    if (prev) setStep(prev);
    else resetAll();
  }, [path, resetAll, step]);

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
          <PathCard
            icon={<UploadCloud className="h-6 w-6" />}
            title="Post"
            subtitle="I have the video"
            onClick={() => {
              setPath("post");
              setStep("video");
            }}
          />
          <PathCard
            icon={<Clapperboard className="h-6 w-6" />}
            title="Plan"
            subtitle="I need to plan it"
            onClick={() => {
              setPath("plan");
              setStep("reference");
            }}
          />
        </div>
      </div>
    );
  }

  // ─── One step at a time ───────────────────────────────────────────────────

  const currentIndex = stepIndex(path, step);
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

        <div className="mt-5">
          {step === "video" && (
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
          )}

          {step === "reference" && (
            <ReferenceStep
              reference={reference}
              onOpenPicker={() => void openPicker()}
              onClear={() => setReference(null)}
            />
          )}

          {step === "caption" && (
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={6}
              maxLength={2200}
              placeholder="Say something about this video…"
              aria-label="Caption"
              className="w-full resize-y rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-blue-600/40 dark:bg-white/5"
            />
          )}

          {step === "hashtags" && (
            <div className="space-y-2">
              <input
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
                They post after the caption. Leave it blank if you&apos;d rather
                not use any.
              </p>
            </div>
          )}

          {step === "platforms" && (
            <PlatformsStep
              campaigns={campaigns}
              campaignId={campaignId}
              onCampaignChange={(id) => {
                setCampaignId(id);
                setAccountIds([]);
              }}
              accounts={availableAccounts}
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
              youtubeByAccount={youtubeByAccount}
              instagramByAccount={instagramByAccount}
              caption={caption}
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
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-themed pt-5">
          {blocked && (
            <span className="mr-auto text-xs text-themed-dim">{blocked}</span>
          )}
          <Button
            type="button"
            variant="primary"
            onClick={goNext}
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
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col items-center gap-2 rounded-2xl border border-themed bg-white px-6 py-8 text-center transition-all hover:-translate-y-0.5 hover:border-[var(--color-primary)] hover:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:bg-white/[0.04] dark:hover:bg-white/[0.07]"
    >
      <span className="text-themed-muted transition-colors group-hover:text-[var(--color-primary)]">
        {icon}
      </span>
      <span className="text-base font-semibold text-themed">{title}</span>
      <span className="text-sm text-themed-muted">{subtitle}</span>
    </button>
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

// ─── Step ④ — platforms ─────────────────────────────────────────────────────

function PlatformsStep({
  campaigns,
  campaignId,
  onCampaignChange,
  accounts,
  accountIds,
  onToggleAccount,
  onConnectAccounts,
  advancedOpen,
  onToggleAdvanced,
  tiktokSelected,
  youtubeSelected,
  instagramSelected,
  tiktokByAccount,
  youtubeByAccount,
  instagramByAccount,
  caption,
  setTiktokByAccount,
  setYoutubeByAccount,
  setInstagramByAccount,
}: {
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  readonly campaignId: string;
  readonly onCampaignChange: (id: string) => void;
  readonly accounts: ReadonlyArray<ComposerAccount>;
  readonly accountIds: ReadonlyArray<string>;
  readonly onToggleAccount: (id: string) => void;
  readonly onConnectAccounts: () => void;
  readonly advancedOpen: boolean;
  readonly onToggleAdvanced: () => void;
  readonly tiktokSelected: ReadonlyArray<ComposerAccount>;
  readonly youtubeSelected: ReadonlyArray<ComposerAccount>;
  readonly instagramSelected: ReadonlyArray<ComposerAccount>;
  readonly tiktokByAccount: Record<string, TikTokSettings>;
  readonly youtubeByAccount: Record<string, YouTubeSettings>;
  readonly instagramByAccount: Record<string, InstagramSettings>;
  readonly caption: string;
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
      {/* A picker with one option is not a decision — only ask when it is. */}
      {campaigns.length > 1 && (
        <div className="space-y-1.5">
          <label
            htmlFor="composer-campaign"
            className="block text-xs font-medium text-themed-muted"
          >
            Campaign
          </label>
          <div className="relative">
            <select
              id="composer-campaign"
              value={campaignId}
              onChange={(e) => onCampaignChange(e.target.value)}
              className="w-full appearance-none rounded-xl border border-themed bg-black/5 py-2.5 pl-3 pr-9 text-sm text-themed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:bg-white/5"
            >
              <option value="">Select a campaign…</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim"
              aria-hidden
            />
          </div>
        </div>
      )}

      {accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-themed px-4 py-8 text-center">
          <p className="text-sm text-themed-muted">
            {campaigns.length === 0
              ? "Create a campaign first, then connect an account to it."
              : campaignId
                ? "No live accounts on this campaign yet."
                : "Pick a campaign above to see its accounts."}
          </p>
          {/* Offer "Connect an account" ONLY when connecting one is actually
              the fix. When the list is empty merely because no campaign is
              selected yet, the creator may well have three live accounts —
              telling them to connect another is a false affordance, and
              removing those is half of what this redesign is for (§2.1). */}
          {(campaigns.length === 0 || campaignId) && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={onConnectAccounts}
            >
              Connect an account
            </Button>
          )}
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
                    @{a.username}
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

      {/* ── Advanced settings (§9 Q32) ──────────────────────────────────
          Per-platform controls are moved BEHIND the fold, not cut. TikTok's
          are load-bearing (the server refuses a TikTok target without them),
          so the expander opens itself when a TikTok account is selected and
          its settings are still incomplete — see `handleFinish`. */}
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
          {advancedOpen && (
            <div className="space-y-5 border-t border-themed px-4 py-4">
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
                  settings={
                    youtubeByAccount[a.id] ?? {
                      ...DEFAULT_YOUTUBE_SETTINGS,
                      title: caption.slice(0, 95),
                    }
                  }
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

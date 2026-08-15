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

import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import Link from "next/link";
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
  Scissors,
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
import { BatchPlanPanel } from "@/components/posts/composer/BatchPlanPanel";
import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";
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
// ⚠️ `PlatformsStep` MOVED OUT OF THIS FILE (2026-08). The batch POST flow
// needs the identical accounts roster and the identical TikTok/YouTube/
// Instagram compliance controls — a batch that publishes has to clear exactly
// the gates `POST /api/posts` enforces for one post — and a second copy would
// be a second place for the TikTok privacy mirror to rot. It is a verbatim
// move; see ./ComposerPlatformsStep.tsx.
import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { safeJson } from "@/lib/safe-json";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
// ⛳ THE PREMIUM RAIL — the per-post choice between the free API rail and the
// partner's real-device rail. The control is shared with PlannerSlideout (one
// component, two homes, exactly like ComposerAssetsStep); the hide/disable rule
// and the price both live in lib/plan/premium-rail.ts.
import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import { usePremiumRailGate } from "@/components/posts/composer/use-premium-rail-gate";
import { PREMIUM_RAIL_OPT_IN_DEFAULT } from "@/lib/plan/publish-routing";
import {
  EDIT_PLAN_GATE_SHORT,
  EDIT_UNIT_SHORT,
  creditsLabel,
  editDoorBlock,
  trialEditsShort,
  type EditDoorBlock,
} from "@/lib/plan/cost-copy";
import { evaluateEditRequestReadiness } from "@/lib/editor/ingredients";
import { evaluatePremiumRailOffer } from "@/lib/plan/premium-rail";
// The ONE way out of a credit wall. NOT a hand-rolled `/credits` link: this
// preflights `GET /api/credits/packs` and refuses to navigate when nothing is
// sellable, so a blocked creator is never walked to a page that can only say no.
import { startCreditTopup } from "@/components/credits/start-topup";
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
} from "@/lib/planner/composer-steps";
// The 24-hour auto-editing notice. Declared next to the publish gates it warns
// about (lib/posts/edit-gates.ts) so the promise and the enforcement are one
// unit — that module is pure, with a type-only Prisma import, so it is safe in
// a client bundle.
import { AUTO_EDIT_SCHEDULE_NOTICE } from "@/lib/posts/edit-gates";
import type {
  ReferenceVideoSnapshot,
  ReferenceVideoType,
} from "@/lib/planner/reference-video";
import {
  ComposerAssetsStep,
  assetsStepRefusal,
} from "@/components/posts/composer/ComposerAssetsStep";
import type {
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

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
  /**
   * ⛳ IS THIS A BOOSTED CAMPAIGN? (owner, 2026-08-12). Gates
   * `PremiumRailControl` — premium posting only exists inside a boosted
   * campaign. Absent/stale payload ⇒ treated as NOT boosted, the fail-safe
   * direction (never offer what the server would refuse).
   */
  readonly fulfilment?: "NORMAL" | "BOOSTED" | null;
}

export interface NewVideoComposerProps {
  readonly campaigns: ReadonlyArray<ComposerCampaign>;
  /** Called after a post is scheduled, so the Planner refetches. */
  readonly onCreated: () => void;
  /** Opens the accounts modal — the only fix for "no accounts connected". */
  readonly onConnectAccounts: () => void;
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

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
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
): ComposerAccount[] {
  return accounts.filter(
    (a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date(),
  );
}

// ─── Component ──────────────────────────────────────────────────────────────

export function NewVideoComposer({
  campaigns,
  onCreated,
  onConnectAccounts,
  editingAvailable,
}: NewVideoComposerProps) {
  const toast = useToast();

  const [path, setPath] = useState<ComposerPath | null>(null);
  const [step, setStep] = useState<ComposerStepId>("campaign");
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

  // ─── The premium (partner real-device) rail — owner, 2026-08-08 ───────────
  //
  // *"I keep the normal api posting for all plans … then have OPTION to do the
  // higher quality posting with warmup and thats on the credit system"*.
  //
  // ⚠️ INITIALISES TO `PREMIUM_RAIL_OPT_IN_DEFAULT` (false), IMPORTED RATHER
  // THAN TYPED. The default is the product — every post that does not opt in
  // takes the free API rail — and reading it from the module that documents it
  // means a change to that decision cannot leave this composer behind.
  // `resetAll` puts it back for the same reason `autoEdit` is reset: the second
  // post of a session must never inherit the first one's paid opt-in.
  const [premiumRail, setPremiumRail] = useState(PREMIUM_RAIL_OPT_IN_DEFAULT);
  // Fetched LAZILY, the first time the SCHEDULE step is reached — the step the
  // control lives on. Most of a composer session happens before that, and a
  // gate probe on mount would run for every creator including the ones the
  // control is never rendered for.
  const { gate: premiumRailGate } = usePremiumRailGate(step === "schedule");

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
  const availableAccounts = useMemo(
    () => eligibleAccounts(campaign ? campaign.connectedAccounts : []),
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
   * The flow's SHAPE is data-dependent on TWO facts: the campaign step exists
   * only when choosing one is a real decision, and the `assets` (editing) step
   * exists only for a tier that HAS editing — LITE's is omitted entirely rather
   * than shown-and-refused (owner, 2026-08-08). Memoised so the "current step
   * fell out of the flow" guard below has stable deps.
   */
  const flowOptions = useMemo(
    () => ({ campaignCount: campaigns.length, editingAvailable }),
    [campaigns.length, editingAvailable],
  );
  const steps = useMemo(
    () => (path ? stepsForPath(path, flowOptions) : []),
    [path, flowOptions],
  );
  /**
   * ⛳ IS THE `assets` STEP SHOWING A REFUSAL INSTEAD OF ITS CONTROLS?
   *
   * The SAME predicate the step itself renders from (`assetsStepRefusal`),
   * lifted so `canAdvance` can see it — see `ComposerState.assetsRefused`.
   *
   * Without it, a refusing assets step with the editor toggle ON and an empty
   * tray disabled Continue while the panel had already REPLACED the toggle
   * that would clear it: a screen whose only control could not be enabled. The
   * Edit card made that reachable in one click by arriving with the toggle on,
   * but it was never the card's bug alone — a creator whose balance dropped
   * mid-flow hit the same wall.
   */
  const assetsRefused =
    assetsStepRefusal({
      gate: editGate,
      hasReferenceVideo: reference !== null,
      assetCount: assets.length,
    }) !== null;

  const state = {
    campaignId,
    videoId,
    caption,
    accountIds,
    scheduledAt,
    // The `assets` step's completeness is the AGREEMENT of these two — see
    // `canAdvance` in lib/planner/composer-steps.ts.
    autoEdit,
    assetCount: assets.length,
    assetsRefused,
    settingsGaps,
  };
  const isLastStep = path !== null && nextStep(path, step, flowOptions) === null;

  /**
   * ⛳ WHAT PRESSING "Schedule it" IS ABOUT TO COST (owner, 2026-08-14: *"make
   * sure it's pretty obvious editing costs 4 credits while posting costs .50
   * per platform"*).
   *
   * The same rule the editor request's Submit already follows (owner,
   * 2026-08-08: *"the button at the bottom should tell me how much credits it
   * costs"*), applied to the other metered action. `PremiumRailControl` shows
   * the breakdown four rows up; this puts the TOTAL on the irreversible press
   * itself, so the last thing read before committing is the price.
   *
   * `null` — and the button keeps its plain label — in every case where a
   * number would be a lie:
   *   • the premium rail is OFF (the default). This post uses the free API rail
   *     and costs nothing; a credit figure here would price posting itself,
   *     which is unmetered on every plan (lib/plan/cost-copy.ts's header).
   *   • the plan is not credit-metered (LITE / FREE / ADMIN / a trial). Spec Q8.
   *   • the rail is not offered at all, so nothing is being bought.
   *
   * The figure is the OFFER's `requiredCredits`, already multiplied by the
   * selected platform count — never a literal, and never re-multiplied here.
   */
  const scheduleCostLabel = useMemo(() => {
    if (!premiumRail) return null;
    const offer = evaluatePremiumRailOffer(
      premiumRailGate,
      selectedAccounts.length,
      campaign?.fulfilment === "BOOSTED",
    );
    if (!offer.offered || !offer.creditMetered) return null;
    return creditsLabel(offer.requiredCredits);
  }, [premiumRail, premiumRailGate, selectedAccounts.length, campaign?.fulfilment]);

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
    if (!campaignId && campaigns.length === 1) {
      setCampaignId(campaigns[0].id);
      setAccountIds(eligibleAccounts(campaigns[0].connectedAccounts).map((a) => a.id));
    }
  }, [campaigns, campaignId]);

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
          toast.error("Too many requests. Wait a moment and try again.");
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
      if (id === campaignId) return;
      setCampaignId(id);
      const next = campaigns.find((c) => c.id === id);
      setAccountIds(
        eligibleAccounts(next ? next.connectedAccounts : []).map((a) => a.id),
      );
    },
    [campaignId, campaigns],
  );

  const resetAll = useCallback(() => {
    setPath(null);
    // All the way out, to Post-or-Plan. A reset is "start again", and landing
    // back on one-or-many would strand a creator who wanted the other path.
    setFork("root");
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
    // Fresh arrival, opt-out default: every eligible account of the (surviving)
    // campaign starts selected — see `eligibleAccounts`.
    setAccountIds(eligibleAccounts(campaign?.connectedAccounts ?? []).map((a) => a.id));
    setScheduledAt(localDatetimeIn(60));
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
    setEditorNotes("");
    // Back to the API rail. The premium rail is a per-POST choice that costs
    // real credits, so inheriting it would spend a creator's balance on a post
    // they never opted in for — the same per-request-consent argument as the
    // editor toggle directly above.
    setPremiumRail(PREMIUM_RAIL_OPT_IN_DEFAULT);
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

  // ─── Plan-path ingredients (owner, 2026-08-03) ────────────────────────────

  /**
   * Fetch the editing gate ONCE, lazily. Called when the assets step mounts.
   *
   * `gateFetchedRef` (not the state) is the lock — two renders in the same tick
   * both see `editGate === null` and would both fetch.
   */
  const loadEditGate = useCallback(async () => {
    if (gateFetchedRef.current) return;
    gateFetchedRef.current = true;
    try {
      const res = await fetch("/api/editing/requests");
      if (!res.ok) return;
      const body = await safeJson<{ gate?: EditRequestGateDto }>(res);
      if (body?.gate) setEditGate(body.gate);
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
   * When `assetsStepRefusal` reports INSUFFICIENT_CREDITS the whole assets step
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
    if (step === "assets") void loadEditGate();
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
    async (scheduledPostId: string): Promise<string> => {
      const referenceVideoId = reference?.referenceVideoId?.trim();
      if (!referenceVideoId) {
        // Q12.3: the reference video is REQUIRED, and it is NOT NULL in the
        // database — a request without one cannot be persisted at all. The
        // assets step says so before any file is accepted; this is the
        // belt-and-braces for a reference cleared after uploading.
        return " Your files weren't sent: an editing request needs a reference video.";
      }
      try {
        const res = await fetch("/api/editing/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            referenceVideoId,
            referenceVideoType: reference?.type ?? null,
            referenceVideoSnapshot: reference?.snapshot ?? null,
            campaignId: campaignId || null,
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
          }),
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: string }>(res);
          return ` Your post is planned, but the files weren't sent: ${
            body?.error ?? "the editing request was refused."
          }`;
        }
        // ONE sentence now, not two. The old pair said "queued for an
        // automatic first pass" vs "your editor cuts it by hand" — which, in
        // the owner's vocabulary, described the SAME thing in opposite words.
        // Reaching this line at all means the toggle was on.
        return " Your material is with the editors.";
      } catch {
        return " Your post is planned, but the files couldn't be sent to an editor.";
      }
    },
    [assets, autoEdit, campaignId, caption, editorNotes, reference],
  );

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
      if (videoId) body.videoId = videoId;
      // ⛳ THE RAIL. Sent ONLY when the creator opted in, so the overwhelming
      // majority of requests carry no field at all and the row keeps the
      // column's `false` default — "every existing client omits the field and
      // therefore keeps posting free, which is exactly right"
      // (app/api/posts/route.ts). The server re-decides eligibility,
      // availability and the charge from `resolvePublishRouting`; this flag is
      // a request, never a grant.
      if (premiumRail) body.premiumRail = true;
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
      // ⚠️ AND THE TIER, THIRD. `editingAvailable === false` OMITS the `assets`
      // step, so a LITE creator can never stage a file or flip the toggle and
      // the first two terms are already false — this is belt AND braces for the
      // one case they are not: a plan that changed mid-composer, after material
      // was staged. Attempting the handoff there would be a guaranteed 403 and a
      // scary toast on an otherwise successful post. `!== false` rather than
      // truthiness, because `undefined` (not yet known) must not block a PRO
      // creator's handoff.
      if (
        path === "plan" &&
        editingAvailable !== false &&
        autoEdit &&
        assets.length > 0
      ) {
        handoffNote = await sendToEditor(id);
      }

      toast.success(
        videoId
          ? "Scheduled. Ripple will post it for you."
          : `Added to your planner.${handoffNote}`,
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
    assets.length,
    autoEdit,
    caption,
    campaignId,
    editingAvailable,
    ensureDraft,
    hashtags,
    instagramByAccount,
    instagramSelected,
    onCreated,
    path,
    preflightError,
    premiumRail,
    resetAll,
    resolveYouTube,
    scheduledAt,
    sendToEditor,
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

  /**
   * ⛳ THE EDIT DOOR (owner, 2026-08-14: *"add a block for editing it"* … *"for
   * sending it off to the editro"*).
   *
   * ═══ WHICH OF THE THREE EDITING SYSTEMS THIS ROUTES TO, AND WHY ═══════════
   * `EditRequest` — THE MARKETPLACE. A creator raises a request, it goes to the
   * editor pool, an editor claims it, credits are charged and refunded on a
   * timer if nobody delivers. That is "sending it off to the editor" in the
   * owner's words, and it is the only one of the three a CREATOR can start:
   *   • `EditTask` is the INTERNAL queue/pool. It is created and claimed on the
   *     editor side; a creator has no verb for it.
   *   • `ScheduledPost.editedByUserId` is ASSIGNMENT — stamping which member of
   *     your own org owns an edit that already exists on a planner row. There
   *     is nothing to "send off"; the row is already yours.
   *
   * ═══ IT IS A DOOR ONTO AN EXISTING FLOW, NOT A FOURTH ONE ═════════════════
   * The reachable entry point for an `EditRequest` from the composer is the
   * PLAN path's `assets` step: stage the material, and `handleFinish` calls
   * `sendToEditor`. So this card starts the Plan path with the editor opt-in
   * ALREADY MADE, exactly as `PostEditRequestPanel` does in the slideout — its
   * `autoEdit` defaults ON there for the identical reason, verbatim: *"the
   * creator got in by pressing a button that says 'Send this to an editor', so
   * the opt-in already happened."*
   *
   * ⚠️ IT CANNOT SKIP STRAIGHT TO `assets`, AND THAT IS NOT LAZINESS. A
   * reference video is a HARD precondition for an edit request (Q12.3, the
   * `NO_REFERENCE_VIDEO` blocker in `evaluateEditRequestReadiness` — the same
   * predicate `POST /api/editing/requests` runs), and the campaign scopes
   * everything after it. Jumping the creator past either would land them on a
   * screen whose Submit can never enable.
   */
  const startEditPath = useCallback(() => {
    setAutoEdit(true);
    startPath("plan");
  }, [startPath]);

  /**
   * The editing gate, fetched when the composer OPENS rather than when the
   * `assets` step mounts, because the fork screen now has to say what an edit
   * costs before the creator has chosen anything.
   *
   * `loadEditGate` is idempotent (`gateFetchedRef`), so this does not race or
   * duplicate the assets step's own call — it just wins it. Skipped entirely
   * for a tier with no editing: there is no price to quote and no request to
   * make, so the request would be pure waste.
   */
  useEffect(() => {
    if (editingAvailable === false) return;
    void loadEditGate();
  }, [editingAvailable, loadEditGate]);

  /**
   * ⛳ WHAT THE EDIT CARD SAYS, PER TIER — and none of the four branches
   * renders a figure the account could not actually be charged.
   *
   *   metered (PRO/MAX)  the price, in its unit: `4 credits per video`. From
   *                      `EDIT_UNIT_SHORT`, i.e. `priceCredits("EDIT")`, the
   *                      same table the request debits — never a literal 4, and
   *                      never per-platform (an edit does not multiply with
   *                      fan-out; see lib/plan/cost-copy.ts).
   *   trial              NO credit figure. A trialing creator is not
   *                      credit-metered at all (owner, 2026-08-13: *"just dont
   *                      even do credits for the trial"*) but DOES have a
   *                      finite subsidised-edit budget, so that budget is the
   *                      honest thing in the price's place.
   *   LITE / FREE        no editing on the tier. Handled by `editPlanGated`
   *                      below, which turns the card into a route to /pricing
   *                      rather than a door into a flow that would refuse them.
   *   ADMIN / unknown    nothing. Silence beats a number that is not true, and
   *                      the slot's reserved height means the row does not jump
   *                      when the gate lands.
   */
  const editDoor = useMemo((): EditDoorBlock | null => {
    // The tier prop resolves after mount and can be `undefined` ("not known");
    // when it says LITE outright there is no gate to consult and no editing to
    // price, so it answers on its own.
    if (editingAvailable === false) {
      return { note: EDIT_PLAN_GATE_SHORT, href: "/pricing" };
    }
    if (!editGate) return null;
    /**
     * ⚠️ THE ACCOUNT-ONLY QUESTION, ASKED WITH THE POST'S FIELDS NEUTRALISED.
     * `hasReferenceVideo: true` and one ingredient are passed deliberately: at
     * the fork screen there IS no post yet, and those two blockers are decided
     * inside the flow. Feeding their real (empty) values would report
     * `NO_REFERENCE_VIDEO` for every creator and close the door on everyone.
     * What is left are exactly the four ACCOUNT blockers, which is the only
     * question this card can honestly answer.
     */
    const readiness = evaluateEditRequestReadiness({
      planEligible: editGate.planEligible,
      creditMetered: editGate.creditMetered,
      balanceCredits: editGate.balanceCredits,
      requiredCredits: editGate.requiredCredits,
      trialEditsRemaining: editGate.trialEditsRemaining ?? null,
      accountFrozen: editGate.accountStatus === "FROZEN",
      hasReferenceVideo: true,
      ingredientCount: 1,
      ingredientBytes: 0,
      autoEdit: true,
    });
    return editDoorBlock(readiness.blockers[0]);
  }, [editingAvailable, editGate]);

  const editCardNote = useMemo(() => {
    if (editDoor) return editDoor.note;
    if (!editGate) return null;
    if (editGate.creditMetered) return EDIT_UNIT_SHORT;
    return trialEditsShort(editGate.trialEditsRemaining ?? null);
  }, [editDoor, editGate]);


  // ─── The fork (step 0) ────────────────────────────────────────────────────

  /**
   * ⛳ THE BULK DOOR — the batch panel (owner, 2026-08).
   *
   * It is a SIBLING STATE of `path`, not a third `ComposerPath`, and that is
   * deliberate. `ComposerPath` is the input to `stepsForPath` / `canAdvance` /
   * `nextStep` — a step machine whose entire premise is ONE decision per screen
   * for ONE post. A batch has no `videoId`, no `accountIds` and no single
   * `scheduledAt`, so every one of those functions would need a "not
   * applicable" branch, and `ComposerState` would grow fields that are
   * meaningless on the single paths. Rendering a separate panel keeps the step
   * machine exactly as narrow as it is, which is why it is testable.
   *
   * `onBack` returns to the ONE-OR-MANY screen, not to Post-or-Plan: the
   * creator got here by answering "many", so back is "let me answer again".
   */
  if (batchOpen) {
    return (
      <BatchPlanPanel
        campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
        onBack={() => setBatchOpen(false)}
        onPlanned={onCreated}
      />
    );
  }

  /**
   * ⛳ THE OTHER BULK DOOR — many FINISHED videos, scheduled for real.
   *
   * The same sibling-of-`path` argument as the batch PLAN panel above, and the
   * same `onBack` rule: back is the ONE-OR-MANY question, because that is the
   * answer the creator gave to get here.
   *
   * ⚠️ IT TAKES THE FULL `campaigns`, NOT `{id,name}`. This panel picks
   * ACCOUNTS, so it needs each campaign's roster and each account's token
   * expiry — the batch PLAN panel never picks accounts and so never needed
   * them. That difference is the whole distinction between the two flows.
   */
  if (batchPostOpen) {
    return (
      <BatchPostPanel
        campaigns={campaigns}
        onBack={() => setBatchPostOpen(false)}
        onScheduled={onCreated}
        onConnectAccounts={onConnectAccounts}
      />
    );
  }

  if (path === null && fork === "post-count") {
    return (
      <div className="mx-auto w-full max-w-3xl py-4 sm:py-8">
        <div className="mb-5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setFork("root")}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>
        <h2 className="text-center text-lg font-semibold text-themed">
          How many are you posting?
        </h2>
        <p className="mt-1 text-center text-sm text-themed-muted">
          {/* ⚠️ IT SAYS "GO OUT", AND THAT IS NOT DECORATION. The Plan fork's
              equivalent line says both options "land in the same planner",
              because neither of them publishes. Both options HERE publish and
              both cost what a single post costs, so the sentence that sets
              expectations has to say so before the creator commits twenty. */}
          Both go out for real on the schedule you set.
        </p>
        {/* The card NAMES are shared with the Plan fork's screen on purpose:
            these are the same two answers to the same question, and a creator
            who has seen one screen should not have to re-read the other. They
            live on different screens, so no selector is ambiguous. */}
        <div className="mt-6 grid gap-3 sm:mt-8 sm:grid-cols-2 sm:gap-4">
          <PathCard
            icon={<UploadCloud className="h-6 w-6" />}
            title="Just one"
            subtitle="Walk me through a single video"
            onClick={() => startPath("post")}
          />
          <PathCard
            icon={<Layers className="h-6 w-6" />}
            title="Many at once"
            subtitle="Upload finished videos and space them out"
            onClick={() => setBatchPostOpen(true)}
          />
        </div>
      </div>
    );
  }

  if (path === null && fork === "plan-count") {
    return (
      <div className="mx-auto w-full max-w-3xl py-4 sm:py-8">
        <div className="mb-5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setFork("root")}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>
        <h2 className="text-center text-lg font-semibold text-themed">
          How many are you planning?
        </h2>
        <p className="mt-1 text-center text-sm text-themed-muted">
          Both land in the same planner: one is a guided walk, the other is a
          pile of clips.
        </p>
        {/* TWO CARDS, NOT THREE-ACROSS. The grid is `sm:grid-cols-2` so neither
            card is a narrow column at 390px, where the fork's previous
            three-across layout put "Batch plan vids" on its own line anyway. */}
        <div className="mt-6 grid gap-3 sm:mt-8 sm:grid-cols-2 sm:gap-4">
          <PathCard
            icon={<Clapperboard className="h-6 w-6" />}
            title="Just one"
            subtitle="Walk me through a single video"
            onClick={() => startPath("plan")}
          />
          {/* The subtitle deliberately avoids the words the root cards own
              ("the video", "plan it"): the composer walk tests select a path by
              its accessible NAME, and a card that matched an existing regex
              would silently reroute them. */}
          <PathCard
            icon={<Layers className="h-6 w-6" />}
            title="Many at once"
            subtitle="Upload a pile of clips and spread them out"
            onClick={() => setBatchOpen(true)}
          />
        </div>
      </div>
    );
  }

  if (path === null) {
    return (
      <div className="mx-auto w-full max-w-3xl py-4 sm:py-8">
        <h2 className="text-center text-lg font-semibold text-themed">
          What are you making?
        </h2>
        <p className="mt-1 text-center text-sm text-themed-muted">
          Pick one. You can change everything later.
        </p>
        {/* ⚠️ THE TITLES AND SUBTITLES HERE ARE LOAD-BEARING STRINGS. Every
            composer walk test and every visual capture selects a path by the
            card's ACCESSIBLE NAME (`/Post.*I have the video/`,
            `/Plan.*I need to plan it/`, `/^Post/`, `/^Plan/`). The bulk door
            moved BEHIND Plan in 2026-08 (owner: *"there should be an option to
            bulk or single plan videos when you get onto the flow"*) precisely
            so this screen did not have to grow a third name that could collide
            with one of those.

            ⛳ THE THIRD CARD (owner, 2026-08-14) OBEYS THE SAME RULE: "Edit" /
            "I need it edited" shares no word with either existing selector, so
            no walk test silently reroutes. All three are a one-word verb plus
            a first-person clause of the same length — that symmetry is what
            makes the new one read as a peer rather than an addition.

            ⚠️ THREE-ACROSS IS ONE JUMP, 1 → 3, NEVER 1 → 2 → 3. `sm:grid-cols-2`
            with three children puts a full-width orphan under a pair at every
            width between 640px and the next breakpoint, which is exactly the
            "let the grid do whatever it does" outcome. Stacked below `sm`
            (verified reasoning at 390px: one column, no horizontal scroll, each
            card full width), three equal columns from `sm` up. `items-stretch`
            is the grid default, so the three cards share a height and the
            reserved note slot keeps their three text baselines aligned even
            though only one of them carries a price. */}
        <div className="mt-6 grid gap-3 sm:mt-8 sm:grid-cols-3 sm:gap-4">
          <PathCard
            icon={<UploadCloud className="h-6 w-6" />}
            title="Post"
            subtitle="I have the video"
            onClick={() => setFork("post-count")}
          />
          <PathCard
            icon={<Clapperboard className="h-6 w-6" />}
            title="Plan"
            subtitle="I need to plan it"
            onClick={() => setFork("plan-count")}
          />
          {/* ⛳ SENDING IT OFF TO AN EDITOR — the `EditRequest` marketplace.
              See `startEditPath` for which of the three editing systems this
              is and why, and for why it starts the Plan flow rather than
              jumping to its `assets` step.

              A TIER WITHOUT EDITING GETS A ROUTE, NOT A REFUSAL. Rendering the
              button would open a Plan flow whose `assets` step is omitted for
              exactly that tier — the creator would walk four screens and never
              find the thing they clicked for, which is the dead end this must
              not be. Hiding it teaches nothing. So it becomes a link to
              /pricing carrying the reason, which is what
              `PostEditRequestPanel`'s plan gate already does in sentences. */}
          <PathCard
            icon={<Scissors className="h-6 w-6" />}
            title="Edit"
            subtitle="I need it edited"
            note={
              editCardNote && (
                <PathCardNote tone={editDoor ? "gate" : "cost"}>
                  {editCardNote}
                </PathCardNote>
              )
            }
            {...(editDoor
              ? { href: editDoor.href }
              : { onClick: startEditPath })}
          />
        </div>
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
            You&apos;ll upload the video later. This just plans it.
          </p>
        )}

        <div className="mt-5">
          {step === "campaign" && (
            <CampaignStep
              campaigns={campaigns}
              campaignId={campaignId}
              onCampaignChange={handleCampaignChange}
            />
          )}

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

          {/* Owner 2026-08-08: "there should be a toggle for auto editing on
              then it allows importing material which is required, for
              autoediting material is required not optional, if the toggle is
              off then dont allow user to upload material."

              Its own step rather than a tray on the reference step — argued in
              lib/planner/composer-steps.ts. It blocks ONLY when the toggle and
              the tray disagree; with the toggle off (the default) a creator
              still walks straight past, exactly as before. */}
          {step === "assets" && (
            <ComposerAssetsStep
              gate={editGate}
              hasReferenceVideo={reference !== null}
              assets={assets}
              autoEdit={autoEdit}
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
                  className="w-full resize-y rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] dark:bg-white/5"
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
                  className="w-full rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] dark:bg-white/5"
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
              {/*
                Owner, verbatim: "for the scheduling section of the plan post
                flow, if the person selected auto editing, mention how editing
                might take up to 24 hours and to take that into account when
                scheduling."

                ONLY when auto-edit is genuinely on for THIS post, which needs
                all three conditions — the Plan path (the Post path has no
                editing request at all), at least one staged asset (with nothing
                attached `sendToEditor` is never called, so the toggle is inert),
                and the toggle itself. Those are the exact same three the
                handoff in `handleFinish` runs on, so the notice appears if and
                only if an auto-edit request will actually be raised. Showing it
                to everyone would be a warning about a delay most creators are
                not subject to.

                The words live in lib/posts/edit-gates.ts next to the gates they
                describe, so the promise made here and the hold enforced there
                cannot drift apart.
              */}
              {autoEditNoticeVisible && (
                <p className="text-control text-themed-muted">
                  {AUTO_EDIT_SCHEDULE_NOTICE}
                </p>
              )}
              {/* ⛳ THE FULFILMENT RAIL — the ONE paid choice in this flow.

                  IT LIVES ON THE SCHEDULE STEP, not on `platforms` and not on
                  its own, for two reasons. First, this is the point of
                  DECISION: the creator is about to press "Schedule it", so the
                  cost is shown where it is about to be incurred rather than
                  four screens earlier where it would be forgotten. Second,
                  `lib/planner/composer-steps.ts` is explicit that a single
                  toggle does not earn its own screen ("a screen most creators
                  answer by pressing Continue") — and unlike the editor toggle
                  this one is not a precondition for anything, so it cannot
                  block `canAdvance` and is deliberately absent from it.

                  It RENDERS NOTHING for a tier the partner does not serve, or
                  on a deployment whose handoff Sheet is unconfigured — the two
                  states `resolvePublishRouting` silently downgrades. It is
                  DISABLED, with an explanation, when the selected campaign is
                  not BOOSTED (2026-08-12) — fixable from right here, unlike
                  the other two. See lib/plan/premium-rail.ts. */}
              <PremiumRailControl
                gate={premiumRailGate}
                checked={premiumRail}
                onChange={setPremiumRail}
                disabled={submitting}
                testId="composer-premium-rail-toggle"
                // ⛳ THE LIVE PRICE (2026-08-12): PREMIUM_POST costs 1 credit
                // PER PLATFORM now, so the shown total must track how many
                // accounts are selected — deselecting a platform here lowers
                // the price the control displays.
                platformCount={selectedAccounts.length}
                // ⛳ THE CAMPAIGN GATE (2026-08-12): no offer without a boosted
                // campaign backing it. `campaign` is null when none is
                // chosen, which correctly reads as NOT boosted.
                campaignBoosted={campaign?.fulfilment === "BOOSTED"}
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
          {/* ⛳ UNBLOCKED **AND EXPLAINED**. `canAdvance` stops blocking once
              the assets step is refusing (see `assetsRefused`), but a Continue
              that silently goes live under a panel saying "you can't send this
              to an editor" would leave the creator guessing what they are
              about to agree to. This is the one sentence that makes pressing
              it an informed choice: the post is still planned, just without an
              editor attached. Only on the step that owns the refusal. */}
          {!blocked && step === "assets" && assetsRefused && (
            <span
              data-testid="composer-assets-continue-note"
              className="mr-auto text-xs text-themed-dim"
            >
              Continue to plan this post without an editor.
            </span>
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
                {/* The price rides ON the commit, never instead of the verb:
                    the label still starts "Schedule it", which is what every
                    composer-walk test and the visual capture select by. */}
                {scheduleCostLabel
                  ? `Schedule it · ${scheduleCostLabel}`
                  : "Schedule it"}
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
          onCampaignChange={handleCampaignChange}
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

/**
 * ═══ THE SHARED SHELL, SO THREE CARDS STAY ONE COMPOSITION ═════════════════
 * Extracted when the screen grew a third option (owner, 2026-08-14: *"add a
 * block for editing it … for sending it off to the editro"*), because the
 * Edit card is sometimes a LINK (an ineligible tier is sent to /pricing rather
 * than into a flow that would refuse it) and sometimes a BUTTON. Forking the
 * class string would be the fastest way for the "bolted-on extra" to look like
 * one.
 *
 * ⛳ DEPTH IS STRUCTURAL NOW, NOT ATMOSPHERIC. This was `rounded-2xl` +
 * `hover:shadow-lg` + a lift — all three retired by
 * `docs/design/ripple-v2-visual-spec.md` ("Radius: 0 everywhere … Depth is
 * structural, never atmospheric … interactive cards sharpen to `border` weight
 * and take a `inset 0 2px 0` Klein edge on hover. No lift, no shadow"). All
 * THREE cards move together: a third card in the new language beside two in
 * the old would read as the bolted-on extra this screen must not have.
 *
 * ⚠️ PADDING IS TIGHTER THAN IT WAS (px-6 → px-4/sm:px-5) BECAUSE THE ROW IS
 * THREE WIDE NOW. At the `sm` breakpoint three cards inside `max-w-3xl` are
 * ~200px each; the old 24px side padding left ~150px for a 17-character
 * subtitle, which wrapped on the longest one and broke the row's rhythm.
 */
const PATH_CARD_CLASS =
  "group flex h-full flex-col items-center gap-2 border border-themed bg-white px-4 py-7 text-center transition-[border-color,box-shadow,color] duration-state ease-state hover:border-[var(--color-primary)] hover:shadow-[inset_0_2px_0_var(--color-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] sm:px-5 sm:py-8 dark:bg-white/[0.04] dark:hover:bg-white/[0.07]";

function PathCardBody({
  icon,
  title,
  subtitle,
  note,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly note?: React.ReactNode;
}) {
  return (
    <>
      <span className="text-themed-muted transition-colors duration-state ease-state group-hover:text-[var(--color-primary)]">
        {icon}
      </span>
      <span className="text-base font-semibold text-themed">{title}</span>
      <span className="text-sm text-themed-muted">{subtitle}</span>
      {/*
        ⚠️ THE SLOT IS ALWAYS PRESENT, EVEN WHEN EMPTY, AND THAT IS THE LAYOUT.
        Only one of the three cards costs money, so only one carries a note.
        Reserving the row on all three keeps the icons, titles and subtitles on
        the same three baselines across the row instead of letting the priced
        card push its neighbours out of alignment — and it stops the row
        jumping when the editing gate resolves after mount. `mt-auto` pins the
        note to the bottom edge so an unusually long one grows downward into
        the card's own padding rather than shoving the title up.
      */}
      <span className="mt-auto flex min-h-[18px] items-end pt-1.5">{note}</span>
    </>
  );
}

function PathCard({
  icon,
  title,
  subtitle,
  note,
  onClick,
  href,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly subtitle: string;
  /** The price, the trial budget, or the tier gate. Rendered by `PathCardNote`. */
  readonly note?: React.ReactNode;
  readonly onClick?: () => void;
  /**
   * Renders the card as a LINK instead of a button. Used for the one state
   * where starting the flow would be a dead end — see the Edit card.
   */
  readonly href?: string;
}) {
  const body = (
    <PathCardBody icon={icon} title={title} subtitle={subtitle} note={note} />
  );
  if (href) {
    return (
      <Link href={href} className={PATH_CARD_CLASS}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={PATH_CARD_CLASS}>
      {body}
    </button>
  );
}

/**
 * The card's cost/availability line — the spec's status recipe at card scale:
 * a 7px square plus a micro mono caps label, never a filled pill, radius 0.
 * The same register `CostMark` uses at the controls that actually spend, so a
 * creator meets one visual language for "this costs something" throughout.
 *
 * `tone="gate"` is for a tier that has no editing: muted rather than coloured,
 * because it is a fact about the plan and not a warning about this action.
 */
function PathCardNote({
  children,
  tone = "cost",
}: {
  readonly children: React.ReactNode;
  readonly tone?: "cost" | "gate";
}) {
  const color = tone === "gate" ? "text-themed-dim" : "text-themed-muted";
  return (
    <span
      data-testid="path-card-note"
      className={`inline-flex items-center gap-1.5 ${color}`}
    >
      <span aria-hidden className="h-[7px] w-[7px] shrink-0 bg-current" />
      <span className="font-mono text-micro uppercase">{children}</span>
    </span>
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
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-blue-600/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
        className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-blue-600/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
        Not sure yet? Skip this. You can add one from the row later.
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
        const live = c.connectedAccounts.filter(
          (a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date(),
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

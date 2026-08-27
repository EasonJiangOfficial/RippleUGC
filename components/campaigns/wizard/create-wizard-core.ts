/**
 * create-wizard-core — step registry, constants, and pure helpers for the
 * guided "create your own campaign" wizard (app/campaigns/new/page.tsx).
 *
 * This is the STANDARD creator campaign-creation flow (owner feature #70): the
 * old one-shot name+color modal form is replaced by a multi-screen wizard that
 * mirrors the onboarding first-campaign setup — one step per campaign facet,
 * progress rail, back/next — for creators who are NOT joining an open campaign.
 *
 * It deliberately REUSES the onboarding leaf steps (StepHashtags,
 * StepDailyLimit, StepPay, StepAccounts) and the shared WizardCampaign shape
 * from components/onboarding/wizard-core, rather than forking that critical
 * funnel. Everything here is client-safe and side-effect-free.
 */

import {
  CAMPAIGN_COLORS,
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import { formatCompactCount } from "@/lib/format-views";
import { FulfilmentValue } from "@/components/campaigns/wizard/FulfilmentChoice";
import { PARTNER_CALL_STEP_TITLE } from "@/lib/creator/partner-call";

// ─── Steps ──────────────────────────────────────────────────────────────────

export type CreateWizardStepId =
  | "fulfilment"
  | "basics"
  | "hashtags"
  | "daily-limit"
  | "pay"
  | "accounts"
  | "review";

export interface CreateWizardStepDef {
  readonly id: CreateWizardStepId;
  readonly label: string;
}

/**
 * Step order. Owner, 2026-08-14: "the first step should be choosing whether
 * it's boosted or normal" — the normal-vs-boosted choice (FulfilmentChoice)
 * now leads, ahead of create → hashtags → daily limit → pay → connect
 * accounts → review/finish. It collects the CHOICE only; the CHARGE still
 * happens at Finish (see app/campaigns/new/page.tsx's handleFinish), so an
 * abandoned wizard never gets billed for a campaign that doesn't exist.
 *
 * The 1-based index of a step here MUST match the hardcoded "Step N" kicker
 * inside each reused onboarding leaf. Those leaves are ALSO used by the
 * onboarding wizard (a different, unrelated step order), so their kicker
 * comes from an optional `stepNumber` prop the onboarding caller never
 * passes (falling back to its own onboarding-numbered default) and this
 * create/join wizard always does — see StepHashtags/StepDailyLimit/StepPay/
 * StepAccounts. Single-use leaves (StepBasics, StepReview, JoinStepBasics,
 * JoinStepConnect, JoinStepReview) just hardcode their own kicker directly.
 */
export const CREATE_WIZARD_STEPS: readonly CreateWizardStepDef[] = [
  { id: "fulfilment", label: "Normal or boosted" },
  { id: "basics", label: "Name & color" },
  { id: "hashtags", label: "Default hashtags" },
  { id: "daily-limit", label: "Daily video limit" },
  { id: "pay", label: "Pay structure" },
  { id: "accounts", label: "Connect accounts" },
  { id: "review", label: "Review & finish" },
];

export const TOTAL_CREATE_STEPS = CREATE_WIZARD_STEPS.length;

/** 1-based index of the "name & color" / campaign-creation screen. Also the
 *  ONE step the join wizard ever skips (a brand-sponsored replica's name and
 *  color are brand-owned) — see join-wizard-core.ts's isStepSkipped. */
export const BASICS_STEP = CREATE_WIZARD_STEPS.findIndex((s) => s.id === "basics") + 1;

/** 1-based index of the "connect accounts" screen (the connect step).
 *  BOOSTED swaps the leaf to StepPartnerCall but keeps this index. */
export const CONNECT_ACCOUNTS_STEP =
  CREATE_WIZARD_STEPS.findIndex((s) => s.id === "accounts") + 1;

/**
 * ⛳ THE PERSISTENCE BOUNDARY. Steps 1..this are held in the browser and write
 * NOTHING to the database; the row is POSTed once, on leaving this step for
 * the connect step. Owner, 2026-08-26: *"if a ugc deal is in the middle of
 * creation but doesnt finish it shouldnt show up it should be discarded"* — a
 * deal that is never persisted cannot be listed, counted against the plan
 * allowance, or mistaken for a finished one, and there is nothing to sweep.
 *
 * The connect step is where deferral STOPS being possible: OAuth binds an
 * account to `?campaignId=<id>` and the partner-call/boost routes are keyed by
 * campaign id, so a real row must exist by then.
 */
export const LAST_CLIENT_ONLY_STEP = CONNECT_ACCOUNTS_STEP - 1;

/** Progress-rail label for a 1-based step. Boosted create uses the partner
 *  call instead of OAuth at the accounts index. */
export function createWizardStepLabel(
  step: number,
  fulfilment?: FulfilmentValue | null,
): string {
  const def = CREATE_WIZARD_STEPS[step - 1];
  if (!def) return "";
  if (def.id === "accounts" && fulfilment === "BOOSTED") {
    return PARTNER_CALL_STEP_TITLE;
  }
  return def.label;
}

/** Clamp an arbitrary number into the valid 1-based step range. */
export function clampCreateStep(step: number): number {
  if (!Number.isFinite(step)) return 1;
  return Math.min(Math.max(Math.round(step), 1), TOTAL_CREATE_STEPS);
}

/**
 * Resolve which step a resumed draft should open on.
 *
 * THE MOBILE DRAFT LOOP: the connect step (5) is a full-page OAuth redirect on
 * mobile that lands on /campaigns/<id>?success=<platform>, NEVER back on
 * /campaigns/new — so the localStorage draft stays pinned at step 5 forever and
 * every later visit re-shows "Connect" even though the account is already
 * attached. When the draft sits at (or past) the connect step AND the campaign
 * already has a live connected account, advance to the review step so the
 * creator can finish instead of re-looping the connect screen.
 *
 * A genuinely in-progress draft — no connected account yet, or a draft still on
 * an earlier step — is preserved exactly where it was left (never skipped).
 */
export function resolveResumeStep(
  draftStep: number,
  hasConnectedAccount: boolean,
): number {
  const step = clampCreateStep(draftStep);
  if (hasConnectedAccount && step >= CONNECT_ACCOUNTS_STEP) {
    return TOTAL_CREATE_STEPS; // review & finish
  }
  return step;
}

// ─── Review-screen summaries (pure) ─────────────────────────────────────────

/** Compact view count for the review pay line (100000 → 100K). */
export function fmtViews(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
}

/** The `#word` tokens saved on the campaign (empty when none/null). */
export function summarizeHashtags(
  campaign: Pick<WizardCampaign, "defaultHashtags">,
): readonly string[] {
  return campaign.defaultHashtags?.match(/#\S+/g) ?? [];
}

/**
 * One-line pay summary for the review screen, matching the join-card phrasing
 * the rest of the app uses (CPM takes precedence over base pay; "No pay set
 * yet" when neither is configured).
 */
export function summarizePay(
  campaign: Pick<
    WizardCampaign,
    | "cpmRate"
    | "cpmViewUnit"
    | "cpmCapViews"
    | "paymentPerVideo"
    | "basePayMinViews"
  >,
): string {
  if (campaign.cpmRate != null) {
    const cap = campaign.cpmCapViews
      ? ` · cap ${fmtViews(campaign.cpmCapViews)}`
      : "";
    return `$${campaign.cpmRate} per ${fmtViews(campaign.cpmViewUnit)} views${cap}`;
  }
  if (campaign.paymentPerVideo != null) {
    const min =
      campaign.basePayMinViews > 0
        ? ` · min ${fmtViews(campaign.basePayMinViews)} views`
        : "";
    return `$${campaign.paymentPerVideo}/video${min}`;
  }
  return "No pay set yet";
}

/** Human daily-cadence label for the review screen. */
export function dailyVideosLabel(
  campaign: Pick<WizardCampaign, "dailyVideos">,
): string {
  return campaign.dailyVideos === 1
    ? "1 video / day"
    : `${campaign.dailyVideos} videos / day`;
}

// ─── Draft resume (localStorage) ────────────────────────────────────────────

/**
 * A NAMESPACED SIBLING of onboarding's storeStep/readStoredStep. It reuses the
 * exact same technique but under its OWN key so the two wizards never collide
 * in localStorage — onboarding keeps "ripple-onboarding-progress" untouched.
 * No new DB columns: a draft = the created campaign's id + the furthest step.
 */
const CREATE_DRAFT_KEY = "ripple-create-campaign-progress";

/**
 * The name & color draft (Step 2, StepBasics) — held whether or not the
 * campaign exists yet: pre-creation it's the only copy; post-creation it's a
 * safety net for a value typed but not yet Continued past (see StepDraft).
 */
export interface BasicsDraft {
  readonly name: string;
  readonly color: string;
}

/**
 * Live, NOT-YET-SAVED edits on whichever leaf step is CURRENTLY showing —
 * separate from `campaign`, which only reflects what has actually been
 * PATCHed. Owner, 2026-08-14: "if I refresh mid creating campaign it should
 * store my answers... with all the answers loaded in" — read as: a value
 * you've TYPED, not just one you've committed past, should survive a
 * refresh. Cleared on every step transition (the value is durable in
 * `campaign` by then, since Continue always saves before advancing) so it
 * can never go stale or leak onto the wrong step.
 */
export interface StepDraft {
  readonly defaultHashtags?: string;
  readonly dailyVideos?: number;
}

/**
 * Everything steps 3-5 "saved" BEFORE the campaign row exists — the exact
 * field bags the leaf steps hand to `onSave` (`{ defaultHashtags }`,
 * `{ dailyVideos }`, the pay editor's body), merged. Buffered here instead of
 * PATCHed, then sent in one create at the persistence boundary.
 */
export type PendingCampaignFields = Readonly<Record<string, unknown>>;

/** Keys POST /api/campaigns accepts (its `createSchema`). Anything else the
 *  wizard buffered needs the follow-up PATCH. */
const CREATE_BODY_KEYS: readonly string[] = [
  "name",
  "description",
  "color",
  "defaultHashtags",
];

/**
 * Split the buffered fields into the create body and the leftover config that
 * has to follow as a PATCH. Pure so the boundary is unit-testable without a
 * DOM: nothing may silently fall out of the create.
 */
export function splitCreatePayload(pending: PendingCampaignFields): {
  create: Record<string, unknown>;
  patch: Record<string, unknown>;
} {
  const create: Record<string, unknown> = {};
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(pending)) {
    // `null` is how the leaves say "cleared" — POST's schema has no nullable
    // fields, so a cleared value is simply absent from the create body.
    if (CREATE_BODY_KEYS.includes(k)) {
      if (v !== null && v !== undefined) create[k] = v;
    } else if (v !== undefined) {
      patch[k] = v;
    }
  }
  return { create, patch };
}

/**
 * The in-memory campaign the pre-creation steps render off. It has NO id — it
 * is not a row and must never be treated as one; the steps that need an id
 * (connect, partner call, review/finish) are unreachable until the real row
 * exists.
 */
export function draftWizardCampaign(
  basics: BasicsDraft,
  pending: PendingCampaignFields,
): WizardCampaign {
  const parsed = parseWizardCampaign({
    ...pending,
    id: "",
    name: basics.name,
    color: basics.color || CAMPAIGN_COLORS[0],
    brandId: null,
  });
  // `id` and `name` are strings by construction, the only two fields
  // parseWizardCampaign can reject on.
  return parsed!;
}

export interface CreateDraft {
  /** `null` for every step BEFORE the persistence boundary (fulfilment →
   *  basics → hashtags → daily limit → pay, all buffered client-side) — there
   *  is nothing to re-fetch or validate ownership of yet. */
  readonly campaignId: string | null;
  readonly step: number;
  /**
   * The Step-1 normal-vs-boosted choice, carried along so a resume (page
   * refresh, not just in-session Back/Forward) past Step 1 doesn't strand the
   * creator: Step 1 is the ONLY place the choice is made, so a resume landing
   * on, say, Review with this unset would show Finish permanently disabled
   * and no picker in sight. `undefined` (never persisted) or a malformed
   * value both mean "not chosen yet" — never assume a default.
   */
  readonly fulfilment?: FulfilmentValue;
  readonly basicsDraft?: BasicsDraft;
  readonly stepDraft?: StepDraft;
  /** Steps 3-5's answers while no row exists yet (see PendingCampaignFields).
   *  Absent once the campaign is created — the row is the source of truth. */
  readonly pending?: PendingCampaignFields;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function isFulfilmentValue(v: unknown): v is FulfilmentValue {
  return v === "NORMAL" || v === "BOOSTED";
}

/** Exported so wizard-connect-persist.ts (the join wizard's sessionStorage
 *  sibling) validates the same shapes rather than re-deriving them. */
export function readBasicsDraft(v: unknown): BasicsDraft | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { name, color } = v as Partial<BasicsDraft>;
  return typeof name === "string" && typeof color === "string" ? { name, color } : undefined;
}

export function readStepDraft(v: unknown): StepDraft | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { defaultHashtags, dailyVideos } = v as Partial<StepDraft>;
  const out: { defaultHashtags?: string; dailyVideos?: number } = {};
  if (typeof defaultHashtags === "string") out.defaultHashtags = defaultHashtags;
  if (typeof dailyVideos === "number" && Number.isFinite(dailyVideos)) {
    out.dailyVideos = dailyVideos;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A buffered field bag is trusted only as a plain object; the server's zod
 *  schemas remain the authority on every value inside it. */
export function readPendingFields(v: unknown): PendingCampaignFields | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const out = v as Record<string, unknown>;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Read the stored create-wizard draft (id + clamped step); null when absent. */
export function readCreateDraft(): CreateDraft | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(CREATE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CreateDraft>;
    if (
      (typeof parsed.campaignId !== "string" && parsed.campaignId !== null) ||
      typeof parsed.step !== "number"
    ) {
      return null;
    }
    const basicsDraft = readBasicsDraft(parsed.basicsDraft);
    const stepDraft = readStepDraft(parsed.stepDraft);
    const pending = readPendingFields(parsed.pending);
    return {
      campaignId: parsed.campaignId,
      step: clampCreateStep(parsed.step),
      ...(isFulfilmentValue(parsed.fulfilment) ? { fulfilment: parsed.fulfilment } : {}),
      ...(basicsDraft ? { basicsDraft } : {}),
      ...(stepDraft ? { stepDraft } : {}),
      ...(pending ? { pending } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Persist the furthest step reached for the draft campaign (`campaignId`
 * `null` before it exists), the Step-1 fulfilment choice once made, the
 * Step-2 name/color draft, and whatever's typed-but-unsaved on the CURRENT
 * leaf step. Every call REPLACES the whole record — callers that don't have
 * a value for `basicsDraft`/`stepDraft` at this moment (e.g. navigating away
 * from the step that owned it) correctly drop it rather than let it go stale.
 */
export function storeCreateDraft(
  campaignId: string | null,
  step: number,
  fulfilment?: FulfilmentValue | null,
  extras?: {
    basicsDraft?: BasicsDraft;
    stepDraft?: StepDraft;
    pending?: PendingCampaignFields;
  },
): void {
  if (!isBrowser()) return;
  try {
    const next: CreateDraft = {
      campaignId,
      step: clampCreateStep(step),
      ...(isFulfilmentValue(fulfilment) ? { fulfilment } : {}),
      ...(extras?.basicsDraft ? { basicsDraft: extras.basicsDraft } : {}),
      ...(extras?.stepDraft ? { stepDraft: extras.stepDraft } : {}),
      ...(extras?.pending && Object.keys(extras.pending).length > 0
        ? { pending: extras.pending }
        : {}),
    };
    window.localStorage.setItem(CREATE_DRAFT_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode) — resume silently falls back to fresh.
  }
}

/** Clear the stored draft (on finish or discard). */
export function clearCreateDraft(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(CREATE_DRAFT_KEY);
  } catch {
    // noop
  }
}

/**
 * ⛳ IS THIS BOOST REFUSAL ACTUALLY A **PENDING BOOST**, NOT A FAILURE?
 *
 * Owner 2026-08-27, on the create wizard's finish step, verbatim: *"the red
 * text shouldnt show up at all and the finish wihtout boosting shouldnt show
 * up"*, *"it should continue as boosted"*.
 *
 * `PARTNER_CALL_REQUIRED` is the ONE refusal that means "you chose correctly,
 * a human just has to do their part". The server has, by the time it says
 * this, already recorded the intent on `Campaign.boostRequestedAt`
 * (lib/plan/boosted-campaign-billing.ts), so the deal reads as Boosted
 * everywhere and a partner marking the call turns it into a real charge. There
 * is nothing for the creator to fix, so there is nothing to show them in red
 * and no "Finish without boosting" downgrade to offer.
 *
 * ⛔ EVERY OTHER REASON STILL FAILS LOUDLY. `INSUFFICIENT_CREDITS`,
 * `TRIAL_BOOST_CAP`, `PLAN_NOT_ELIGIBLE`, `CREDITS_HALTED`, `ACCOUNT_FROZEN`,
 * `ARCHIVED`, `BILLING_UNAVAILABLE`, `NOT_FOUND` and any transport error keep
 * the red {@link StepError} and the downgrade action — those DO need an action
 * from the creator, and suppressing them would hide a deal that is not boosted
 * and never will be. This predicate is deliberately an equality test on one
 * reason, not an allow-list that can quietly grow.
 */
export function isBoostPendingRefusal(body: unknown): boolean {
  return (body as { reason?: unknown })?.reason === "PARTNER_CALL_REQUIRED";
}

/**
 * Finish-time boost refusal, in words. PARTNER_CALL_REQUIRED is a 403 with a
 * `reason` field and must never render as a generic "Couldn't boost".
 *
 * Shared by the CREATE wizard and the JOIN wizard since 2026-08-26, when a
 * joined UGC Deal became boostable (owner: *"you should be able to choose
 * normal vs boosted"*). Two copies of this string would drift immediately.
 */
export function boostFailureMessage(body: unknown): string {
  const reason = (body as { reason?: unknown })?.reason;
  if (reason === "PARTNER_CALL_REQUIRED") {
    return "Book a partner call for this UGC Deal before boosting. The partner connects the accounts on that call, and marks the call once you have spoken.";
  }
  const error = (body as { error?: unknown })?.error;
  return typeof error === "string" && error.length > 0
    ? error
    : "Couldn't boost this UGC Deal.";
}

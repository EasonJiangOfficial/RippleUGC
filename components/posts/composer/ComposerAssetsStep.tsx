"use client";

/**
 * ComposerAssetsStep — the Plan path's "hand the editor your material" screen.
 *
 * ═══ ⚠️ WHAT "AUTO-EDITING" MEANS HERE. READ THIS FIRST. ═══════════════════
 * Owner, 2026-08-08, verbatim: *"yes material is exclusive to auto edit input,
 * auto editing is human editing im not sure why youre confused, thats what the
 * feature is called, the creator is not editing, but the editor is doing it for
 * them"*.
 *
 * So the toggle on this screen means **"have an editor edit this for me"**. It
 * is "auto" from the CREATOR'S side — they do not have to edit; a human does it
 * for them. It is NOT a machine. `lib/editor/auto-edit.ts` uses the same word
 * for an OPTIONAL AUTOMATED PRE-PASS that has no engine anywhere in this
 * repository; that concept and this one share the `EditRequest.autoEdit`
 * column, and untangling the name is a follow-up lane (a migration plus every
 * reader). The COPY on this screen is the owner's language, not the column's.
 *
 * ═══ ⚠️ THE ORDER AND THE DEPENDENCY WERE INVERTED ON 2026-08-08 ═══════════
 * Owner, verbatim: *"on the planning flow in the editor material part there
 * should be a toggle for auto editing on then it allows importing material
 * which is required, for autoediting material is required not optional, if the
 * toggle is off then dont allow user to upload material"*.
 *
 * THIS FILE PREVIOUSLY ARGUED THE EXACT OPPOSITE, and that argument is recorded
 * here rather than silently deleted, because it was coherent and it lost on
 * product grounds, not on logic:
 *
 *   > "Shown only once there is something to auto-edit. With an empty tray it
 *   > is a control with no subject."
 *
 * That reasoning made the toggle a MODIFIER of an upload that had already
 * happened, so material was optional and editing was optional. The owner's
 * model is the reverse: material EXISTS ONLY TO BE EDITED. Uploading footage
 * that nobody will cut is not a feature — it is a file the creator paid storage
 * for and nobody ever opens. So:
 *
 *   TOGGLE FIRST → material second.  ON ⇒ material REQUIRED.  OFF ⇒ NO UPLOAD.
 *
 * ⚠️ AND ITS CONSEQUENCE, STATED PLAINLY SO NOBODY REDISCOVERS IT AS A BUG:
 * with the toggle OFF this step can no longer produce ANY editor request from
 * the Plan flow. The old "off + material = your editor cuts it by hand" path is
 * GONE, deliberately — under the owner's definition that path was the SAME
 * product as the toggle being on, described in the opposite words.
 *
 * ═══ THE UPLOADER IS DISABLED, NEVER HIDDEN ════════════════════════════════
 * A control that vanishes teaches nobody anything; a disabled control with a
 * reason teaches the rule in one read. That is the same standard this file has
 * always applied to the toggle's own off-state copy, and it now applies to the
 * uploader too.
 *
 * ═══ PRESENTATIONAL. EVERY FETCH IS THE PARENT'S. ══════════════════════════
 * Transport lives in the caller, pixels live here, and every input arrives as a
 * prop. The planner row slideout (components/editing/PostEditRequestPanel.tsx)
 * MOUNTS THIS VERY COMPONENT for its own uploader — owner, 2026-08-08:
 * "editing shouldnt be it's own page. this should be built into the plan post
 * flow and also the auto poster slideout when I click on a row." One uploader,
 * two homes. That is what lets the states that matter — ineligible plan, short
 * on credits, no reference video, a refused upload, the toggle off — be
 * rendered and asserted without a session, a database, or S3.
 *
 * ⚠️ THE TWO HOMES DIFFER IN ONE THING ONLY: the toggle's INITIAL value. The
 * composer starts it OFF (the creator WALKS onto this step; nothing they did
 * asked for an editor). The slideout starts it ON, because the creator got here
 * by pressing a button that says "Send this to an editor" — the opt-in already
 * happened. Both are the parent's state, not this component's.
 *
 * ═══ THE ELIGIBILITY COPY IS DERIVED, NOT DUPLICATED ═══════════════════════
 * `evaluateEditRequestReadiness` (lib/editor/ingredients.ts) is THE predicate —
 * the same function `POST /api/editing/requests` runs server-side. It is called
 * here rather than re-expressed, because the failure mode of two
 * implementations is silent: the repo already shipped one (a lesson "Finish"
 * button whose UI predicate omitted attachments, so the button always 404'd),
 * and that defect is the reason that module is Prisma-free and importable from
 * both sides. An uploader we enable is an upload the server will accept.
 *
 * ⚠️ `assetsStepRefusal` DELIBERATELY EVALUATES THE PREDICATE WITH THE PAIRING
 * SWITCHED OFF (`autoEdit: false, assetCount: 0`). It answers "can this screen
 * take a file at all?", NOT "can this request be sent?". Feeding the real
 * toggle into it would deadlock the screen: "you have not attached material"
 * would render as a refusal, and a refusal disables the uploader, so the one
 * action that clears the blocker becomes unreachable. The pairing is surfaced
 * BELOW instead, next to the control that resolves it.
 *
 * ═══ THE DELIVERY PROMISE IS DERIVED FROM THE TIMER THAT ENFORCES IT ═══════
 * Owner, 2026-08-08: *"also mention that the editor will get the video to you
 * within 24 hours after an editor has taken your job request"*. The sentence
 * comes from `lib/editor/windows.ts`, which reads the real
 * `EDIT_REQUEST_DELIVERY_WINDOW_MS`. ⚠️ THAT CONSTANT IS 72 HOURS, NOT 24 —
 * see that module for the discrepancy. Copy that promised 24h while the sweep
 * refunds at 72h would be a promise the product does not keep.
 *
 * ═══ NO SECOND UPLOAD PATH ═════════════════════════════════════════════════
 * The presign → PUT → server-minted-key handshake is `onUpload`'s job and it is
 * the SAME `POST /api/editing/requests/upload-url` the /editing board used. This
 * component never names a storage key, never sees a URL, and never learns what
 * bucket anything is in.
 */

import { useRef } from "react";
import { OUTPUT_COUNT_WARNING } from "@/lib/editor/output-count-warning";
import { Coins, Film, Image as ImageIcon, Lock, Music, Scissors, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/SelectField";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { planRefusalAction } from "@/lib/plan/refusal-action";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  MAX_INGREDIENTS_PER_REQUEST,
  MONTHLY_EDITING_PAUSED_MESSAGE,
  evaluateEditRequestReadiness,
  formatBytes,
  type EditRequestBlocker,
  type IngredientKind,
} from "@/lib/editor/ingredients";
// PURE (zero imports) — safe in a client bundle, and the same constant the
// server's cap is enforced with, so the copy can never claim a different number
// from the one that actually blocks.
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";
import {
  EDITOR_CLAIM_WINDOW_NOTE,
  EDITOR_DELIVERY_PROMISE,
} from "@/lib/editor/windows";
import type {
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

const KIND_ICON: Record<IngredientKind, typeof ImageIcon> = {
  IMAGE: ImageIcon,
  VIDEO: Film,
  AUDIO: Music,
};

const KIND_LABEL: Record<IngredientKind, string> = {
  IMAGE: "Image",
  VIDEO: "Clip",
  AUDIO: "Sound",
};

/**
 * Longest brief we accept. Mirrors `notes: z.string().max(5000)` in
 * `app/api/editing/requests/route.ts` — the server is the authority, this is
 * the half that stops a creator writing 6,000 characters and losing them to a
 * 400. Stated as a constant so the two cannot drift by a hand edit.
 */
export const MAX_EDITOR_NOTES_LENGTH = 5000;

export interface ComposerAssetsStepProps {
  /** `null` while the gate is still loading. */
  readonly gate: EditRequestGateDto | null;
  /** Did the creator pick a reference on the previous step? */
  readonly hasReferenceVideo: boolean;
  readonly assets: ReadonlyArray<StagedIngredient>;
  /** "Have an editor edit this for me" — owned by the parent. */
  readonly autoEdit: boolean;
  readonly videoCount?: number;
  readonly onVideoCountChange?: (count: number) => void;
  /** The creator's directions for the editor. Optional even when the toggle is on. */
  readonly notes: string;
  readonly uploading: boolean;
  readonly error: string | null;
  readonly onPickFiles: (files: FileList) => void;
  readonly onRemove: (storagePath: string) => void;
  readonly onToggleAutoEdit: (next: boolean) => void;
  readonly onNotesChange: (next: string) => void;
  /**
   * ⛳ THE WAY OUT OF THE CREDIT WALL. Rendered ONLY on the
   * `MONTHLY_EDIT_LIMIT` refusal, and only when supplied.
   *
   * ═══ WHY IT IS OPTIONAL, AND WHY THE ROW SLIDEOUT DOES NOT PASS IT ════════
   * This component has two homes. In the guided composer it is the ONLY thing
   * on screen when a creator hits the wall — the sidebar's credit block is the
   * only other route to /credits anywhere in the flow, and a refusal that names
   * a shortfall while offering no way to clear it is a dead end. In the planner
   * row slideout, `PostEditRequestPanel` ALREADY renders its own
   * "Buy top-up credits" button directly beneath this step (keyed on the same
   * predicate). Passing a handler there would render the same action twice, one
   * above the other. So the affordance is the CALLER'S to supply, and the
   * absence in the slideout is a decision rather than an omission.
   *
   * The handler belongs to `components/credits/start-topup.ts` and must not be
   * hand-rolled: it PREFLIGHTS `GET /api/credits/packs` and refuses to navigate
   * when nothing is sellable, so a creator is never walked to a page that can
   * only say no.
   */
  readonly onBuyCredits?: () => void;
  /**
   * Override for the `NO_REFERENCE_VIDEO` refusal's detail line.
   *
   * The default ("Go back one step and choose a reference video, then come
   * back here") is written for THIS component's original home, the
   * composer's multi-step wizard, where that is literally true. It stopped
   * being true the moment a second caller mounted this step next to its OWN
   * reference-video field instead of a previous wizard step (the `/auto-edit`
   * send form) — "go back a step" describes a screen that does not exist
   * there. `assetsStepRefusal`'s RETURNED reason/title are unchanged (a
   * second caller, `NewVideoComposer.tsx`, reads them for its own
   * `canAdvance` check); only this one rendered sentence is overridable.
   */
  readonly noReferenceDetail?: string;
}

/**
 * Why this screen cannot accept files yet, in the creator's words — or `null`
 * when it can.
 *
 * ORDER MATCHES THE SERVER'S. `evaluateEditRequestReadiness` reports the plan
 * before credits and credits before assembly, so a LITE creator is told about
 * their plan and never shown a credit upsell for a product they are not metered
 * on (Q8). Reusing that ordering rather than re-deciding it here is the point.
 *
 * ⚠️ IT DOES NOT CONSIDER THE TOGGLE. See the deadlock note in the module
 * docblock: the material/editor pairing is a thing the creator RESOLVES on this
 * screen, not a reason the screen is closed.
 */
export function assetsStepRefusal(input: {
  gate: EditRequestGateDto | null;
  hasReferenceVideo: boolean;
  assetCount: number;
  videoCount?: number;
}): { reason: EditRequestBlocker | "OTHER"; title: string; detail: string } | null {
  if (!input.gate) return null;

  const readiness = evaluateEditRequestReadiness({
    planEligible: input.gate.planEligible,
    creditMetered: input.gate.creditMetered,
    balanceCredits: input.gate.balanceCredits,
    // ONLY THE PAID UNITS ARE PRICED (2026-10-23): editing is included in Pro
    // and Max, so inside the month's allowance the cost is 0 and this step can
    // never refuse for credits. Per-video price + count + allowance: the
    // predicate derives the paid units, exactly as the server does.
    requiredCredits: input.gate.requiredCredits,
    videoCount: input.videoCount ?? 1,
    monthlyEditsRemaining: input.gate.monthlyEditsRemaining,
    editingPaused: input.gate.editingPaused,
    // The free trial's subsidised-edit budget. `?? null` because an older
    // bundle can outlive a deploy and parse a gate without the field; null
    // means "do not block", so the refusal below can never be shown to a
    // creator the server would have let through.
    trialEditsRemaining: input.gate.trialEditsRemaining == null ? null : input.gate.trialEditsRemaining - (input.videoCount ?? 1) + 1,
    hasReferenceVideo: input.hasReferenceVideo,
    ingredientCount: input.assetCount,
    ingredientBytes: 0,
    // ⚠️ NOT THE REAL TOGGLE — DERIVED SO THE PAIRING CAN NEVER FIRE HERE.
    // Both halves of it would be wrong in this position:
    //   `true`  → an empty tray becomes a refusal, a refusal disables the
    //             uploader, and the only action that clears it is unreachable.
    //   `false` → staged material becomes a refusal, which disables the
    //             uploader the creator just used and hides the toggle that
    //             would resolve it.
    // Agreeing with the tray makes this predicate answer the only question this
    // helper asks: "can this screen take a file at all?" The pairing is
    // surfaced below, next to the controls that resolve it.
    autoEdit: input.assetCount > 0,
  });
  if (readiness.canSubmit) return null;

  // ⚠️ THE `reason` IS RETURNED ALONGSIDE THE PROSE, NOT DERIVED FROM IT.
  // The refusal panel now carries an ACTION on one branch (the credit wall's
  // "Buy top-up credits"), and the only honest way to decide which branch is
  // showing is the blocker token. Matching on the title string would be a
  // second, silent copy of this switch that a copy edit could break.
  switch (readiness.blockers[0]) {
    case "PLAN_NOT_ELIGIBLE":
      // ⚠️ THE DETAIL NAMES THE REAL REASON — CREDITS — AND THE NUMBER IS READ
      // FROM THE GATE, never typed in. `EDIT` is 4 credits today
      // (lib/credits/rates.ts) and a hardcoded "4" here would go stale silently
      // the first time that table moves. The "you can still plan this post"
      // half is the SKIP reassurance and must survive any copy edit: the
      // 2026-08-15 ruling is that this flow stays finishable without editing.
      return {
        reason: "PLAN_NOT_ELIGIBLE",
        title: "Editing comes with Pro and Max.",
        detail: "You can still plan this post — leave editing off and carry on.",
      };
    case "EDITING_PAUSED":
      // An admin paused editing. No plan change or pack fixes it, so no action.
      return { reason: "EDITING_PAUSED", title: MONTHLY_EDITING_PAUSED_MESSAGE, detail: "" };
    case "TRIAL_EDIT_LIMIT":
      if ((input.gate.trialEditsRemaining ?? 0) > 0 && (input.videoCount ?? 1) > input.gate.trialEditsRemaining!) {
        return {
          reason: "TRIAL_EDIT_LIMIT",
          title: "This request exceeds your trial's remaining edited videos",
          detail: `You selected ${input.videoCount ?? 1} finished videos, with ${input.gate.trialEditsRemaining} remaining in your trial. Reduce the count to continue, or choose a plan for more edits.`,
        };
      }
      // ⚠️ NOT A CREDIT SENTENCE. The thing that unblocks a trialing creator
      // who has used their subsidised edits is choosing a plan, and the panel
      // now RENDERS that as a button (see the refusal block below) instead of
      // writing the words "Choose a plan" with nothing to press.
      //
      // The justification this comment used to carry — "a trialing creator
      // usually still holds credits, so selling more would not unblock them" —
      // was DELETED rather than reworded because it has been false since trials
      // stopped holding credits at all. The conclusion it argued for is still
      // right, for the reason above; the premise was stale and would have
      // survived as a fact nobody re-checked.
      return {
        reason: "TRIAL_EDIT_LIMIT",
        title: `Your trial's ${TRIAL_FREE_EDITS} edited videos are used up`,
        detail:
          "You can still plan and post this video. Choose a plan to keep sending material to the editors.",
      };
    case "MONTHLY_EDIT_LIMIT":
      return {
        // ⛳ THE ONLY BRANCH WITH A WAY OUT — the panel renders "Buy top-up
        // credits" on this token and on no other. Q8 is STRUCTURAL here rather
        // than a condition anyone has to remember: `evaluateEditRequestReadiness`
        // computes a shortfall of 0 for a plan that is not credit-metered
        // (lib/editor/ingredients.ts), so this blocker cannot be raised for a
        // creator outside the credit system and the credit-worded panel cannot
        // be rendered to them.
        reason: "MONTHLY_EDIT_LIMIT",
        // The MONTHLY_EDIT_LIMIT wall, in the server's own sentence. Reached
        // only when this send goes past the included edits AND the balance
        // cannot cover the overflow.
        title: "This month's edits are used. Buy a credit pack for more.",
        // 2026-10-23 ruling (minimal UI, no helper sentences): the refusal
        // message and the buy action, nothing else.
        detail: "",
      };
    case "NO_REFERENCE_VIDEO":
      // Q12.3, and it is NOT NULL in the database — a request without one
      // cannot be persisted at all. So the honest thing is to say so here
      // rather than accept uploads that can never be sent.
      return {
        reason: "NO_REFERENCE_VIDEO",
        title: "Pick a reference first",
        detail:
          "An editor needs something to aim at. Go back one step and choose a reference video, then come back here.",
      };
    default:
      return {
        reason: "OTHER",
        title: "This can't be sent to an editor yet",
        detail: `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} files.`,
      };
  }
}

export function ComposerAssetsStep({
  gate,
  hasReferenceVideo,
  assets,
  autoEdit,
  videoCount = 1,
  onVideoCountChange,
  notes,
  uploading,
  error,
  onPickFiles,
  onRemove,
  onToggleAutoEdit,
  onNotesChange,
  onBuyCredits,
  noReferenceDetail,
}: ComposerAssetsStepProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const refusal = assetsStepRefusal({
    gate,
    hasReferenceVideo,
    assetCount: assets.length,
    videoCount,
  });
  const trialCountTooHigh = refusal?.reason === "TRIAL_EDIT_LIMIT" &&
    gate?.trialEditsRemaining != null && gate.trialEditsRemaining > 0 && videoCount > gate.trialEditsRemaining;
  const full = assets.length >= MAX_INGREDIENTS_PER_REQUEST;
  /**
   * ⚠️ `autoEdit &&` IS THE INVERSION. Upload used to be unconditional and the
   * toggle used to depend on it; the dependency now runs the other way.
   */
  const canUpload =
    gate !== null && refusal === null && autoEdit && !full && !uploading;
  /** ON with an empty tray — the request cannot be sent, and the server agrees. */
  const needsMaterial = autoEdit && assets.length === 0 && refusal === null;
  /**
   * OFF with material already staged. Only reachable by staging files and THEN
   * turning the toggle back off — including for a creator who was mid-flow when
   * this shipped. It is a resolvable state with two one-click exits (turn it
   * back on, or drop the files), never a trap.
   */
  const strandedMaterial = !autoEdit && assets.length > 0;

  return (
    <div className="space-y-4">
      {/* ⛳ EVERY BRANCH OF THIS PANEL NOW HAS A WAY OUT.
          It used to have exactly one: `INSUFFICIENT_CREDITS` got "Buy top-up
          credits" and the two ENTITLEMENT branches — `PLAN_NOT_ELIGIBLE` and
          `TRIAL_EDIT_LIMIT` — printed the words "Upgrade" / "Choose a plan"
          with no control anywhere on the screen. The panel REPLACES the whole
          step (the toggle and the uploader are gone while it renders), so
          those two were literal dead ends.

          The upgrade route is not decided here: `planRefusalAction` maps the
          blocker's code the same way it maps a 403 body from any refusal route,
          which is what stops this surface from disagreeing with the composer,
          the planner or the auto-edit form about where "upgrade" goes.

          The credit top-up stays a CHILD action rather than becoming the
          `action`, because it is not a route — it opens the buy sheet in place.
          Q8 still needs no guard: `MONTHLY_EDIT_LIMIT` is unreachable for a
          plan outside the credit system (see `assetsStepRefusal`). */}
      {refusal && (
        <PlanRefusalNotice
          testId="composer-assets-refusal"
          label={
            refusal.reason === "NO_REFERENCE_VIDEO"
              ? "One step back"
              : trialCountTooHigh
                ? "Adjust video count"
                : refusal.reason === "MONTHLY_EDIT_LIMIT"
                  ? "Monthly edits used"
                  : refusal.reason === "EDITING_PAUSED"
                    ? "Editing paused"
                    : "Plan required"
          }
          title={refusal.title}
          detail={
            refusal.reason === "NO_REFERENCE_VIDEO" && noReferenceDetail
              ? noReferenceDetail
              : refusal.detail
          }
          action={planRefusalAction(
            refusal.reason === "PLAN_NOT_ELIGIBLE" ||
              (refusal.reason === "TRIAL_EDIT_LIMIT" && !trialCountTooHigh)
              ? { code: refusal.reason, upgradeRequired: true }
              : null,
          )}
        >
          {refusal.reason === "MONTHLY_EDIT_LIMIT" && onBuyCredits && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onBuyCredits}
              data-testid="composer-assets-buy-credits"
            >
              <Coins className="mr-1.5 h-4 w-4" />
              Buy top-up credits
            </Button>
          )}
        </PlanRefusalNotice>
      )}

      {/* ── ① THE EDITOR TOGGLE — FIRST, AND UNCONDITIONAL ────────────────
          It is the decision this screen exists to take, and everything below
          depends on it, so it cannot be gated on the thing that depends on it.
          It is NOT gated on `assets.length` (the 2026-08-08 inversion) and it
          is NOT gated on the toggle's own value.

          ⚠️ IT USED TO BE HIDDEN WHILE THE STEP WAS REFUSING. OVERRIDDEN BY THE
          OWNER, 2026-08-15: *"make sure lite auto-editing in any of the flows is
          greyed out and shows that they need to upgrade and allows them to skip
          it"*. The superseded argument is kept because it was not silly:

            > "opting into a paid editor job on a request that can never be sent
            > (wrong plan, no credits, no reference video) is consent collected
            > for nothing."

          True, and the disabled control collects no consent either — it cannot
          be ticked. What hiding it also did was delete the only place a LITE
          creator would ever learn the feature exists and how to get it. So:
          RENDERED ALWAYS; DISABLED and UNCHECKED while refusing, with the
          refusal panel above carrying the reason and the upgrade action, and a
          one-line "you can still finish without it" under the control itself.

          `canUpload` still requires `refusal === null`: the UPLOADER stays
          locked. Only the toggle became visible-but-disabled.

          THE PRICE AND THE PROMISE ARE ON THE CONTROL ITSELF, because this is
          the moment the creator decides whether credits are spent at all — and
          a cost disclosed after the decision is not a disclosure. */}
      {/* ⛳ LOCKED IS A LOOK, NOT ONLY A SENTENCE. Owner, 2026-08-27: *"have
          an eidtor do this for me is unable to be checked on for some
          reason"*. The precondition was already CORRECT and stays
          (`EditRequest.referenceVideoId` is NOT NULL — a request without a
          reference cannot be persisted, so a tickable box here would collect
          consent for a job the database refuses). What was wrong is that the
          refusal was legible only to somebody who read four lines of muted
          body copy: a faintly greyed checkbox reads as a broken control long
          before it reads as a locked one.

          So the whole block now carries the warning tone while it is locked,
          the reason sits IMMEDIATELY under the title instead of below the
          price, and the control announces it (`aria-describedby`). Nothing
          about WHEN the box may be ticked changed. */}
      <div
        data-testid="composer-auto-edit-block"
        className={`rounded-xl border px-4 py-3 ${
          refusal === null
            ? "border-themed"
            : "border-[color-mix(in_srgb,var(--color-warning)_45%,transparent)]"
        }`}
        style={
          refusal === null
            ? undefined
            : {
                backgroundColor:
                  "color-mix(in srgb, var(--color-warning) 8%, transparent)",
              }
        }
      >
        <label
          className={`flex items-start gap-3 ${
            refusal === null ? "cursor-pointer" : "cursor-not-allowed"
          }`}
        >
          <input
            type="checkbox"
            data-testid="composer-auto-edit-toggle"
            disabled={refusal !== null}
            // A disabled input is still reachable by a screen reader's browse
            // mode, so the reason must be ON it — not only next to it.
            aria-describedby={
              refusal === null ? undefined : "composer-auto-edit-locked-reason"
            }
            // Unchecked whenever it is refusing: a ticked-but-dead box reads
            // as "this is on" for a job that can never be sent.
            checked={refusal === null && autoEdit}
            onChange={(e) => onToggleAutoEdit(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5 text-body-sm font-medium text-themed">
              <Scissors className="h-3.5 w-3.5" aria-hidden />
              Have an editor edit this for me
              {refusal !== null && (
                <span
                  data-testid="assets-auto-edit-lock-badge"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-warning)]"
                  style={{
                    backgroundColor:
                      "color-mix(in srgb, var(--color-warning) 16%, transparent)",
                  }}
                >
                  <Lock className="h-3 w-3" aria-hidden />
                  Locked
                </span>
              )}
            </span>
            {/* ⛳ THE REASON, FIRST — not fourth. It used to render below the
                description, the delivery promise AND the price, which is
                where the owner stopped reading. */}
            {refusal !== null && (
              <span
                id="composer-auto-edit-locked-reason"
                data-testid="assets-auto-edit-locked"
                // MONTHLY_EDIT_LIMIT: the refusal notice above already says it
                // with the buy action, so the reason stays on the control for a
                // screen reader only (2026-10-23 ruling: no helper sentences).
                className={
                  refusal.reason === "MONTHLY_EDIT_LIMIT" || refusal.reason === "EDITING_PAUSED"
                    ? "sr-only"
                    : "mt-1.5 block text-control font-medium text-themed"
                }
              >
                {refusal.reason === "NO_REFERENCE_VIDEO"
                  ? "Pick a reference video first, then you can turn this on. You can also carry on without an editor."
                  : refusal.reason === "MONTHLY_EDIT_LIMIT"
                    ? "Editing is locked until you buy a credit pack."
                  : refusal.reason === "EDITING_PAUSED"
                    ? MONTHLY_EDITING_PAUSED_MESSAGE
                  : trialCountTooHigh
                    ? `Reduce the count to ${gate?.trialEditsRemaining} finished video${gate?.trialEditsRemaining === 1 ? "" : "s"} or fewer to use your remaining trial allowance.`
                    : "Not included in your plan yet, so this stays off. You can still finish this post without an editor — just press Continue."}
              </span>
            )}
            <span className="mt-1 block text-control text-themed-muted">
              Turn this on to hand your raw clips, photos and sound to
              Ripple&apos;s editors. They return the number of finished videos
              you request below.
            </span>
            {/* A span, not a <label>: it sits inside the auto-edit toggle's <label>,
                and a label forwards a click on its text to a labelable child, here
                the dropdown's trigger button (it opened the menu from the caption).
                preventDefault also stops the outer label toggling auto-edit. */}
            {onVideoCountChange && autoEdit && gate?.planEligible && <span className="mt-3 block text-control text-themed" onClick={(e) => e.preventDefault()}>
              Finished videos requested
              <SelectField
                aria-label="Finished videos requested"
                value={String(videoCount)}
                onValueChange={(v) => onVideoCountChange(Number(v))}
                className="ms-2 inline-flex h-8 w-auto px-2 py-1 align-middle"
                options={Array.from({ length: 20 }, (_, index) => ({
                  value: String(index + 1),
                  label: String(index + 1),
                }))}
              />
              <span className="mt-1 block text-caption text-themed-muted">{OUTPUT_COUNT_WARNING}</span>
            </span>}
            {/* Owner: "mention that the editor will get the video to you
                  within 24 hours after an editor has taken your job request".
                  DERIVED from the delivery window that is actually enforced —
                  see lib/editor/windows.ts. */}
            <span className="mt-1 block text-control text-themed-dim">
              {videoCount > 1
                ? "Once an editor takes your job, your finished videos come back within 24 hours."
                : EDITOR_DELIVERY_PROMISE}
            </span>
            {/* NO PRICE LINE (2026-10-23). Editing is included in Pro and Max, so a
                standing "costs N credits" sentence is false for most sends. The
                figure appears only on the send button, past the included edits.
                What is left is the claim-window fact, which is true for all. */}
            <span className="mt-1 block text-control text-themed-dim">
              {EDITOR_CLAIM_WINDOW_NOTE}
            </span>
            {/* A toggle whose OFF state is unexplained reads as broken. The
                LOCKED explanation moved up to sit under the title — see the
                block header. Never a tooltip: a hover-only explanation does
                not exist on a phone. */}
            {refusal === null && !autoEdit && (
              <span className="mt-1 block text-control text-themed-dim">
                Leave it off and no editor is involved: you post the video
                yourself, and there is nothing to upload here.
              </span>
            )}
          </span>
        </label>
      </div>

      {/* ── ② THE BRIEF (owner, 2026-08-08: "allow a place for notes/directions
          along with material upload") ──────────────────────────────────────
          Only with the toggle on: with it off there is no request, so there is
          nowhere for the words to go. OPTIONAL even then — the owner made
          MATERIAL required, not prose, and an editor with clips and no note can
          still work from the reference video. It is stored on
          `EditRequest.notes`, which already existed and already reaches the
          editor's board. */}
      {autoEdit && refusal === null && (
        <div className="space-y-1.5">
          <label
            htmlFor="composer-editor-notes"
            className="block text-control font-medium text-themed-muted"
          >
            Notes for the editor
          </label>
          <textarea
            id="composer-editor-notes"
            value={notes}
            onChange={(e) => onNotesChange(e.target.value)}
            rows={3}
            maxLength={MAX_EDITOR_NOTES_LENGTH}
            placeholder="What are you going for? The hook, the pacing, clips to skip…"
            aria-label="Notes for the editor"
            className="glass-input w-full resize-y px-4 py-3 text-body-sm focus:outline-none"
          />
          <p className="text-control text-themed-dim">
            Optional. The editor sees this with your files when they take the job.
          </p>
        </div>
      )}

      {assets.length > 0 && (
        <ul className="space-y-2">
          {assets.map((a) => {
            const Icon = KIND_ICON[a.kind] ?? Film;
            return (
              <li
                key={a.storagePath}
                className="flex items-center gap-3 rounded-xl border border-themed px-4 py-2.5"
              >
                <Icon
                  className="h-4 w-4 shrink-0 text-[var(--color-primary)]"
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-themed">
                  {a.filename}
                </span>
                <span className="shrink-0 text-caption tabular-nums text-themed-dim">
                  {KIND_LABEL[a.kind] ?? "File"} · {formatBytes(a.sizeBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(a.storagePath)}
                  aria-label={`Remove ${a.filename}`}
                  className="rounded-md p-1 text-themed-dim transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/10"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* ── THE IN-FLIGHT DRAFT CASE, NAMED ───────────────────────────────
          Someone who staged files and then turned the toggle off — including
          anyone mid-composer when this change shipped — is told exactly what
          will happen and given both ways out. Their files are NEVER discarded
          for them: deleting a creator's uploads to resolve our own rule change
          would be the worse failure. */}
      {strandedMaterial && (
        <div
          data-testid="assets-stranded-material"
          className="rounded-xl border border-themed px-4 py-3"
        >
          <p className="text-control text-themed">
            {assets.length} file{assets.length === 1 ? "" : "s"} won&apos;t be
            sent while editing is off.
          </p>
          <p className="mt-1 text-control text-themed-muted">
            Turn editing back on to send them, or remove them to carry on
            without an editor.
          </p>
          <button
            type="button"
            onClick={() => {
              for (const a of assets) onRemove(a.storagePath);
            }}
            className="mt-2 text-control font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            Remove all files
          </button>
        </div>
      )}

      {uploading && (
        <div className="flex items-center gap-2 rounded-xl border border-themed px-4 py-3 text-body-sm text-themed">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Uploading"
            size={14}
          />
          Uploading…
        </div>
      )}

      {/* ── ③ THE UPLOADER — DISABLED WHEN THE TOGGLE IS OFF, NEVER HIDDEN ─ */}
      {!full && (
        <>
          <button
            type="button"
            disabled={!canUpload}
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_4%,transparent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-themed disabled:hover:bg-transparent"
          >
            <UploadCloud className="h-7 w-7 text-themed-dim" aria-hidden />
            <span className="text-body-sm font-medium text-themed">
              {assets.length > 0 ? "Add more material" : "Add images, clips or sound"}
            </span>
            {/* Sound effects are named explicitly. They are the one ingredient
                type nothing in this app accepted before the marketplace, so a
                creator has no reason to assume they are allowed. */}
            <span className="text-caption text-themed-dim">
              Photos, video clips and sound effects, up to{" "}
              {MAX_INGREDIENTS_PER_REQUEST} files
            </span>
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={INGREDIENT_ACCEPT_ATTRIBUTE}
            aria-label="Add images, clips or sound effects"
            className="hidden"
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) onPickFiles(files);
              e.target.value = "";
            }}
          />
          {/* WHY it is disabled, at the control that is disabled. An
              unexplained dead dropzone reads as a broken product. */}
          {!autoEdit && refusal === null && (
            <p
              data-testid="assets-upload-locked"
              className="text-control text-themed-muted"
            >
              Turn on &ldquo;Have an editor edit this for me&rdquo; to add
              material. Material only exists to be edited, so with editing off
              there is nowhere for it to go.
            </p>
          )}
          {/* ON with nothing attached: the step is INCOMPLETE, and saying so
              here is what stops the Continue button reading as broken. The same
              rule is enforced by `canAdvance` and, independently, by the
              server (`AUTO_EDIT_WITHOUT_MATERIAL`). */}
          {needsMaterial && (
            <p
              data-testid="assets-material-required"
              className="text-control text-themed-muted"
            >
              Add at least one file: an editor needs material to cut from.
            </p>
          )}
        </>
      )}

      {full && (
        <p className="text-caption text-themed-dim">
          That&apos;s the maximum of {MAX_INGREDIENTS_PER_REQUEST} files. Remove
          one to swap it out.
        </p>
      )}

      {error && (
        <p role="alert" className="text-caption text-[var(--color-danger)]">
          {error}
        </p>
      )}
    </div>
  );
}

"use client";

/**
 * ComposerAssetsStep — the Plan path's "hand the editor your material" screen.
 *
 * Owner, 2026-08-03: *"if someone clicks the plan mode they should be able to
 * upload assets, images, videos, sound effects, etc, and that should be sent to
 * the editor for an optional auto editing stage, have a toggle for people to
 * enable it."*
 *
 * ═══ PRESENTATIONAL. EVERY FETCH IS THE PARENT'S. ══════════════════════════
 * Transport lives in the caller, pixels live here, and every input arrives as a
 * prop. The retired /editing board used the same split, and the planner row
 * slideout (components/editing/PostEditRequestPanel.tsx) now MOUNTS THIS VERY
 * COMPONENT for its own uploader — owner, 2026-08-08: "editing shouldnt be it's
 * own page. this should be built into the plan post flow and also the auto
 * poster slideout when I click on a row." One uploader, two homes. That is what lets the states that matter — ineligible plan,
 * short on credits, no reference video, a refused upload — be rendered and
 * asserted without a session, a database, or S3.
 *
 * ═══ WHY IT IS ITS OWN STEP, AND WHY THE TOGGLE IS NOT ═════════════════════
 * Argued in full in `lib/planner/composer-steps.ts`' docblock, which owns the
 * flow's shape. In short: the reference picker and a multi-file tray are two
 * different decisions, so they get two screens; the auto-edit toggle is a
 * MODIFIER of the decision this screen already owns, so it gets none of its own.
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
 * ═══ NO SECOND UPLOAD PATH ═════════════════════════════════════════════════
 * The presign → PUT → server-minted-key handshake is `onUpload`'s job and it is
 * the SAME `POST /api/editing/requests/upload-url` the /editing board uses. This
 * component never names a storage key, never sees a URL, and never learns what
 * bucket anything is in.
 */

import { useRef } from "react";
import { Film, Image as ImageIcon, Music, Sparkles, UploadCloud, X } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  MAX_INGREDIENTS_PER_REQUEST,
  evaluateEditRequestReadiness,
  formatBytes,
  type IngredientKind,
} from "@/lib/editor/ingredients";
// PURE (zero imports) — safe in a client bundle, and the same constant the
// server's cap is enforced with, so the copy can never claim a different number
// from the one that actually blocks.
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";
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

export interface ComposerAssetsStepProps {
  /** `null` while the gate is still loading. */
  readonly gate: EditRequestGateDto | null;
  /** Did the creator pick a reference on the previous step? */
  readonly hasReferenceVideo: boolean;
  readonly assets: ReadonlyArray<StagedIngredient>;
  readonly autoEdit: boolean;
  readonly uploading: boolean;
  readonly error: string | null;
  readonly onPickFiles: (files: FileList) => void;
  readonly onRemove: (storagePath: string) => void;
  readonly onToggleAutoEdit: (next: boolean) => void;
}

/**
 * Why this screen cannot accept files yet, in the creator's words — or `null`
 * when it can.
 *
 * ORDER MATCHES THE SERVER'S. `evaluateEditRequestReadiness` reports the plan
 * before credits and credits before assembly, so a LITE creator is told about
 * their plan and never shown a credit upsell for a product they are not metered
 * on (Q8). Reusing that ordering rather than re-deciding it here is the point.
 */
export function assetsStepRefusal(input: {
  gate: EditRequestGateDto | null;
  hasReferenceVideo: boolean;
  assetCount: number;
}): { title: string; detail: string } | null {
  if (!input.gate) return null;

  const readiness = evaluateEditRequestReadiness({
    planEligible: input.gate.planEligible,
    creditMetered: input.gate.creditMetered,
    balanceCredits: input.gate.balanceCredits,
    requiredCredits: input.gate.requiredCredits,
    // The free trial's subsidised-edit budget. `?? null` because an older
    // bundle can outlive a deploy and parse a gate without the field; null
    // means "do not block", so the refusal below can never be shown to a
    // creator the server would have let through.
    trialEditsRemaining: input.gate.trialEditsRemaining ?? null,
    hasReferenceVideo: input.hasReferenceVideo,
    ingredientCount: input.assetCount,
    ingredientBytes: 0,
  });
  if (readiness.canSubmit) return null;

  switch (readiness.blockers[0]) {
    case "PLAN_NOT_ELIGIBLE":
      return {
        title: "Editing requests are on Pro and Max",
        detail:
          "You can still plan this post — upgrade if you want an editor to cut it for you.",
      };
    case "TRIAL_EDIT_LIMIT":
      // ⚠️ NOT A CREDIT SENTENCE, DELIBERATELY. A trialing creator who has used
      // all their subsidised edits usually still HAS credits (they roll over),
      // so "buy more credits" would be both untrue and useless — the thing that
      // unblocks them is choosing a plan.
      return {
        title: `Your trial's ${TRIAL_FREE_EDITS} edited videos are used up`,
        detail:
          "You can still plan and post this video. Choose a plan to keep sending material to the editors.",
      };
    case "INSUFFICIENT_CREDITS":
      return {
        title: `You need ${readiness.shortfallCredits} more credit${
          readiness.shortfallCredits === 1 ? "" : "s"
        }`,
        detail: `Sending material to an editor costs ${input.gate.requiredCredits} credits. Planning the post itself is free.`,
      };
    case "NO_REFERENCE_VIDEO":
      // Q12.3, and it is NOT NULL in the database — a request without one
      // cannot be persisted at all. So the honest thing is to say so here
      // rather than accept uploads that can never be sent.
      return {
        title: "Pick a reference first",
        detail:
          "An editor needs something to aim at. Go back one step and choose a reference video, then come back here.",
      };
    default:
      return {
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
  uploading,
  error,
  onPickFiles,
  onRemove,
  onToggleAutoEdit,
}: ComposerAssetsStepProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const refusal = assetsStepRefusal({
    gate,
    hasReferenceVideo,
    assetCount: assets.length,
  });
  const full = assets.length >= MAX_INGREDIENTS_PER_REQUEST;
  const canUpload = gate !== null && refusal === null && !full && !uploading;

  return (
    <div className="space-y-4">
      {refusal && (
        <div className="rounded-xl border border-themed bg-black/[0.03] px-4 py-3 dark:bg-white/[0.04]">
          <p className="text-sm font-medium text-themed">{refusal.title}</p>
          <p className="mt-1 text-xs text-themed-muted">{refusal.detail}</p>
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
                <span className="min-w-0 flex-1 truncate text-sm text-themed">
                  {a.filename}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-themed-dim">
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

      {uploading && (
        <div className="flex items-center gap-2 rounded-xl border border-themed px-4 py-3 text-sm text-themed">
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

      {!full && (
        <>
          <button
            type="button"
            disabled={!canUpload}
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-themed px-6 py-10 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_4%,transparent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-themed disabled:hover:bg-transparent"
          >
            <UploadCloud className="h-7 w-7 text-themed-dim" aria-hidden />
            <span className="text-sm font-medium text-themed">
              {assets.length > 0 ? "Add more material" : "Add images, clips or sound"}
            </span>
            {/* Sound effects are named explicitly. They are the one ingredient
                type nothing in this app accepted before the marketplace, so a
                creator has no reason to assume they are allowed. */}
            <span className="text-xs text-themed-dim">
              Photos, video clips and sound effects — up to{" "}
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
        </>
      )}

      {full && (
        <p className="text-xs text-themed-dim">
          That&apos;s the maximum of {MAX_INGREDIENTS_PER_REQUEST} files. Remove
          one to swap it out.
        </p>
      )}

      {error && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {/* ── THE AUTO-EDIT TOGGLE ────────────────────────────────────────────
          Shown only once there is something to auto-edit. With an empty tray it
          is a control with no subject, and putting it on screen before the
          creator has attached anything is the "overwhelm the user" failure the
          whole step machine exists to avoid.

          OFF BY DEFAULT — `autoEdit` is owned by the parent and initialised
          false. The copy says what OFF means as well as what ON means, because
          a toggle whose off-state is unexplained reads as broken. */}
      {assets.length > 0 && refusal === null && (
        <div className="rounded-xl border border-themed px-4 py-3">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={autoEdit}
              onChange={(e) => onToggleAutoEdit(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)]"
            />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-medium text-themed">
                <Sparkles className="h-3.5 w-3.5" aria-hidden />
                Try an automatic first pass
              </span>
              <span className="mt-1 block text-xs text-themed-muted">
                Optional. Leave this off and your editor cuts it by hand, exactly
                as they do today. Turn it on and the request is queued for an
                automatic pass first — an editor still picks it up either way.
              </span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

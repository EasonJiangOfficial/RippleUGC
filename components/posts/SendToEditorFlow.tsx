"use client";

/**
 * SendToEditorFlow — the ONE video / SEVERAL videos fork, and nothing else.
 *
 * Owner: a creator hands an editor one video at a time today, and there is no
 * way to say *these four clips are one video and those three are another*.
 * That grouping is the whole feature; N single sends cannot express it.
 *
 * ── WHY THIS IS A WRAPPER AND NOT A REWRITE ──────────────────────────────
 * The single path is passed in as `children`, authored by the host, and this
 * component renders it UNCHANGED when the mode is "one video". That is
 * deliberate and it is what keeps this diff low risk:
 *
 *   · `ClipsHandoffPanel`, `SendClipsToEditorButton` and `RawClipsArea` are
 *     not touched at all. An untouched file cannot regress.
 *   · Each host keeps its own headed chrome (`RawClipsArea` on the slide-out,
 *     the composer's `UploadArea` on the Plan flow's clips step), so no
 *     surface grows a second heading or loses its test id.
 *   · With `allowBatch` off this component is a passthrough, so a surface that
 *     must stay single-only simply does not mount it.
 *
 * ── WHERE THE FORK APPEARS, AND WHERE IT MUST NOT ────────────────────────
 * Batch means NEW posts: the run mints one draft per group. There is nothing
 * to batch onto a row that already exists, so the existing-post slide-out
 * branch keeps the single control with no fork at all. The two surfaces that
 * do get it are the ones that start from nothing: the Plan flow's `clips` step
 * and the slide-out's blank-draft create form.
 *
 * ── REFUSAL IS DISABLED, NEVER HIDDEN ────────────────────────────────────
 * With no assigned editor the batch option renders DISABLED with
 * `SEND_CLIPS_NO_EDITOR_REASON` beneath it, exactly as the single control
 * does. The flow stays finishable in single mode. The one state that renders
 * nothing is the creator's own auto-editing switch, because that is the
 * creator's own choice and explaining it back to them is noise. Both
 * predicates are the same ones `RawClipsArea` and `SendClipsToEditorButton`
 * already use, so the fork can never outlive the tree it forks.
 */
import { useState, type ReactNode } from "react";
import { Layers, Video } from "lucide-react";
import { BatchClipsHandoff } from "@/components/posts/BatchClipsHandoff";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  SEND_CLIPS_NO_EDITOR_REASON,
  canSeeAutoEditingUi,
} from "@/lib/editor/send-clips-copy";

/** Mirrors `SendClipsToEditorButton`: past hand-off, there is nothing to offer. */
function canHandOffPhase(phase: string | null | undefined): boolean {
  if (!phase) return true;
  return phase === "FILMING" || phase === "NOT_STARTED";
}

export interface SendToEditorFlowProps {
  /** Today's single-send tree, rendered byte-identically in "one video" mode. */
  readonly children: ReactNode;
  /**
   * Offer the fork at all. OFF by default: batch creates posts, so only the
   * surfaces that start from nothing may show it.
   */
  readonly allowBatch?: boolean;
  /** The post's campaign org, so the gate matches the one the server enforces. */
  readonly brandId?: string | null;
  /** Passed to `POST /api/posts/draft` so batched rows land in the right campaign. */
  readonly campaignId?: string | null;
  /** The host's phase, so a post already at the editor is never offered a batch. */
  readonly creativePhase?: string | null;
  /** Fired once at least one group reached an editor. */
  readonly onBatchSent?: () => void;
}

export function SendToEditorFlow({
  children,
  allowBatch = false,
  brandId,
  campaignId,
  creativePhase,
  onBatchSent,
}: SendToEditorFlowProps) {
  const access = useSendClipsAccess(brandId);
  const [mode, setMode] = useState<"single" | "batch">("single");

  const forkVisible =
    allowBatch &&
    access.status === "ready" &&
    access.autoEditingEnabled &&
    canHandOffPhase(creativePhase);

  if (!forkVisible) return <>{children}</>;

  // Same narrow predicate the send control uses: the ASSIGNMENT, not the plan.
  const canBatch = canSeeAutoEditingUi(
    access.hasAssignedEditor,
    access.autoEditingEnabled,
  );

  return (
    <div className="flex flex-col gap-3" data-testid="send-to-editor-flow">
      <div
        role="radiogroup"
        aria-label="How many videos are you sending?"
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        <ModeCard
          icon={Video}
          title="One video"
          hint="Everything you add here becomes one video for your editor."
          selected={mode === "single"}
          onSelect={() => setMode("single")}
          testId="send-mode-single"
        />
        <ModeCard
          icon={Layers}
          title="Several videos at once"
          hint="Group your clips. Each group becomes its own video."
          selected={mode === "batch"}
          onSelect={() => setMode("batch")}
          disabled={!canBatch}
          testId="send-mode-batch"
        />
      </div>

      {/* Visible text, not only a `title`. A greyed card with a tooltip is
          invisible on touch and to a screen reader that never focuses it. */}
      {!canBatch ? (
        <p
          data-testid="send-mode-batch-reason"
          className="text-xs text-themed-dim"
        >
          {SEND_CLIPS_NO_EDITOR_REASON}
        </p>
      ) : null}

      {mode === "single" ? (
        children
      ) : (
        <BatchClipsHandoff
          brandId={brandId}
          campaignId={campaignId}
          onSent={onBatchSent}
        />
      )}
    </div>
  );
}

function ModeCard({
  icon: Icon,
  title,
  hint,
  selected,
  disabled = false,
  onSelect,
  testId,
}: {
  readonly icon: typeof Video;
  readonly title: string;
  readonly hint: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
  readonly testId: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      data-testid={testId}
      className={`flex min-h-16 items-start gap-2.5 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        selected ? "border-blue-500" : "border-themed"
      }`}
      style={
        selected
          ? // Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently.
            { backgroundColor: `color-mix(in srgb, var(--color-primary) 10%, transparent)` }
          : undefined
      }
    >
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-blue-500 dark:text-blue-400"
        aria-hidden
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-themed">{title}</span>
        <span className="mt-0.5 block text-xs text-themed-dim">{hint}</span>
      </span>
    </button>
  );
}

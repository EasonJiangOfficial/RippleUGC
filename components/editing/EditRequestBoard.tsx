"use client";

/**
 * The creator EDIT REQUEST page (owner spec Q12.5) — a SEPARATE page, not the
 * planner.
 *
 * > "Make this a separate page where creators have to drag in their videos like
 * > ingredients and then make a request per video with the reference video
 * > attachment. It should not be a part of the post planner."
 *
 * `components/posts/PlannerSlideout.tsx` (4,074 lines) is deliberately untouched.
 *
 * ═══ WHY THIS COMPONENT IS PURELY PROPS-DRIVEN ═════════════════════════════
 * It fetches nothing and owns no transport. `app/editing/page.tsx` does the
 * fetching and passes handlers in. That is what lets the visual harness render
 * the REAL component (not a recreation that silently drifts) for states —
 * insufficient credits, timed-out, delivered — that are unreachable against a
 * local database.
 *
 * ═══ THE SUBMIT PREDICATE IS IMPORTED, NOT REIMPLEMENTED ═══════════════════
 * `evaluateEditRequestReadiness` is the SAME function
 * `POST /api/editing/requests` calls. A button enabled by one rule and a server
 * enforcing another is how `lessons/[id]/finish` ended up always 404ing for
 * attachment-only lessons. There is one rule here, imported from
 * `lib/editor/ingredients.ts`.
 *
 * ═══ THE REFERENCE VIDEO IS STEP ONE, NOT A VALIDATION ERROR ═══════════════
 * Q12.3 makes it a hard precondition, and only 42 of 4,462 production posts
 * (0.9%) have one — so a creator who is asked for it only when they press Send
 * experiences a broken page. It is therefore the FIRST numbered step, carries a
 * Required badge, and the composer below it is visibly dimmed and inert until
 * it is satisfied. The requirement is taught, not enforced late.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Coins,
  FileVideo,
  Film,
  Image as ImageIcon,
  Music,
  Paperclip,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
  evaluateEditRequestReadiness,
  formatBytes,
  type IngredientKind,
} from "@/lib/editor/ingredients";

// ═══════════════════════════════════════════════════════════════════════════
// WIRE TYPES — the JSON shapes GET /api/editing/requests returns
// ═══════════════════════════════════════════════════════════════════════════

export interface EditRequestGateDto {
  plan: string;
  planEligible: boolean;
  creditMetered: boolean;
  balanceCredits: number;
  requiredCredits: number;
  accountStatus: "ACTIVE" | "FROZEN" | null;
}

export type CreatorRequestStateDto =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "TIMED_OUT_UNCLAIMED"
  | "TIMED_OUT_UNDELIVERED"
  | "WITHDRAWN"
  | "CANCELLED";

export interface CreatorRequestDto {
  id: string;
  state: CreatorRequestStateDto;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  assets: Array<{ id: string; kind: string; filename: string; sizeBytes: number }>;
  creditsCharged: number;
  refundedAt: string | null;
  claimDeadlineAt: string;
  deliveryDeadlineAt: string | null;
  claimedAt: string | null;
  deliveredAt: string | null;
  deliveryNote: string | null;
  hasDelivery: boolean;
  addedScheduledPostId: string | null;
  reclaimCount: number;
  createdAt: string;
}

export interface CampaignDto {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}

/** One file the creator has staged but not yet submitted. */
export interface StagedIngredient {
  storagePath: string;
  filename: string;
  kind: IngredientKind;
  sizeBytes: number;
}

export interface SubmitPayload {
  referenceVideoId: string;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  storagePaths: string[];
}

export interface EditRequestBoardProps {
  gate: EditRequestGateDto;
  requests: CreatorRequestDto[];
  campaigns: CampaignDto[];
  /** Uploads one file and resolves with its SERVER-MINTED key. */
  onUploadIngredient?: (file: File) => Promise<StagedIngredient>;
  onDiscardIngredients?: (storagePaths: string[]) => Promise<void>;
  onSubmit?: (payload: SubmitPayload) => Promise<{ ok: boolean; error?: string }>;
  onWithdraw?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onAddToPlanner?: (
    id: string,
    campaignId: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onBuyCredits?: () => void;
  /** Harness seams — never set by the real page. */
  initialReferenceVideoId?: string;
  initialIngredients?: StagedIngredient[];
  initialError?: string | null;
  busy?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════

const KIND_ICON: Record<string, typeof ImageIcon> = {
  IMAGE: ImageIcon,
  VIDEO: Film,
  AUDIO: Music,
};

const STATE_META: Record<
  CreatorRequestStateDto,
  { label: string; tone: string; note: (r: CreatorRequestDto) => string }
> = {
  AVAILABLE: {
    label: "Waiting for an editor",
    tone: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--color-primary)] border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]",
    note: (r) => `Open to the editor pool since ${shortDate(r.createdAt)}.`,
  },
  CLAIMED: {
    label: "Editor working",
    tone: "bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-500/30",
    note: (r) =>
      r.deliveryDeadlineAt
        ? `An editor claimed this — due back by ${shortDate(r.deliveryDeadlineAt)}.`
        : "An editor claimed this and is working on it.",
  },
  DELIVERED: {
    label: "Delivered",
    tone: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
    note: (r) =>
      r.deliveredAt
        ? `Your edit came back on ${shortDate(r.deliveredAt)}.`
        : "Your edit is ready.",
  },
  // ── Q14: the two timeout outcomes are NOT the same event and are not shown
  // as the same thing. Each names what happened AND what became of the money.
  TIMED_OUT_UNCLAIMED: {
    label: "Refunded — nobody claimed it",
    tone: "bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `No editor picked this up in time, so it was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "No editor picked this up in time, so it was cancelled.",
  },
  TIMED_OUT_UNDELIVERED: {
    label: "Refunded — editor didn't deliver",
    tone: "bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `The editor who claimed this didn't deliver in time. It was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "The editor who claimed this didn't deliver in time, so it was cancelled.",
  },
  WITHDRAWN: {
    label: "Withdrawn",
    tone: "bg-zinc-500/15 text-themed-muted border-zinc-500/30",
    note: (r) =>
      r.creditsCharged > 0
        ? `You withdrew this request. ${credits(r.creditsCharged)} went back to your balance.`
        : "You withdrew this request.",
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "bg-zinc-500/15 text-themed-muted border-zinc-500/30",
    note: () => "This request was cancelled.",
  },
};

/** `1 credit` / `4 credits` — a hard-coded plural reads as a bug to the person
 *  being told what their balance is. */
function credits(n: number, noun = "credit"): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function EditRequestBoard({
  gate,
  requests,
  campaigns,
  onUploadIngredient,
  onDiscardIngredients,
  onSubmit,
  onWithdraw,
  onAddToPlanner,
  onBuyCredits,
  initialReferenceVideoId = "",
  initialIngredients = [],
  initialError = null,
  busy = false,
}: EditRequestBoardProps) {
  const [referenceVideoId, setReferenceVideoId] = useState(initialReferenceVideoId);
  const [ingredients, setIngredients] = useState<StagedIngredient[]>(initialIngredients);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [caption, setCaption] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ingredientBytes = useMemo(
    () => ingredients.reduce((sum, i) => sum + i.sizeBytes, 0),
    [ingredients],
  );

  // ── THE ONE PREDICATE. Same function the route calls. ────────────────────
  const readiness = useMemo(
    () =>
      evaluateEditRequestReadiness({
        planEligible: gate.planEligible,
        creditMetered: gate.creditMetered,
        balanceCredits: gate.balanceCredits,
        requiredCredits: gate.requiredCredits,
        hasReferenceVideo: referenceVideoId.trim().length > 0,
        ingredientCount: ingredients.length,
        ingredientBytes,
      }),
    [gate, referenceVideoId, ingredients.length, ingredientBytes],
  );

  const hasReference = referenceVideoId.trim().length > 0;
  const blockedOnCredits = readiness.blockers.includes("INSUFFICIENT_CREDITS");

  const addFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!onUploadIngredient) return;
      const list = Array.from(files);
      setError(null);
      setUploading(true);
      try {
        for (const file of list) {
          const staged = await onUploadIngredient(file);
          setIngredients((prev) =>
            prev.length >= MAX_INGREDIENTS_PER_REQUEST ? prev : [...prev, staged],
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "That file couldn't be added.");
      } finally {
        setUploading(false);
      }
    },
    [onUploadIngredient],
  );

  const removeIngredient = useCallback(
    async (storagePath: string) => {
      setIngredients((prev) => prev.filter((i) => i.storagePath !== storagePath));
      // Delete the bytes at the moment of abandonment rather than leaving them
      // for the TTL sweep.
      await onDiscardIngredients?.([storagePath]).catch(() => {});
    },
    [onDiscardIngredients],
  );

  const submit = useCallback(async () => {
    if (!onSubmit || !readiness.canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await onSubmit({
        referenceVideoId: referenceVideoId.trim(),
        title: title.trim() || null,
        caption: caption.trim() || null,
        notes: notes.trim() || null,
        campaignId: campaignId || null,
        storagePaths: ingredients.map((i) => i.storagePath),
      });
      if (res.ok) {
        setReferenceVideoId("");
        setIngredients([]);
        setTitle("");
        setCaption("");
        setNotes("");
        setCampaignId("");
      } else {
        setError(res.error ?? "That request couldn't be sent.");
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    onSubmit,
    readiness.canSubmit,
    submitting,
    referenceVideoId,
    title,
    caption,
    notes,
    campaignId,
    ingredients,
  ]);

  // ── Q12.1 + Q5: LITE / FREE / expired trials never see the composer. ─────
  // ⚠️ Q8: this branch renders NO balance, NO price, and NO buy-credits upsell.
  // LITE is outside the credit system, not short of credits, and telling them
  // to top up would be a lie about a product they are not metered on.
  if (!gate.planEligible) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-16" data-testid="edit-request-plan-gate">
        <PageHeader gate={gate} />
        <div className="glass-panel mt-8 rounded-2xl border border-themed p-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]">
            <Sparkles className="h-6 w-6 text-[var(--color-primary)]" />
          </div>
          <h2 className="text-xl font-semibold text-themed">
            Editing requests are a Pro and Max feature
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-themed-muted">
            Send your raw footage to Ripple&apos;s editor pool and get a finished cut
            back, ready to drop straight into your planner.
          </p>
          <a
            href="/pricing"
            className="glass-button-primary mt-6 inline-flex h-11 items-center justify-center rounded-xl px-6 font-semibold"
          >
            See plans
          </a>
        </div>
        <RequestList
          requests={requests}
          campaigns={campaigns}
          onWithdraw={onWithdraw}
          onAddToPlanner={onAddToPlanner}
          busy={busy}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8" data-testid="edit-request-page">
      <PageHeader gate={gate} />

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* ── COMPOSER ─────────────────────────────────────────────────── */}
        <section className="lg:col-span-5">
          {blockedOnCredits ? (
            // ── Q6: THE BLOCK COMES FIRST, NOT AFTER THE WORK. ───────────
            // The composer is REPLACED, not merely disabled: "the block must be
            // visible BEFORE the user composes a post, not only when they press
            // Schedule." A creator who cannot pay should never assemble a
            // request and then be told.
            <div
              className="glass-panel rounded-2xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] p-6"
              data-testid="edit-request-credit-block"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)]">
                  <Coins className="h-5 w-5 text-[var(--color-warning)]" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-themed">
                    You need {readiness.shortfallCredits} more{" "}
                    {readiness.shortfallCredits === 1 ? "credit" : "credits"}
                  </h2>
                  <p className="mt-1 text-sm text-themed-muted">
                    An edit costs {credits(gate.requiredCredits)} and you have{" "}
                    {gate.balanceCredits}. Top up to send this to the editor pool.
                  </p>
                </div>
              </div>

              <div className="mt-5 rounded-xl border border-themed bg-black/5 p-4 dark:bg-white/5">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-themed-muted">Your balance</span>
                  <span className="font-semibold text-themed">
                    {credits(gate.balanceCredits)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-sm">
                  <span className="text-themed-muted">One edit</span>
                  <span className="font-semibold text-themed">
                    {credits(gate.requiredCredits)}
                  </span>
                </div>
              </div>

              <Button
                className="mt-5 w-full"
                onClick={onBuyCredits}
                data-testid="edit-request-buy-credits"
              >
                Buy top-up credits
              </Button>
              <p className="mt-3 text-center text-xs text-themed-dim">
                Nothing is charged until you send a request.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* ── STEP 1 — THE REFERENCE VIDEO (Q12.3) ─────────────── */}
              <div
                className={cn(
                  "glass-panel rounded-2xl border p-5 transition-colors",
                  hasReference
                    ? "border-themed"
                    : "border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]",
                )}
                data-testid="edit-request-reference-step"
              >
                <StepHeading
                  index={1}
                  title="Reference video"
                  required
                  done={hasReference}
                />
                <p className="mt-2 text-sm text-themed-muted">
                  Every request needs one. Paste the link to the video you want your
                  edit to look like — the editor works from it.
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <input
                    value={referenceVideoId}
                    onChange={(e) => setReferenceVideoId(e.target.value)}
                    placeholder="https://www.tiktok.com/@creator/video/…"
                    className="glass-input h-11 w-full rounded-xl px-3 text-sm"
                    data-testid="edit-request-reference-input"
                    aria-label="Reference video link"
                  />
                  {hasReference && (
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)]">
                      <CheckCircle2 className="h-5 w-5 text-[var(--color-success)]" />
                    </span>
                  )}
                </div>
                {!hasReference && (
                  <p
                    className="mt-3 flex items-center gap-1.5 text-xs font-medium text-[var(--color-primary)]"
                    data-testid="edit-request-reference-hint"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                    Start here — the rest unlocks once a reference is attached.
                  </p>
                )}
              </div>

              {/* ── STEP 2 — INGREDIENTS ─────────────────────────────── */}
              <div
                className={cn(
                  "glass-panel rounded-2xl border border-themed p-5 transition-opacity",
                  !hasReference && "pointer-events-none opacity-40",
                )}
                aria-disabled={!hasReference}
                data-testid="edit-request-ingredients-step"
              >
                <StepHeading
                  index={2}
                  title="Ingredients"
                  done={ingredients.length > 0}
                />
                <p className="mt-2 text-sm text-themed-muted">
                  Drag in your clips, photos and sound effects. Up to{" "}
                  {MAX_INGREDIENTS_PER_REQUEST} files,{" "}
                  {formatBytes(MAX_INGREDIENT_TOTAL_BYTES)} total.
                </p>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    if (e.dataTransfer?.files?.length) void addFiles(e.dataTransfer.files);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    "mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
                    dragging
                      ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                      : "border-themed bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.02] dark:hover:bg-white/[0.04]",
                  )}
                  data-testid="edit-request-dropzone"
                >
                  {uploading ? (
                    // The ripple motif is the repo's ONLY loading idiom; the
                    // retired spinner class is banned repo-wide by
                    // `app/__tests__/boot-path-ripple-loader.test.tsx` — which
                    // greps raw source, so it must not appear even in a comment.
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Uploading"
                      size={24}
                    />
                  ) : (
                    <Upload className="h-6 w-6 text-themed-muted" />
                  )}
                  <p className="mt-3 text-sm font-medium text-themed">
                    {uploading ? "Uploading…" : "Drop files here"}
                  </p>
                  <p className="mt-1 text-xs text-themed-dim">
                    images · video · sound effects
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={INGREDIENT_ACCEPT_ATTRIBUTE}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                    data-testid="edit-request-file-input"
                  />
                </div>

                {ingredients.length > 0 && (
                  <ul className="mt-3 space-y-2" data-testid="edit-request-ingredient-list">
                    {ingredients.map((ing) => {
                      const Icon = KIND_ICON[ing.kind] ?? FileVideo;
                      return (
                        <li
                          key={ing.storagePath}
                          className="flex items-center gap-3 rounded-xl border border-themed px-3 py-2"
                        >
                          <Icon className="h-4 w-4 shrink-0 text-themed-muted" />
                          <span className="min-w-0 flex-1 truncate text-sm text-themed">
                            {ing.filename}
                          </span>
                          <span className="shrink-0 text-xs text-themed-dim">
                            {formatBytes(ing.sizeBytes)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void removeIngredient(ing.storagePath)}
                            className="shrink-0 rounded-lg p-1 text-themed-dim hover:text-[var(--color-danger)]"
                            aria-label={`Remove ${ing.filename}`}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* ── STEP 3 — THE BRIEF ───────────────────────────────── */}
              <div
                className={cn(
                  "glass-panel rounded-2xl border border-themed p-5 transition-opacity",
                  !hasReference && "pointer-events-none opacity-40",
                )}
                aria-disabled={!hasReference}
                data-testid="edit-request-brief-step"
              >
                <StepHeading index={3} title="Brief" done={notes.trim().length > 0} />
                <div className="mt-3 space-y-3">
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Title (optional)"
                    className="glass-input h-11 w-full rounded-xl px-3 text-sm"
                    aria-label="Request title"
                  />
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="What should the editor do? Pacing, captions, music, the hook…"
                    rows={3}
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                    aria-label="Notes for the editor"
                  />
                  <textarea
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="Caption to use when this posts (optional)"
                    rows={2}
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm"
                    aria-label="Caption"
                  />
                  {campaigns.length > 0 && (
                    <select
                      value={campaignId}
                      onChange={(e) => setCampaignId(e.target.value)}
                      className="glass-input h-11 w-full rounded-xl px-3 text-sm"
                      aria-label="Campaign"
                    >
                      <option value="">No campaign yet</option>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {error && (
                <div
                  className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)]"
                  data-testid="edit-request-error"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* ── SEND ─────────────────────────────────────────────── */}
              <div className="glass-panel rounded-2xl border border-themed p-5">
                {gate.creditMetered && (
                  <div className="mb-4 flex items-center justify-between text-sm">
                    <span className="text-themed-muted">This request uses</span>
                    <span className="font-semibold text-themed">
                      {credits(gate.requiredCredits)}
                    </span>
                  </div>
                )}
                <Button
                  className="w-full"
                  onClick={() => void submit()}
                  disabled={!readiness.canSubmit || submitting || busy}
                  isLoading={submitting}
                  data-testid="edit-request-submit"
                >
                  Send to editors
                </Button>
                {!readiness.canSubmit && (
                  <p
                    className="mt-3 text-center text-xs text-themed-dim"
                    data-testid="edit-request-submit-reason"
                  >
                    {readiness.blockers.includes("NO_REFERENCE_VIDEO")
                      ? "Attach a reference video to continue."
                      : "This request isn't ready to send yet."}
                  </p>
                )}
              </div>
            </div>
          )}
        </section>

        {/* ── REQUESTS ───────────────────────────────────────────────── */}
        <section className="lg:col-span-7">
          <RequestList
            requests={requests}
            campaigns={campaigns}
            onWithdraw={onWithdraw}
            onAddToPlanner={onAddToPlanner}
            busy={busy}
          />
        </section>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════

function PageHeader({ gate }: { gate: EditRequestGateDto }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-themed">
          Editing requests
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Send a video brief to Ripple&apos;s editors. First one to take it does the
          edit.
        </p>
      </div>
      {/* ⚠️ Q8: the balance chip renders ONLY for a credit-metered plan. A LITE
          creator must never see a credit balance anywhere in this product. */}
      {gate.creditMetered && (
        <div
          className="flex items-center gap-2 rounded-xl border border-themed px-3 py-2"
          data-testid="edit-request-balance"
        >
          <Coins className="h-4 w-4 text-[var(--color-warning)]" />
          <span className="text-sm font-semibold text-themed">
            {gate.balanceCredits}
          </span>
          <span className="text-xs text-themed-dim">
            {gate.balanceCredits === 1 ? "credit" : "credits"} ·{" "}
            {gate.requiredCredits} per edit
          </span>
        </div>
      )}
    </header>
  );
}

function StepHeading({
  index,
  title,
  required,
  done,
}: {
  index: number;
  title: string;
  required?: boolean;
  done?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className={cn(
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
          done
            ? "bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)]"
            : "bg-black/10 text-themed-muted dark:bg-white/10",
        )}
      >
        {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : index}
      </span>
      <h2 className="text-sm font-semibold text-themed">{title}</h2>
      {required && (
        <span className="rounded-md border border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-primary)]">
          Required
        </span>
      )}
    </div>
  );
}

function RequestList({
  requests,
  campaigns,
  onWithdraw,
  onAddToPlanner,
  busy,
}: {
  requests: CreatorRequestDto[];
  campaigns: CampaignDto[];
  onWithdraw?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onAddToPlanner?: (
    id: string,
    campaignId: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  busy?: boolean;
}) {
  if (requests.length === 0) {
    return (
      <div
        className="glass-panel flex flex-col items-center justify-center rounded-2xl border border-themed px-6 py-16 text-center"
        data-testid="edit-request-empty"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/5 dark:bg-white/5">
          <Film className="h-6 w-6 text-themed-dim" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-themed">
          No requests yet
        </h2>
        <p className="mt-1 max-w-xs text-sm text-themed-muted">
          Attach a reference video, drop in your ingredients, and your first request
          shows up here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="edit-request-list">
      {requests.map((r) => (
        <RequestRow
          key={r.id}
          request={r}
          campaigns={campaigns}
          onWithdraw={onWithdraw}
          onAddToPlanner={onAddToPlanner}
          busy={busy}
        />
      ))}
    </div>
  );
}

function RequestRow({
  request,
  campaigns,
  onWithdraw,
  onAddToPlanner,
  busy,
}: {
  request: CreatorRequestDto;
  campaigns: CampaignDto[];
  onWithdraw?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onAddToPlanner?: (
    id: string,
    campaignId: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  busy?: boolean;
}) {
  const meta = STATE_META[request.state];
  const [campaignId, setCampaignId] = useState(request.campaignId ?? "");
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(Boolean(request.addedScheduledPostId));
  const [rowError, setRowError] = useState<string | null>(null);

  const add = useCallback(async () => {
    // The in-flight guard is the FIRST of two independent defences against a
    // double-click creating two planner rows; the server's advisory lock +
    // unique `Video.storagePath` is the second and the authoritative one. A
    // disabled button alone would not survive a retried network request.
    if (!onAddToPlanner || adding || added || !campaignId) return;
    setAdding(true);
    setRowError(null);
    try {
      const res = await onAddToPlanner(request.id, campaignId);
      if (res.ok) setAdded(true);
      else setRowError(res.error ?? "Couldn't add that to the planner.");
    } finally {
      setAdding(false);
    }
  }, [onAddToPlanner, adding, added, campaignId, request.id]);

  return (
    <article
      className="glass-panel rounded-2xl border border-themed p-4"
      data-testid="edit-request-row"
      data-state={request.state}
    >
      <div className="flex flex-col-reverse items-start gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-themed sm:truncate">
            {request.title || request.caption || "Untitled request"}
          </h3>
          <p className="mt-1 text-xs text-themed-muted">{meta.note(request)}</p>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-lg border px-2 py-1 text-[11px] font-semibold",
            meta.tone,
          )}
        >
          {meta.label}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-themed-dim">
        <span className="inline-flex items-center gap-1">
          <Paperclip className="h-3 w-3" />
          {credits(request.assets.length, "ingredient")}
        </span>
        {request.state === "AVAILABLE" && (
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />
            Expires {shortDate(request.claimDeadlineAt)}
          </span>
        )}
        {request.reclaimCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[var(--color-warning)]">
            <RotateCcw className="h-3 w-3" />
            Re-offered once after being abandoned
          </span>
        )}
        {request.refundedAt && (
          <span className="inline-flex items-center gap-1 text-[var(--color-success)]">
            <Coins className="h-3 w-3" />
            Refunded
          </span>
        )}
      </div>

      {request.state === "AVAILABLE" && onWithdraw && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => void onWithdraw(request.id)}
            disabled={busy}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Withdraw and refund
          </button>
        </div>
      )}

      {/* ── Q12.6: THE RETURN PATH ─────────────────────────────────────── */}
      {request.state === "DELIVERED" && request.hasDelivery && (
        <div
          className="mt-4 rounded-xl border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-emerald-500/[0.07] p-3"
          data-testid="edit-request-add-to-planner"
        >
          {added ? (
            <p className="flex items-center gap-2 text-sm font-medium text-[var(--color-success)]">
              <CheckCircle2 className="h-4 w-4" />
              Added to your Post Planner
            </p>
          ) : (
            <>
              <p className="text-xs font-medium text-themed">
                Add this edit to your Post Planner
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  value={campaignId}
                  onChange={(e) => setCampaignId(e.target.value)}
                  className="glass-input h-9 min-w-0 flex-1 rounded-lg px-2 text-sm"
                  aria-label="Campaign for this post"
                  data-testid="edit-request-campaign-select"
                >
                  <option value="">Choose a campaign…</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  onClick={() => void add()}
                  disabled={!campaignId || adding || busy}
                  isLoading={adding}
                  data-testid="edit-request-add-button"
                >
                  Add
                </Button>
              </div>
              {!campaignId && (
                <p className="mt-2 text-[11px] text-themed-dim">
                  A campaign is required — it decides where this post publishes.
                </p>
              )}
            </>
          )}
          {rowError && (
            <p className="mt-2 text-xs text-[var(--color-danger)]">{rowError}</p>
          )}
        </div>
      )}
    </article>
  );
}

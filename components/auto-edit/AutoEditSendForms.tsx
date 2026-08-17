"use client";

/**
 * AutoEditSendForms — "upload clips ... for bulk vids or single vid and send
 * to editor" (the owner's ask, verbatim) — on the `/auto-edit` page.
 *
 * ═══ REUSE, NOT A THIRD UPLOADER ════════════════════════════════════════════
 * Both paths below go through `stageIngredientFiles` (lib/editor/ingredient-
 * upload-client.ts) — the ONE presign→PUT→server-minted-key handshake this
 * repo has, already shared by the composer's Plan path and the planner
 * slideout. Neither path here invents a second one.
 *
 *   SINGLE — mounts `ComposerAssetsStep` unmodified (the same component the
 *            composer and the slideout mount) and posts straight to
 *            `POST /api/editing/requests` with no `scheduledPostId`, which is
 *            the exact "/editing flow" shape that route's own docblock calls
 *            "a fully supported shape" (Q12.6 mints the planner row later,
 *            from the delivered video).
 *   BULK   — N repeatable "video" trays, each staging its OWN ingredients,
 *            submitted together through `POST /api/posts/batch-plan` — the
 *            SAME batch machinery `BatchMaterialScreen`'s organiser feeds
 *            (lib/editor/batch-edit-assign.ts's "organiser's door":
 *            `assetPaths`, no `videoId`). That route mints planner-row shells
 *            for each video AND raises the edit requests, and — new in this
 *            unit — mints ONE shared `EditRequest.batchGroupId` for the whole
 *            call when it sends more than one, which is what makes the
 *            deliveries tab fold them into one batch folder.
 *
 * A full drag-and-drop "assign clips to videos" organiser
 * (`BatchMaterialScreen.tsx`) was NOT reproduced here — reusing that component
 * verbatim outside the composer's multi-step wizard state was judged out of
 * scope for this page's first cut. Each bulk tray below is deliberately
 * simple: add files, describe the video, repeat.
 */
import { useCallback, useId, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { planRefusalAction, type PlanRefusalAction } from "@/lib/plan/refusal-action";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import {
  discardStagedIngredients,
  stageIngredientFiles,
  type StagedIngredient,
} from "@/lib/editor/ingredient-upload-client";
import {
  INGREDIENT_ACCEPT_ATTRIBUTE,
  MAX_INGREDIENTS_PER_REQUEST,
} from "@/lib/editor/ingredients";
import {
  batchSummaryLine,
  isValidReferenceUrl,
  summarizeBatch,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";

export interface AutoEditSendFormsProps {
  readonly gate: EditRequestGateDto | null;
  /** Called after either a single OR a bulk send succeeds, so the caller
   *  refetches the deliveries list. */
  readonly onSent: () => void;
}

type Mode = "single" | "bulk";

function SingleSendForm({
  gate,
  onSent,
}: {
  gate: EditRequestGateDto | null;
  onSent: () => void;
}) {
  const toast = useToast();
  const [referenceUrl, setReferenceUrl] = useState("");
  const [assets, setAssets] = useState<StagedIngredient[]>([]);
  const [autoEdit, setAutoEdit] = useState(true);
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editSubmitKeyRef = useRef<string | null>(null);
  const hasReferenceVideo = isValidReferenceUrl(referenceUrl);

  const handlePickFiles = useCallback(
    async (files: FileList) => {
      setError(null);
      setUploading(true);
      try {
        const res = await stageIngredientFiles(files, assets, {
          max: MAX_INGREDIENTS_PER_REQUEST,
          onStaged: setAssets,
        });
        setAssets(res.staged);
        setError(res.error);
      } finally {
        setUploading(false);
      }
    },
    [assets],
  );

  const handleRemoveAsset = useCallback((storagePath: string) => {
    setAssets((prev) => prev.filter((a) => a.storagePath !== storagePath));
    void discardStagedIngredients([storagePath]);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (submitting) return;
    if (!hasReferenceVideo) {
      setError("Paste a link to the video you want the editors to reference.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (!editSubmitKeyRef.current) {
        editSubmitKeyRef.current = crypto.randomUUID();
      }
      const res = await fetch("/api/editing/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referenceVideoId: referenceUrl.trim(),
          referenceVideoType: null,
          campaignId: null,
          notes: notes.trim() || null,
          storagePaths: assets.map((a) => a.storagePath),
          autoEdit,
          clientKey: editSubmitKeyRef.current,
        }),
      });
      if (!res.ok) {
        const body = await safeJson<{ error?: string }>(res);
        setError(body?.error ?? "That request couldn't be sent.");
        return;
      }
      setAssets([]);
      setNotes("");
      setReferenceUrl("");
      toast.success("Your material is with the editors.");
      editSubmitKeyRef.current = null;
      onSent();
    } catch {
      setError("Couldn't reach the editing marketplace. Try again.");
    } finally {
      setSubmitting(false);
    }
  }, [assets, autoEdit, hasReferenceVideo, notes, onSent, referenceUrl, submitting, toast]);

  return (
    <div className="space-y-4" data-testid="auto-edit-single-form">
      <div className="space-y-1.5">
        <label className="block text-control font-medium text-themed-muted">
          Reference video link
        </label>
        <input
          type="url"
          value={referenceUrl}
          onChange={(e) => setReferenceUrl(e.target.value)}
          placeholder="https://…"
          className="w-full rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
          data-testid="auto-edit-reference-url"
        />
        <p className="text-control text-themed-dim">
          What the editors should aim for: a trend, a past post, anything
          with a URL.
        </p>
      </div>

      <ComposerAssetsStep
        gate={gate}
        hasReferenceVideo={hasReferenceVideo}
        assets={assets}
        autoEdit={autoEdit}
        notes={notes}
        uploading={uploading}
        error={error}
        onPickFiles={handlePickFiles}
        onRemove={handleRemoveAsset}
        onToggleAutoEdit={setAutoEdit}
        onNotesChange={setNotes}
        noReferenceDetail="Paste a reference video link above, then come back here to add material."
      />

      <Button
        size="sm"
        onClick={handleSubmit}
        isLoading={submitting}
        disabled={submitting || !autoEdit || assets.length === 0 || !hasReferenceVideo}
        data-testid="auto-edit-single-submit"
      >
        Send to editors
      </Button>
    </div>
  );
}

interface BulkGroup {
  readonly key: string;
  description: string;
  /**
   * THIS video's reference link. Blank means "use the batch default above" —
   * the absence IS the default, matching the wire contract
   * (`itemSchema.referenceVideoId` in the batch-plan route), so a creator who
   * cuts ten clips from one reference still types it once.
   */
  referenceUrl: string;
  assets: StagedIngredient[];
  uploading: boolean;
  /** Set when the last submit reported THIS group failed to plan. Cleared on
   *  any further edit — see `onChange` in `BulkSendForm`. */
  submitError?: string;
}

function BulkTray({
  group,
  index,
  onChange,
  onRemove,
  removable,
  batchReference,
}: {
  group: BulkGroup;
  index: number;
  onChange: (next: BulkGroup) => void;
  onRemove: () => void;
  removable: boolean;
  /** The batch-level link this tray falls back to, already trimmed. */
  batchReference: string;
}) {
  const inputId = useId();
  const refInputId = useId();
  const [error, setError] = useState<string | null>(null);
  const own = group.referenceUrl.trim();
  // The SAME rule the route applies (`resolveItemReference`), and the SAME
  // validator both sides already share — not a second, looser preview rule.
  const resolved = own || batchReference;
  const usingBatchDefault = own.length === 0 && batchReference.length > 0;
  // Only worth saying once the tray actually holds material: an empty tray is
  // not being submitted, so it is not missing anything yet.
  const needsReference = group.assets.length > 0 && !isValidReferenceUrl(resolved);

  const handlePick = useCallback(
    async (files: FileList) => {
      setError(null);
      onChange({ ...group, uploading: true });
      // Advisory totals of {0,0} — this file is not yet one request, it is
      // material being filed under one of several videos (the organiser's
      // door, lib/editor/ingredient-upload-client.ts's advisoryTotals note).
      const res = await stageIngredientFiles(files, group.assets, {
        max: MAX_INGREDIENTS_PER_REQUEST,
        advisoryTotals: { count: 0, bytes: 0 },
        onStaged: (staged) => onChange({ ...group, assets: staged, uploading: true }),
      });
      setError(res.error);
      onChange({ ...group, assets: res.staged, uploading: false });
    },
    [group, onChange],
  );

  const handleRemoveAsset = useCallback(
    (storagePath: string) => {
      onChange({ ...group, assets: group.assets.filter((a) => a.storagePath !== storagePath) });
      void discardStagedIngredients([storagePath]);
    },
    [group, onChange],
  );

  return (
    <div className="rounded-xl border border-themed p-4" data-testid="auto-edit-bulk-group">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-control font-medium text-themed-muted">
          Video {index + 1}
        </label>
        {removable && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove video ${index + 1}`}
            className="rounded-md p-1 text-themed-dim hover:bg-black/5 hover:text-themed dark:hover:bg-white/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <input
        id={inputId}
        type="text"
        value={group.description}
        onChange={(e) => onChange({ ...group, description: e.target.value })}
        placeholder="Caption for this video (optional)"
        className="mt-2 w-full rounded-lg border border-themed bg-black/5 px-3 py-2 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
      />

      <label htmlFor={refInputId} className="mt-2 block text-xs text-themed-muted">
        Reference video link for this video
      </label>
      <input
        id={refInputId}
        type="url"
        value={group.referenceUrl}
        onChange={(e) => onChange({ ...group, referenceUrl: e.target.value })}
        placeholder={
          batchReference ? "https://… (leave empty to use the batch default)" : "https://…"
        }
        className="mt-1 w-full rounded-lg border border-themed bg-black/5 px-3 py-2 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
        data-testid={`auto-edit-bulk-group-reference-${index}`}
      />
      {needsReference ? (
        <p
          className="mt-1 text-xs text-[var(--color-danger)]"
          data-testid={`auto-edit-bulk-group-reference-missing-${index}`}
        >
          This video has no reference link an editor can open. Paste one here,
          or set the batch default above.
        </p>
      ) : usingBatchDefault ? (
        <p className="mt-1 text-xs text-themed-dim">Using the batch default.</p>
      ) : null}

      {group.assets.length > 0 && (
        <ul className="mt-2 space-y-1">
          {group.assets.map((a) => (
            <li
              key={a.storagePath}
              className="flex items-center justify-between gap-2 text-xs text-themed-muted"
            >
              <span className="truncate">{a.filename}</span>
              <button
                type="button"
                onClick={() => handleRemoveAsset(a.storagePath)}
                aria-label={`Remove ${a.filename}`}
                className="shrink-0 text-themed-dim hover:text-themed"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {group.uploading ? (
        <div className="mt-2 flex items-center gap-2 text-xs text-themed-muted">
          <RippleLoader variant="inline" hideLabel color="current" label="Uploading" size={12} />
          Uploading…
        </div>
      ) : (
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-[var(--link)] hover:text-[var(--color-primary-hover)]">
          <Plus className="h-3.5 w-3.5" />
          Add clips, photos or sound
          <input
            type="file"
            multiple
            accept={INGREDIENT_ACCEPT_ATTRIBUTE}
            className="hidden"
            data-testid={`auto-edit-bulk-file-input-${index}`}
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) void handlePick(files);
              e.target.value = "";
            }}
          />
        </label>
      )}
      {error && <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>}
      {group.submitError && (
        <p
          className="mt-1 text-xs text-[var(--color-danger)]"
          data-testid="auto-edit-bulk-group-error"
        >
          {group.submitError}
        </p>
      )}
    </div>
  );
}

function newGroup(): BulkGroup {
  return {
    key: crypto.randomUUID(),
    description: "",
    referenceUrl: "",
    assets: [],
    uploading: false,
  };
}

function BulkSendForm({ onSent }: { onSent: () => void }) {
  const toast = useToast();
  const [referenceUrl, setReferenceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [groups, setGroups] = useState<BulkGroup[]>([newGroup(), newGroup()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The next action a plan/trial refusal earns, decided by the SHARED handler
   * (`lib/plan/refusal-action.ts`). `POST /api/posts/batch-plan` answers a
   * trial-gate refusal with `{ error, upgradeRequired: true }`; before this,
   * that arrived as a red sentence with nowhere to go.
   */
  const [refusalAction, setRefusalAction] =
    useState<PlanRefusalAction | null>(null);

  const readyGroups = groups.filter((g) => g.assets.length > 0);
  const batchReference = referenceUrl.trim();
  /**
   * ⛳ THE GATE IS PER VIDEO NOW, NOT PER BATCH (owner, 2026-08-16).
   *
   * It used to be `isValidReferenceUrl(referenceUrl)` — one link for everyone.
   * The rule is now "every video being sent resolves to one, its own or the
   * batch default", which is the SAME rule the route enforces
   * (`resolveItemReference` + the `NO_REFERENCE_VIDEO` refusal). A batch with
   * no default at all is fine as long as each tray carries its own.
   */
  const canSubmit =
    readyGroups.length > 0 &&
    readyGroups.every((g) =>
      isValidReferenceUrl(g.referenceUrl.trim() || batchReference),
    ) &&
    !groups.some((g) => g.uploading);

  const handleSubmit = useCallback(async () => {
    if (submitting || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    setRefusalAction(null);
    try {
      const res = await fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Sent only when set: the batch default is now optional, and the
          // route's schema refuses a blank string outright.
          ...(batchReference ? { referenceVideoId: batchReference } : {}),
          notes: notes.trim() || undefined,
          items: readyGroups.map((g) => ({
            ref: g.key,
            description: g.description || undefined,
            // Sent only when THIS video overrode the batch, so a batch where
            // nobody overrode anything is byte-for-byte the old payload.
            ...(g.referenceUrl.trim()
              ? { referenceVideoId: g.referenceUrl.trim() }
              : {}),
            // 09:00 local today, matching the planner's own shell default —
            // this is a videoless shell created purely to carry the edit
            // request; the creator schedules it for real once the cut lands.
            scheduledAt: new Date(new Date().setHours(9, 0, 0, 0)).toISOString(),
            autoEdit: true,
            assetPaths: g.assets.map((a) => a.storagePath),
          })),
        }),
      });
      const body = await safeJson<{
        outcomes?: BatchOutcome[];
        error?: unknown;
        missingReferenceRefs?: string[];
      }>(res);
      if (!res.ok) {
        const msg =
          typeof body?.error === "string"
            ? body.error
            : "That batch couldn't be sent.";
        setError(msg);
        setRefusalAction(planRefusalAction(body));
        // The route names the videos it refused by THEIR ref, so mark exactly
        // those trays rather than making the creator hunt for them. Reachable
        // even though the button gates on the same rule: the trays can change
        // between the click and the answer.
        const missing = new Set(body?.missingReferenceRefs ?? []);
        if (missing.size > 0) {
          setGroups((prev) =>
            prev.map((g) =>
              missing.has(g.key)
                ? { ...g, submitError: "This video needs a reference link." }
                : g,
            ),
          );
        }
        return;
      }
      setRefusalAction(null);

      const outcomes = Array.isArray(body?.outcomes) ? body.outcomes : null;
      if (outcomes === null) {
        // Trust the server's numbers, not the client's intent — and absent
        // numbers are not zero. Nothing here is cleared on a guess.
        setError(
          "Sent, but the server didn't report which videos went through. Nothing here was cleared — check the deliveries list, then retry what's missing.",
        );
        return;
      }

      const byRef = new Map(outcomes.map((o) => [o.ref, o]));
      // Every group actually SENT gets an accounted-for outcome — synthesize a
      // failure for one the server's array omitted, so a truncated/malformed
      // response can never read as success for that item.
      const accounted: BatchOutcome[] = readyGroups.map((g) => {
        const found = byRef.get(g.key);
        if (found) return found;
        return {
          ref: g.key,
          status: "failed",
          phase: "plan",
          code: "UNKNOWN_COMMIT",
          message:
            "The server didn't report on this one. It may or may not have gone through — check the deliveries list before retrying.",
        };
      });
      const summary = summarizeBatch(accounted);

      if (summary.failed === 0 && summary.editsFailed === 0) {
        toast.success(batchSummaryLine(summary));
        setGroups([newGroup(), newGroup()]);
        setNotes("");
        setReferenceUrl("");
        // ⚠️ ONLY HERE. `onSent`'s own contract is "called after a send
        // SUCCEEDS" (see the prop doc), and the parent (`AutoEditPageView`)
        // acts on that by switching away from this tab — which would unmount
        // this form and discard the survivors' storagePaths this branch just
        // worked to keep, on the very call that reported they still need a
        // retry. A partial or total failure must leave the creator looking
        // at exactly what still needs fixing, not get navigated away from it.
        onSent();
      } else {
        const parts = [batchSummaryLine(summary)];
        if (summary.editsFailed > 0) {
          parts.push(
            summary.editsFailed === 1
              ? "Retry it from the planner row."
              : "Retry those from the planner row.",
          );
        }
        if (summary.failed > 0) {
          parts.push("The rest are still below — fix and retry.");
        }
        toast.warning(parts.join(" "));
        // Drop only the groups that actually committed. Everything else —
        // a genuine failure, or a tray that was never submitted at all —
        // survives with its uploaded storagePaths intact, so retrying costs
        // nothing.
        setGroups((prev) => {
          const remaining = prev.reduce<BulkGroup[]>((acc, g) => {
            const outcome = accounted.find((o) => o.ref === g.key);
            if (!outcome) {
              acc.push(g);
              return acc;
            }
            if (outcome.status === "planned") return acc;
            acc.push({ ...g, submitError: outcome.message });
            return acc;
          }, []);
          return remaining.length > 0 ? remaining : [newGroup(), newGroup()];
        });
      }
    } catch {
      setError("Couldn't reach the editing marketplace. Try again.");
    } finally {
      setSubmitting(false);
    }
  }, [batchReference, canSubmit, notes, onSent, readyGroups, submitting, toast]);

  return (
    <div className="space-y-4" data-testid="auto-edit-bulk-form">
      <div className="space-y-1.5">
        <label className="block text-control font-medium text-themed-muted">
          Reference video link (default for every video)
        </label>
        <input
          type="url"
          value={referenceUrl}
          onChange={(e) => setReferenceUrl(e.target.value)}
          placeholder="https://…"
          className="w-full rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
          data-testid="auto-edit-bulk-reference-url"
        />
        <p className="text-control text-themed-dim">
          Every video below uses this unless you give it its own link. Cutting
          from one reference? Type it once here.
        </p>
      </div>

      <div className="space-y-1.5">
        <label className="block text-control font-medium text-themed-muted">
          Notes for the editors (applies to the whole batch)
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="What are you going for across these videos?"
          className="w-full resize-y rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
        />
      </div>

      <div className="space-y-3">
        {groups.map((g, i) => (
          <BulkTray
            key={g.key}
            group={g}
            index={i}
            removable={groups.length > 1}
            batchReference={batchReference}
            onChange={(next) =>
              setGroups((prev) =>
                prev.map((p) =>
                  p.key === g.key ? { ...next, submitError: undefined } : p,
                ),
              )
            }
            onRemove={() => setGroups((prev) => prev.filter((p) => p.key !== g.key))}
          />
        ))}
      </div>

      <Button
        size="sm"
        variant="secondary"
        onClick={() => setGroups((prev) => [...prev, newGroup()])}
        data-testid="auto-edit-add-video"
      >
        <Plus className="mr-1.5 h-3.5 w-3.5" />
        Add another video
      </Button>

      {/* A refusal that names a route gets the SHARED panel — the same one the
          composer and its assets step render, so "upgrade" means the same
          destination everywhere. Everything else keeps the plain red line. */}
      {error && refusalAction ? (
        <PlanRefusalNotice
          testId="auto-edit-bulk-refusal"
          title={error}
          action={refusalAction}
        />
      ) : error ? (
        <p className="text-xs text-[var(--color-danger)]">{error}</p>
      ) : null}

      <div>
        <Button
          size="sm"
          onClick={handleSubmit}
          isLoading={submitting}
          disabled={submitting || !canSubmit}
          data-testid="auto-edit-bulk-submit"
        >
          Send {readyGroups.length || ""} video{readyGroups.length === 1 ? "" : "s"} to editors
        </Button>
      </div>
    </div>
  );
}

export function AutoEditSendForms({ gate, onSent }: AutoEditSendFormsProps) {
  const [mode, setMode] = useState<Mode>("single");

  return (
    <div data-testid="auto-edit-send-forms">
      <div className="mb-4 inline-flex rounded-xl border border-themed p-1">
        {(["single", "bulk"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            data-testid={`auto-edit-mode-${m}`}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === m
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            {m === "single" ? "One video" : "Bulk"}
          </button>
        ))}
      </div>

      {mode === "single" ? (
        <SingleSendForm gate={gate} onSent={onSent} />
      ) : (
        <BulkSendForm onSent={onSent} />
      )}
    </div>
  );
}

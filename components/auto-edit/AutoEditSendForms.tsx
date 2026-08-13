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
import { useCallback, useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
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
import { isValidReferenceUrl } from "@/lib/planner/batch-plan";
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
  assets: StagedIngredient[];
  uploading: boolean;
}

function BulkTray({
  group,
  index,
  onChange,
  onRemove,
  removable,
}: {
  group: BulkGroup;
  index: number;
  onChange: (next: BulkGroup) => void;
  onRemove: () => void;
  removable: boolean;
}) {
  const inputId = useId();
  const [error, setError] = useState<string | null>(null);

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
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) void handlePick(files);
              e.target.value = "";
            }}
          />
        </label>
      )}
      {error && <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>}
    </div>
  );
}

function newGroup(): BulkGroup {
  return { key: crypto.randomUUID(), description: "", assets: [], uploading: false };
}

function BulkSendForm({ onSent }: { onSent: () => void }) {
  const toast = useToast();
  const [referenceUrl, setReferenceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [groups, setGroups] = useState<BulkGroup[]>([newGroup(), newGroup()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readyGroups = groups.filter((g) => g.assets.length > 0);
  const hasReferenceVideo = isValidReferenceUrl(referenceUrl);
  const canSubmit =
    hasReferenceVideo && readyGroups.length > 0 && !groups.some((g) => g.uploading);

  const handleSubmit = useCallback(async () => {
    if (submitting || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referenceVideoId: referenceUrl.trim(),
          notes: notes.trim() || undefined,
          items: readyGroups.map((g, i) => ({
            ref: g.key,
            description: g.description || undefined,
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
        outcomes?: Array<{ status: string; editFailure?: string }>;
        error?: unknown;
        planned?: number;
        failed?: number;
      }>(res);
      if (!res.ok) {
        const msg =
          typeof body?.error === "string"
            ? body.error
            : "That batch couldn't be sent.";
        setError(msg);
        return;
      }
      const editFailures = (body?.outcomes ?? []).filter((o) => o.editFailure).length;
      if (editFailures > 0) {
        toast.warning(
          `${(body?.planned ?? 0) - editFailures} of ${readyGroups.length} videos went to the editors. ${editFailures} planned but couldn't be sent: retry from the planner row.`,
        );
      } else {
        toast.success(`${readyGroups.length} video${readyGroups.length === 1 ? "" : "s"} sent to the editors.`);
      }
      setGroups([newGroup(), newGroup()]);
      setNotes("");
      setReferenceUrl("");
      onSent();
    } catch {
      setError("Couldn't reach the editing marketplace. Try again.");
    } finally {
      setSubmitting(false);
    }
  }, [canSubmit, notes, onSent, readyGroups, referenceUrl, submitting, toast]);

  return (
    <div className="space-y-4" data-testid="auto-edit-bulk-form">
      <div className="space-y-1.5">
        <label className="block text-control font-medium text-themed-muted">
          Reference video link (applies to the whole batch)
        </label>
        <input
          type="url"
          value={referenceUrl}
          onChange={(e) => setReferenceUrl(e.target.value)}
          placeholder="https://…"
          className="w-full rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim dark:bg-white/5"
          data-testid="auto-edit-bulk-reference-url"
        />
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
            onChange={(next) =>
              setGroups((prev) => prev.map((p) => (p.key === g.key ? next : p)))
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

      {error && <p className="text-xs text-[var(--color-danger)]">{error}</p>}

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

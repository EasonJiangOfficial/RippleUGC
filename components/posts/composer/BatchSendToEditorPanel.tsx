"use client";

/**
 * BatchSendToEditorPanel — "many at once", on the two surfaces that only ever
 * had "one at a time".
 *
 * Owner, 2026-08-20: *"on the editing page sending a new video should have 2
 * options, single video, or batch, get this from v2, it's already built, also
 * batch video sendign to editor should work too with clip to video matching"*.
 *
 * ── What was already built, and is therefore NOT re-built here ──────────────
 * The clip-to-video matching is `lib/planner/material-groups.ts` (#1400), the
 * screen that drives it is {@link BatchOrganiseScreen} (drag AND a per-row
 * `<select>`, because `dragstart` does not exist on touch), the whole-batch
 * refusal is `lib/planner/batch-handoff.ts` (#1403) and the per-item results
 * screen is {@link BatchResults}. This component owns NO rule: it is board
 * state, one gate call, one run call, and three screens.
 *
 * What it adds is the only thing that was missing — a way to run that board
 * OUTSIDE `NewVideoComposer`. The composer's batch loop is welded to its
 * schedule, campaign and account state; a send from the editing page or the
 * planner slide-out has none of those. The loop is
 * `lib/planner/batch-send-run.ts`.
 *
 * ── TWO RAILS BEHIND ONE PICKER (2026-08-28) ────────────────────────────────
 * This panel shipped with ONE destination — the org's own assigned editor,
 * reached by `PATCH { footageAction: "HAND_OFF" }`, free because the org
 * employs them. Ripple's editor pool is a different RAIL, not a different
 * recipient: it is an `EditRequest`, and `createEditRequest` charges
 * `priceCredits("EDIT", 1)` per video inside the transaction that creates the
 * row. Owner, 2026-08-27: *"it doesnt matter if you have an assigned editor vs
 * not, you as the creator should be able to submit videos to either your
 * assigned editor or to Ripple editors"*, then 2026-08-28: *"mount it"*.
 *
 * Both rails sit in ONE `<select>`, the same list
 * `SendClipsToEditorButton` builds for a single video. The paid pool rail
 * creates all source posts first, then submits one N-output EditRequest with
 * ordered post and ingredient groups. The named rail keeps its per-post
 * handoff. The pool rail also requires:
 *   · a REQUIRED reference link for the whole batch (Q12.3 — see below);
 *   · the total, on screen before the press, read off `/api/credits/balance`;
 *   · a refusal that names the shortfall, so nothing is half-charged.
 * `poolBatchSendDeps` remains a legacy transport seam for older component
 * tests; production uses the aggregate run in this panel.
 *
 * ⚠️ NO DESTINATION AT ALL RENDERS NOTHING, the same choke point
 * `SendClipsToEditorButton` documents (owner 2026-08-21: *"make sure if theres
 * no editors assigned to creators htey dont see a place to submit clips for
 * videos to be edited across all surfaces"*). The guard is now
 * `resolveSendClipsAccess().allowed` — the server's OR — because a
 * pool-eligible creator with no assignment HAS a destination and previously
 * saw nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Layers, Plus } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { uploadEditAssetFile } from "@/lib/upload/edit-asset-upload";
import { stageIngredientFiles, type StagedIngredient } from "@/lib/editor/ingredient-upload-client";
import { MAX_INGREDIENTS_PER_REQUEST, MONTHLY_EDITING_PAUSED_MESSAGE } from "@/lib/editor/ingredients";
import { OUTPUT_COUNT_WARNING } from "@/lib/editor/output-count-warning";
import {
  canSeeAutoEditingUi,
  RIPPLE_POOL_LABEL,
  RIPPLE_POOL_TARGET,
} from "@/lib/editor/send-clips-copy";
import { credits } from "@/components/credits/use-credit-balance";
import { startCreditTopup } from "@/components/credits/start-topup";
import { paidEditUnits, type EditRequestGateDto } from "@/components/editing/edit-request-dto";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  InspirationPickerPanel,
  type PendingReference,
} from "@/components/posts/InspirationPickerPanel";
import {
  BatchOrganiseScreen,
  stageBatchFiles,
  type StagedBatchFile,
} from "@/components/posts/composer/BatchOrganiseScreen";
import { BatchResults } from "@/components/posts/composer/BatchResults";
import {
  batchHandoffLabel,
  evaluateBatchHandoff,
  retryableHandoffRefs,
  type BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";
import {
  assignMaterial,
  dropMaterial,
  newMaterialVideo,
  removeMaterialVideo,
  videoLabel,
  MAX_MATERIAL_VIDEOS,
  type MaterialVideo,
} from "@/lib/planner/material-groups";
import {
  browserBatchSendDeps,
  runBatchSendToEditor,
  type BatchSendDeps,
  type BatchSendProgress,
} from "@/lib/planner/batch-send-run";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import { EditorNoteField } from "@/components/editing/EditorNoteField";

/** Legacy per-post pool transport retained for injected callers and tests.
 * Production pool sends the entire selected board as one request in `run`.
 * The named-editor rail still uses the per-post batch transport. */
/**
 * Attach a reference the creator picked BEFORE the row existed.
 *
 * The same two routes the single flow's picker uses, replayed against the row
 * the batch just minted — `NewVideoComposer.runPlanItem` does exactly this for
 * the PLAN rail and this is that step, shared rather than written twice.
 * Resolves with a sentence when it failed, `null` when it landed.
 */
export async function attachPendingReference(
  postId: string,
  wanted: PendingReference,
  onAttached?: (reference: { referenceVideoId: string; referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" }) => void,
): Promise<string | null> {
  try {
    const res =
      wanted.kind === "catalogue"
        ? await fetch(`/api/posts/${encodeURIComponent(postId)}/reference-video`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: wanted.type,
              referenceVideoId: wanted.referenceVideoId,
            }),
          })
        : await fetch(
            `/api/posts/${encodeURIComponent(postId)}/reference-video/from-url`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url: wanted.url }),
            },
          );
    if (res.ok) {
      if (onAttached) {
        const attached = await res.json().catch(() => null) as { referenceVideoId?: string; referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" } | null;
        const referenceVideoId = attached?.referenceVideoId ?? (wanted.kind === "catalogue" ? wanted.referenceVideoId : null);
        const referenceVideoType = attached?.referenceVideoType ?? (wanted.kind === "catalogue" ? wanted.type : null);
        if (referenceVideoId && referenceVideoType) onAttached({ referenceVideoId, referenceVideoType });
      }
      return null;
    }
    const body = (await res.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    return typeof body?.error === "string" && body.error.trim()
      ? body.error
      : "This one was created but its reference did not attach, so it was not sent. Open it in your planner.";
  } catch {
    return "This one was created but its reference did not attach, so it was not sent. Open it in your planner.";
  }
}

export function poolBatchSendDeps(
  uploadAsset: BatchSendDeps["uploadAsset"],
  /**
   * ⛳ THIS VIDEO'S OWN REFERENCE, keyed by the board row. It was ONE link for
   * the whole batch, which the owner rejected on 2026-08-28: *"Each single
   * video should have a reference video"*. `undefined` cannot reach here in
   * practice (the submit is disabled until every sendable card has one), and if
   * it ever did the row is reported rather than silently half-sent.
   */
  referenceFor: (ref: string) => PendingReference | undefined,
): BatchSendDeps {
  return {
    ...browserBatchSendDeps(uploadAsset),
    handOff: async (postId, _editorUserId, ref) => {
      const wanted = referenceFor(ref);
      if (!wanted) {
        return `This one was created but it has no reference video, so it was not sent to ${RIPPLE_POOL_LABEL}. Open it in your planner.`;
      }
      const failed = await attachPendingReference(postId, wanted);
      if (failed) return failed;
      // ⛳ THE ONE REQUEST THAT SPENDS MONEY. The route turns this sentinel
      // into `createEditRequest`; the named rail is a different branch of the
      // same route and costs nothing. Written out rather than delegated to
      // `browserBatchSendDeps.handOff` so the refusal copy names Ripple's
      // editors — "it did not reach your editor" is the wrong sentence for a
      // creator who has none.
      try {
        const res = await fetch(`/api/posts/${encodeURIComponent(postId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            footageAction: "HAND_OFF",
            handOffEditorUserId: RIPPLE_POOL_TARGET,
          }),
        });
        if (res.ok) {
          // "THE ONE REQUEST THAT SPENDS MONEY" (see the comment above) — 4
          // `EDIT` credits per card, charged in `createEditRequest`.
          notifyCreditsChanged();
          return null;
        }
        const body = (await res.json().catch(() => null)) as {
          error?: unknown;
        } | null;
        // The server's own words — a 402 names the shortfall, a 403 names the
        // plan. Replacing them with one generic sentence is how a creator ends
        // up unable to tell "top up" from "upgrade".
        return typeof body?.error === "string" && body.error.trim()
          ? body.error
          : `This one was created but it did not reach ${RIPPLE_POOL_LABEL}. Send it from the video.`;
      } catch {
        return `This one was created but it did not reach ${RIPPLE_POOL_LABEL}. Send it from the video.`;
      }
    },
  };
}

export interface BatchSendToEditorPanelProps {
  /** The post's `campaign.brandId`, for the org-scoped access answer. */
  readonly brandId?: string | null;
  /** The batch reached the editor (whole or in part) — refresh the queue. */
  readonly onSent: () => void;
  /** Leave the batch and go back to the single-video form. */
  readonly onCancel: () => void;
  /**
   * The transport seam, and the ONLY one. Production leaves it undefined and
   * gets {@link browserBatchSendDeps}; the visual harness and the tests replace
   * it whole. Same shape `BatchPlanPanel` exposes for `BatchRunDeps`, and for
   * the same reason: the states worth looking at are the ones a real network
   * cannot be asked to produce on demand.
   */
  readonly deps?: BatchSendDeps;
  /**
   * The creator's edit gate. Undefined means the panel fetches
   * `GET /api/editing/requests` itself (pool sends only); the visual harness
   * passes one so the in-limit and over-limit states render without a server.
   */
  readonly gate?: EditRequestGateDto | null;
}

export function BatchSendToEditorPanel({
  brandId,
  onSent,
  onCancel,
  deps,
  gate: gateProp,
}: BatchSendToEditorPanelProps) {
  const access = useSendClipsAccess(brandId);

  const [material, setMaterial] = useState<readonly StagedBatchFile[]>([]);
  // ONE empty video to start: an organiser with no target is a tray with
  // nowhere to drop, and "+ Add another video" is the same one press either way.
  const [videos, setVideos] = useState<readonly MaterialVideo[]>(() => [
    newMaterialVideo([]),
  ]);
  /**
   * ⚠️ A REF, NOT STATE, AND THAT IS THE BUG THIS COMMENT EXISTS FOR.
   *
   * It was `useState` with the staging done INSIDE the updater. React invokes a
   * state updater twice under StrictMode, so every drop staged its files twice
   * and the tray filled with duplicate rows under duplicate keys — seen
   * rendered: four chosen files became nine. A key counter is not render state
   * (nothing displays it, and it must survive without a re-render), so it is a
   * ref and the staging is a plain effect-free call.
   */
  const nextKey = useRef(1);
  const [editorId, setEditorId] = useState<string | null>(null);
  /**
   * ⛳ ONE REFERENCE PER BOARD CARD, keyed by `MaterialVideo.id`.
   *
   * Held as a {@link PendingReference} rather than attached on the spot: no row
   * exists until the send runs, so there is nothing to attach TO. The replay is
   * {@link attachPendingReference}, inside {@link poolBatchSendDeps}. Same
   * shape, same picker and same replay the composer's batch plan rail uses.
   */
  const [referenceByRef, setReferenceByRef] = useState<
    Readonly<Record<string, PendingReference>>
  >({});
  /** Which card's picker is open, or null. */
  const [pickerForRef, setPickerForRef] = useState<string | null>(null);
  /**
   * ⛳ THE NOTE FOLLOWS THE JOB. On the named rail every card is its own
   * hand-off, so each card carries its own note. On the pool rail the whole
   * board is ONE EditRequest, so it carries ONE note.
   */
  const [notesByRef, setNotesByRef] = useState<Readonly<Record<string, string>>>({});
  const [poolNote, setPoolNote] = useState("");
  const [running, setRunning] = useState(false);
  const poolPostIds = useRef<Record<string, string>>({});
  const poolReferences = useRef<Record<string, { referenceVideoId: string; referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" }>>({});
  const poolIngredients = useRef<Record<string, StagedIngredient>>({});
  const poolPostAssets = useRef<Set<string>>(new Set());
  const poolSubmitKey = useRef<string | null>(null);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [progress, setProgress] = useState<BatchSendProgress | null>(null);
  const [outcomes, setOutcomes] = useState<readonly BatchHandoffOutcome[] | null>(
    null,
  );

  /**
   * Every destination this creator has, in the order the picker shows them:
   * their assigned editors first (the org rail, free), Ripple's pool last
   * (ours, charged). The SAME list `SendClipsToEditorButton` builds for one
   * video, built the same way, so the two surfaces cannot offer different
   * destinations. `access.poolEligible` is the SERVER's plan answer and is
   * never re-derived here.
   */
  const destinations: ReadonlyArray<{ id: string; label: string }> = useMemo(
    () => [
      ...access.editors.map((e) => ({
        id: e.userId,
        label: e.name ?? "Your editor",
      })),
      ...(access.poolEligible
        ? [{ id: RIPPLE_POOL_TARGET, label: RIPPLE_POOL_LABEL }]
        : []),
    ],
    [access.editors, access.poolEligible],
  );
  /**
   * Derived, never synced into state — a late-arriving access payload must not
   * leave a stale id selected. Falls back to the server's default editor, then
   * to the first destination, which for a pool-only creator IS the pool.
   */
  const chosenEditor =
    editorId && destinations.some((d) => d.id === editorId)
      ? editorId
      : (access.defaultEditorUserId ?? destinations[0]?.id ?? null);
  const toPool = chosenEditor === RIPPLE_POOL_TARGET;

  // ═══ THE MONEY: ONLY VIDEOS PAST THE MONTH'S INCLUDED EDITS COST ═══════════
  // Editing is included in Pro and Max (owner, 2026-10-23), so a batch inside
  // the allowance shows NO figure at all. Every number comes off the gate: the
  // price per edit, the balance and `monthlyEditsRemaining`. An absent or
  // unreachable gate prices at zero and blocks nothing; the server's
  // MONTHLY_EDIT_LIMIT 402 stays the authority.
  const [fetchedGate, setFetchedGate] = useState<EditRequestGateDto | null>(null);
  useEffect(() => {
    if (gateProp !== undefined || !toPool) return;
    let live = true;
    void fetch("/api/editing/requests", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { gate?: EditRequestGateDto } | null) => {
        if (live && body?.gate) setFetchedGate(body.gate);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [gateProp, toPool]);
  const gate = gateProp !== undefined ? gateProp : fetchedGate;
  const [buyError, setBuyError] = useState<string | null>(null);
  /**
   * ⛳ ONLY VIDEOS WITH CLIPS ARE SENT, so only they count. An empty card comes
   * back `handoffSkipped` and never reaches `createEditRequest`.
   */
  const sendableCount = videos.filter((v) => v.materialPaths.length > 0).length;
  const ingredientCount = videos.reduce((count, video) => count + video.materialPaths.length, 0);
  const paidUnits = toPool && gate?.creditMetered ? paidEditUnits(gate, sendableCount) : 0;
  const totalCredits = paidUnits * (gate?.requiredCredits ?? 0);
  const balanceCredits = gate?.balanceCredits ?? 0;
  const shortfallCredits = Math.max(0, totalCredits - balanceCredits);
  const poorForBatch = totalCredits > 0 && shortfallCredits > 0;
  /**
   * ⛳ EVERY CARD THAT WILL BE SENT NEEDS ITS OWN. An empty card is skipped by
   * the run and never reaches `createEditRequest`, so demanding a reference on
   * it would refuse a batch over a video nobody is paying for.
   */
  const referenceGaps = videos.filter(
    (v) => v.materialPaths.length > 0 && !referenceByRef[v.id],
  );
  const referenceReady = referenceGaps.length === 0;

  /**
   * ⛳ THE GATE IS NULL WHILE THE ACCESS FETCH IS IN FLIGHT — fail closed.
   * `evaluateBatchHandoff` turns that into `GATE_UNKNOWN` with a sentence,
   * rather than a permissive control that 403s on press.
   */
  const offer = useMemo(
    () =>
      evaluateBatchHandoff(
        access.status === "loading"
          ? null
          : {
              allowed: access.allowed,
              remainingPostsToday: access.remainingPostsToday,
            },
        videos,
        material,
      ),
    [access, videos, material],
  );

  const addFiles = useCallback((files: readonly File[]) => {
    const { staged } = stageBatchFiles(files, nextKey.current);
    nextKey.current += files.length;
    setMaterial((cur) => [...cur, ...staged]);
  }, []);

  const removeFile = useCallback((storagePath: string) => {
    setMaterial((cur) => cur.filter((m) => m.storagePath !== storagePath));
    setVideos((cur) => dropMaterial(cur, storagePath));
  }, []);

  const run = useCallback(
    async (only?: readonly string[]) => {
      if (running || !referenceReady) return;
      setRunning(true);
      setProgress(null);
      setPoolError(null);
      try {
        if (toPool && !deps) {
          // Keep the paid request whole. Each card retains its original planner
          // row; no debit occurs until every row, reference, and file is ready.
          const selected = videos.filter((v) => v.materialPaths.length > 0);
          const firstReference: { current: { referenceVideoId: string; referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" } | null } = { current: null };
          const byPath = new Map(material.map((m) => [m.storagePath, m]));
          const transport = browserBatchSendDeps((postId, file) => uploadEditAssetFile(postId, file));
          for (const video of selected) {
            let postId = poolPostIds.current[video.id];
            if (!postId) {
              setProgress({ ref: video.id, phase: "row" });
              postId = await transport.createDraft();
              poolPostIds.current[video.id] = postId;
            }
            const reference = referenceByRef[video.id];
            if (!reference) throw new Error("Every video needs a reference before sending.");
            if (!poolReferences.current[video.id]) {
              const referenceFailure = await attachPendingReference(postId, reference, (resolved) => {
                poolReferences.current[video.id] = resolved;
              });
              if (referenceFailure) throw new Error(referenceFailure);
            }
            if (video.id === selected[0].id) firstReference.current = poolReferences.current[video.id] ?? null;
            for (const path of video.materialPaths) {
              const staged = byPath.get(path);
              if (!staged) throw new Error("A clip is missing from the batch. Add it again.");
              if (!poolIngredients.current[path]) {
                setProgress({ ref: video.id, phase: "upload" });
                if (!poolPostAssets.current.has(path)) {
                  await transport.uploadAsset(postId, staged.file);
                  poolPostAssets.current.add(path);
                }
                const uploaded = await stageIngredientFiles([staged.file], [], { advisoryTotals: { count: 0, bytes: 0 } });
                if (uploaded.error || !uploaded.staged[0]) throw new Error(uploaded.error ?? "A clip did not upload.");
                poolIngredients.current[path] = uploaded.staged[0];
              }
            }
          }
          const storagePaths = selected.flatMap((v) => v.materialPaths.map((path) => poolIngredients.current[path].storagePath));
          if (!poolSubmitKey.current) poolSubmitKey.current = crypto.randomUUID();
          const first = referenceByRef[selected[0].id];
          if (!firstReference.current) throw new Error("The first video's reference could not be confirmed. Retry the batch.");
          setProgress({ ref: selected[0].id, phase: "handoff" });
          const response = await fetch("/api/editing/requests", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              referenceVideoId: firstReference.current.referenceVideoId,
              referenceVideoType: firstReference.current.referenceVideoType,
              referenceVideoSnapshot: first.snapshot,
              storagePaths,
              scheduledPostId: poolPostIds.current[selected[0].id],
              plannedPostIds: selected.map((v) => poolPostIds.current[v.id]),
              ingredientGroups: selected.map((v) => v.materialPaths.map((path) => poolIngredients.current[path].storagePath)),
              videoCount: selected.length,
              autoEdit: true,
              ...(poolNote.trim() ? { notes: poolNote.trim() } : {}),
              clientKey: poolSubmitKey.current,
            }),
          });
          if (!response.ok) {
            const body = await response.json().catch(() => null) as { error?: string } | null;
            // Intake discards staged ingredient objects on a definite refusal.
            // Keep them on a 5xx, whose commit state is uncertain, so a replay
            // sends the same key and exact body to the idempotency lookup.
            if (response.status < 500) poolIngredients.current = {};
            throw new Error(body?.error || "The batch could not be sent. Retry the same batch.");
          }
          notifyCreditsChanged();
          setOutcomes(selected.map((v) => ({ ref: v.id, status: "created" as const, postId: poolPostIds.current[v.id] })));
          onSent();
          return;
        }
        const results = await runBatchSendToEditor({
          videos,
          material,
          editorUserId: chosenEditor,
          notes: toPool ? undefined : notesByRef,
          only,
          deps:
            deps ??
            (toPool
              ? poolBatchSendDeps(
                  (postId, file) => uploadEditAssetFile(postId, file),
                  (ref) => referenceByRef[ref],
                )
              : {
                  ...browserBatchSendDeps((postId, file) => uploadEditAssetFile(postId, file)),
                  handOff: async (postId, editorUserId, ref, note) => {
                    const wanted = referenceByRef[ref];
                    if (!wanted) return "Pick a reference video before sending this video to an editor.";
                    const failed = await attachPendingReference(postId, wanted);
                    if (failed) return failed;
                    return browserBatchSendDeps((id, file) => uploadEditAssetFile(id, file))
                      .handOff(postId, editorUserId, ref, note);
                  },
                }),
          onProgress: setProgress,
        });
        // A retry re-runs ONLY the retryable failures, so its results REPLACE
        // those rows and leave every already-created row alone. Concatenating
        // would list video 3 twice.
        setOutcomes((prev) => {
          if (!prev) return results;
          const replaced = new Map(results.map((o) => [o.ref, o]));
          return prev.map((o) => replaced.get(o.ref) ?? o);
        });
        onSent();
      } catch (error) {
        setPoolError(error instanceof Error ? error.message : "The batch could not be sent. Retry the same batch.");
      } finally {
        setRunning(false);
        setProgress(null);
      }
    },
    [running, referenceReady, videos, material, chosenEditor, onSent, deps, toPool, referenceByRef, notesByRef, poolNote],
  );

  // ── Screen ③: what happened to each one ───────────────────────────────────
  if (outcomes) {
    const labels = Object.fromEntries(
      videos.map((v, i) => [v.id, videoLabel(v, i)]),
    );
    return (
      <section className="mt-6" data-testid="batch-send-results">
        <BatchResults
          outcomes={outcomes}
          labels={labels}
          destinationName={toPool ? RIPPLE_POOL_LABEL : access.editorName}
          handsOff
          retrying={running}
          onRetry={() => void run(retryableHandoffRefs(outcomes))}
          onDone={onCancel}
        />
      </section>
    );
  }

  // ── Screen ②: the run ─────────────────────────────────────────────────────
  if (running) {
    const label = progress
      ? labelFor(videos, progress.ref)
      : "your first video";
    return (
      <section
        className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-6 text-center"
        data-testid="batch-send-running"
      >
        <RippleLoader className="mx-auto" />
        <p className="mt-3 text-body-sm text-themed">
          {progress?.phase === "upload" && progress.totalFiles
            ? `Uploading ${label}: file ${progress.file} of ${progress.totalFiles}`
            : progress?.phase === "handoff"
              ? `Sending ${label} to your editor`
              : `Creating ${label}`}
        </p>
        <p className="mt-1 text-caption text-themed-muted">
          Keep this page open until it finishes.
        </p>
      </section>
    );
  }

  // ── Screen ①: the organiser ───────────────────────────────────────────────
  const videoCount = videos.length;
  /**
   * ⛳ NOT `material.length === 0` — SEEN RENDERED, AND IT MATTERED.
   *
   * With four files in the tray and none of them yet dropped into a video, the
   * submit was live and read "Send 1 video to Maya". Pressing it would have
   * minted one empty planner row and handed the editor nothing, because every
   * item would be `handoffSkipped`. That outcome is legitimate on the PLAN
   * path — planning is what you do before you film, which is why
   * `batch-handoff.ts` deliberately stopped refusing an empty video — but this
   * panel is the SEND surface, reached from "send a new video to your editor",
   * and a send that sends nothing is not a batch, it is a mis-click.
   *
   * It stays a DISABLED control with a visible sentence, never a hidden one:
   * the creator has an editor and can fix this from where they stand.
   */
  const nothingAssigned = !videos.some((v) => v.materialPaths.length > 0);
  // Ripple's editors only: an admin paused editing (monthly limit 0). An
  // assigned editor is the creator's own, so it is not paused.
  const poolPaused = toPool && gate?.editingPaused === true;
  const blocked = poolPaused
    ? MONTHLY_EDITING_PAUSED_MESSAGE
    : offer.offered ? (offer.blocked?.detail ?? null) : offer.detail;
  const canSend =
    !poolPaused &&
    offer.offered &&
    !offer.blocked &&
    !nothingAssigned &&
    referenceReady &&
    (!toPool || ingredientCount <= MAX_INGREDIENTS_PER_REQUEST) &&
    !poorForBatch;

  return (
    <section className="mt-6" data-testid="batch-send-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-body-sm font-medium text-themed">
          <Layers className="h-4 w-4 text-themed-dim" aria-hidden="true" />
          Sort your clips into videos
        </h3>
        {/* ⛳ ONE PICKER, NOT TWO CONTROLS. The pool is an entry in the same
            list as the assigned editors, so the creator never has to work out
            which of two send buttons applies to them — the shape
            `SendClipsToEditorButton` already ships for one video. It appears
            the moment there is a CHOICE: a pool-only creator has exactly one
            destination and is told where the clips go by the button label. */}
        {destinations.length > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="sr-only">Choose where these go</span>
            <select
              value={chosenEditor ?? ""}
              onChange={(e) => setEditorId(e.target.value)}
              data-testid="batch-send-editor-picker"
              className="min-h-8 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed"
            >
              {destinations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {toPool && <p className="mt-2 text-caption text-themed-muted" data-testid="batch-send-output-warning">{OUTPUT_COUNT_WARNING}</p>}
      {/* ⛔ NO EXPLAINER UNDER THE HEADING. Owner, 2026-09-01, on the "several"
          tab: *"theres so much text on this block figure out how to reduce the
          text or elimnate it"*. It read "Drop everything in, then put each clip
          in the video it belongs to. ... one video per card, with only that
          card's clips on it." The organiser below demonstrates the same rule —
          per-video cards with a drop target and a n/8 counter — so the sentence
          was a caption for a picture. The gap closes with it: the organiser now
          sits directly under the header row. */}
      <div className="mt-3">
        <BatchOrganiseScreen
          material={material}
          videos={videos}
          onAdd={addFiles}
          onRemove={removeFile}
          onAssign={(path, videoId) =>
            setVideos((cur) => assignMaterial(cur, path, videoId))
          }
          onNewVideo={() =>
            setVideos((cur) =>
              cur.length >= MAX_MATERIAL_VIDEOS ? cur : [...cur, newMaterialVideo(cur)],
            )
          }
          onRemoveVideo={(id) => {
            setVideos((cur) => removeMaterialVideo(cur, id));
            delete poolReferences.current[id];
            // The card is gone, so its reference is not a pending choice any
            // more. Left behind it would be replayed onto the NEXT card that
            // happened to reuse the id.
            setReferenceByRef(({ [id]: _gone, ...rest }) => rest);
            setNotesByRef(({ [id]: _note, ...rest }) => rest);
          }}
          blocked={blocked}
          /* ⛳ THE REFERENCE, ON THE CARD. Rendered on BOTH rails: a named
             editor is not refused without one, but "cut it like this" is the
             single most useful thing a creator can hand them, and a control
             that only exists on the paid rail is a control they never learn.
             Only the pool rail REQUIRES it. */
          referenceFor={(id) => {
            const picked = referenceByRef[id];
            return picked
              ? { title: picked.snapshot?.title ?? null }
              : null;
          }}
          onPickReference={setPickerForRef}
          onClearReference={(id) =>
            setReferenceByRef(({ [id]: _gone, ...rest }) => {
              delete poolReferences.current[id];
              return rest;
            })
          }
          referenceRequired
          noteFor={toPool ? undefined : (id) => notesByRef[id] ?? ""}
          onNoteChange={
            toPool
              ? undefined
              : (id, text) => setNotesByRef((prev) => ({ ...prev, [id]: text }))
          }
        />
      </div>
      {toPool ? (
        <EditorNoteField
          className="mt-3"
          value={poolNote}
          onChange={setPoolNote}
          // A failed pool send retries under the SAME clientKey, so the body
          // must not change between attempts: the note is locked until the
          // retry settles.
          disabled={poolError !== null}
          testId="batch-send-pool-note"
        />
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="h-auto min-h-9 max-w-full whitespace-normal"
          disabled={!canSend}
          onClick={() => void run()}
          data-testid="batch-send-submit"
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {batchHandoffLabel(
            videoCount,
            toPool ? RIPPLE_POOL_LABEL : access.editorName,
          )}{toPool && paidUnits > 0 && !poorForBatch ? ` · ${credits(totalCredits)}` : ""}
        </Button>
        <button
          type="button"
          onClick={onCancel}
          className="relative min-h-11 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
        >
          Cancel
        </button>
      </div>
      {poolError && <p role="alert" className="mt-2 text-caption text-[var(--color-danger)]">{poolError} <button type="button" className="underline" onClick={() => void run()}>Retry</button></p>}
      {toPool && ingredientCount > MAX_INGREDIENTS_PER_REQUEST && <p className="mt-2 text-caption text-[var(--color-danger)]">One editing job can hold {MAX_INGREDIENTS_PER_REQUEST} source files. Remove {ingredientCount - MAX_INGREDIENTS_PER_REQUEST} to send this batch.</p>}
      {/* ⛔ A FIGURE APPEARS ONLY PAST THE MONTH'S INCLUDED EDITS, and only as
          the submit button's suffix above. Inside the allowance (and on a
          named editor, which is never charged) nothing is printed. No second
          cost line: one home per figure (owner, 2026-10-20) and no helper
          sentences (2026-10-23 ruling). */}
      {/* ⛔ THE MONTHLY_EDIT_LIMIT WALL, REFUSED BEFORE ANYTHING IS CHARGED AND
          AS ONE THING. The debit happens per video inside `createEditRequest`,
          so a batch allowed to run "as far as the balance stretches" would
          take the creator's money for the first few and refuse the rest. The
          send control above is DISABLED, never hidden, and this is the only
          place in the panel with a buy action. */}
      {poorForBatch ? (
        <div className="mt-2" data-testid="batch-send-insufficient">
          <p className="text-caption text-[var(--color-danger)]">
            This month&apos;s edits are used. Buy a credit pack for more.
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="mt-2"
            onClick={() => {
              setBuyError(null);
              void startCreditTopup("create").then((res) => {
                if (!res.ok) setBuyError(res.error);
              });
            }}
            data-testid="batch-send-buy-credits"
          >
            Buy top-up credits
          </Button>
          {buyError ? <p className="mt-1 text-caption text-[var(--color-danger)]">{buyError}</p> : null}
        </div>
      ) : null}
      {!referenceReady && !nothingAssigned ? (
        <p
          className="mt-2 text-caption text-themed-muted"
          data-testid="batch-send-reference-missing"
        >
          {referenceGaps.length === 1
            ? "One video still needs a reference."
            : `${referenceGaps.length} videos still need a reference.`}{" "}
          Each editor needs a video to cut toward.
        </p>
      ) : null}
      {/* VISIBLE TEXT, never a tooltip — the defect this area has shipped
          twice (lib/editor/send-clips-copy.ts). `blocked` already prints inside
          the organiser; this covers the one refusal it cannot know about. */}
      {/* ⚠️ THE REFUSAL SURVIVES, THE PROMPT DOES NOT. Owner, 2026-09-01:
          *"add your clips above, then send them all in one press"* deleted. An
          EMPTY organiser already prints its own instruction ("No videos yet.
          Add one, then drag material into it..."), so that branch was the same
          sentence twice. The other branch is not decoration — it is the ONLY
          visible reason a full-looking screen refuses to send, and
          lib/editor/send-clips-copy.ts records that shipping it as a tooltip
          is a defect this area has already caused twice. */}
      {nothingAssigned && !blocked && material.length > 0 ? (
        <p className="mt-2 text-caption text-themed-muted">
          Put at least one clip in a video. Anything left unassigned is not
          sent.
        </p>
      ) : null}

      {/* ⛳ THE PICKER THE OWNER ASKED FOR BY SHAPE, NOT A SECOND ONE.
          `InspirationPickerPanel` in PICK-ONLY mode: no row exists yet, so it
          reports the choice and the send loop replays it. This is the same
          mount `NewVideoComposer` makes for its batch plan rail. No campaign is
          threaded because a send from this surface has none. */}
      {pickerForRef !== null ? (
        <InspirationPickerPanel
          postId={null}
          open
          onClose={() => setPickerForRef(null)}
          onPicked={() => {}}
          onPickOnly={(picked) => {
            const ref = pickerForRef;
            if (!ref) return;
            delete poolReferences.current[ref];
            setReferenceByRef((prev) => ({ ...prev, [ref]: picked }));
            setPickerForRef(null);
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * The one-line mount: the opener, the panel behind it, and the no-destination
 * guard.
 *
 * ⚠️ THE GUARD IS HERE AND NOT AT THE CALL SITE, deliberately — it is the same
 * choke-point argument `SendClipsToEditorButton` makes. Owner, 2026-08-21:
 * *"make sure if theres no editors assigned to creators htey dont see a place
 * to submit clips for videos to be edited across all surfaces"*. A caller that
 * has to remember `canSeeAutoEditingUi` is a caller that will eventually
 * forget, and the failure mode is invisible: a "Many at once" link that leads
 * to a box a creator can never use.
 *
 * The editing page does NOT use this — it has its own two-card chooser, which
 * is what the owner asked that surface for, and it already sits behind the same
 * guard one level up.
 */
export function BatchSendToEditorEntry({
  brandId,
  onSent,
}: {
  readonly brandId?: string | null;
  readonly onSent: () => void;
}) {
  const access = useSendClipsAccess(brandId);
  const [open, setOpen] = useState(false);

  // A one-tick flicker, not a state.
  if (access.status === "loading") return null;
  // ⛔ DELIBERATELY `hasAssignedEditor`, NOT `access.allowed` — the one
  // surface that did NOT widen on 2026-08-27.
  //
  // The batch rail is `footageAction: "HAND_OFF"` per row, and a hand-off to a
  // NAMED editor is free (the org employs them). Ripple's pool is not free: an
  // `EditRequest` costs 4 credits, charged in `createEditRequest`. Admitting
  // pool-eligible creators here would send N jobs to Ripple's editors for 0
  // credits while the single-post path charges 4 — the exact free-versus-paid
  // asymmetry this repo already shipped once through batch send-to-editors.
  //
  // Batch-to-pool is a real feature (N charges, one quote, one refund path)
  // and it is NOT this change. Until it exists, batch stays the org rail.
  /**
   * ⛳ `allowed`, NOT `hasAssignedEditor` — 2026-08-28, and it is the whole
   * mount. `allowed` is the OR the server resolves (an assignment **or** a
   * pool-eligible plan), and the owner ruled on 2026-08-27 that *"it doesnt
   * matter if you have an assigned editor vs not, you as the creator should be
   * able to submit videos to either your assigned editor or to Ripple
   * editors"*. Reading `hasAssignedEditor` here is what kept a pool-eligible
   * creator from ever seeing this entry, on the two surfaces that mount it.
   */
  if (!canSeeAutoEditingUi(access.allowed, access.autoEditingEnabled))
    return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="batch-send-open"
        className="relative mt-2 inline-flex min-h-11 items-center gap-1.5 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
      >
        <Layers className="h-3.5 w-3.5" aria-hidden="true" />
        Sending several? Send many at once
      </button>
    );
  }

  return (
    <BatchSendToEditorPanel
      brandId={brandId}
      onSent={onSent}
      onCancel={() => setOpen(false)}
    />
  );
}

function labelFor(videos: readonly MaterialVideo[], ref: string): string {
  const index = videos.findIndex((v) => v.id === ref);
  return index < 0 ? "this video" : videoLabel(videos[index], index);
}

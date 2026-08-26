"use client";

/**
 * Visual-verification harness — the single-vs-batch send, on the editing page.
 * See `e2e/visual/README.md`.
 *
 * Fidelity level 3 ("real import + stubbed transport"). Both components are
 * IMPORTED, not copied, so this cannot drift from the shipped UI, and exactly
 * two seams are replaced: `window.fetch`, for the GETs these surfaces make on
 * mount, and `BatchSendDeps`, the panel's own transport prop that production
 * leaves undefined.
 *
 *   `?view=page`  the REAL `EditingQueueView` — the collapsed opener, then its
 *                 two-card chooser, then either flow, all through real clicks.
 *   `?view=batch` the REAL `BatchSendToEditorPanel` on its own, which is the
 *                 only way to park on a mid-run or a results frame.
 *
 * `?run=ok|slow|partial` picks what the batch does, because the frames worth
 * looking at are the ones a real network cannot be asked for on demand: a run
 * mid-upload, and a PARTIAL success, which must never read as a failure.
 * `?editors=2` adds a second assigned editor, the only thing that makes the
 * editor picker appear.
 */
import { useEffect, useMemo, useState } from "react";

import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";
import {
  BatchSendToEditorEntry,
  BatchSendToEditorPanel,
} from "@/components/posts/composer/BatchSendToEditorPanel";
import type { BatchSendDeps } from "@/lib/planner/batch-send-run";

export type HarnessRun = "ok" | "slow" | "partial";
export type HarnessView = "page" | "batch" | "entry";

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

const EDITOR_ONE = { userId: "editor-1", name: "Maya", brandId: null };
const EDITOR_TWO = { userId: "editor-2", name: "Dev", brandId: null };

export function EditingBatchSendHarness({
  view,
  run,
  editors,
}: {
  readonly view: HarnessView;
  readonly run: HarnessRun;
  readonly editors: 1 | 2;
}) {
  const [ready, setReady] = useState(false);

  // The stub has to be in place BEFORE the first render of either surface —
  // hence the gate, rather than mounting them straight away and racing.
  useEffect(() => {
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/creator/editors")) {
        // `sendClips`, `autoEditing` and `remainingPostsToday` are SIBLING
        // keys — the exact shape `GET /api/creator/editors` returns. Flattening
        // them here is how this harness first rendered "No editor assigned yet"
        // against a gate that was fine.
        return json({
          sendClips: {
            allowed: true,
            hasAssignedEditor: true,
            editorName: EDITOR_ONE.name,
            editors: editors === 2 ? [EDITOR_ONE, EDITOR_TWO] : [EDITOR_ONE],
            defaultEditorUserId: EDITOR_ONE.userId,
          },
          autoEditing: { enabled: true },
          remainingPostsToday: null,
        });
      }
      if (url.includes("/api/creator/editing-queue")) {
        // EMPTY on purpose: the send affordance is what this harness is about,
        // and an empty queue is the state a new creator meets first anyway.
        return json({
          rows: [],
          hasAssignedEditor: true,
          editorName: EDITOR_ONE.name,
        });
      }
      return real(input as RequestInfo, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
  }, [editors]);

  const deps = useMemo<BatchSendDeps>(() => {
    let n = 0;
    return {
      createDraft: async () => `post-${++n}`,
      uploadAsset: async () => {
        // HANG. A screenshot of "in flight" has to be of a frame that stays put.
        if (run === "slow") await new Promise(() => {});
      },
      handOff: async (postId) =>
        // One row lands and one is refused — a PARTIAL success, which the
        // results screen must not report as a failed batch.
        run === "partial" && postId === "post-2"
          ? "This one was created but it did not reach your editor. Send it from the video."
          : null,
    };
  }, [run]);

  if (!ready) return null;

  return (
    <div data-testid="editing-batch-send-harness">
      {view === "entry" ? (
        // What the planner slide-out's create form mounts: the collapsed
        // opener, and the same panel behind it.
        <BatchSendToEditorEntry onSent={() => {}} />
      ) : view === "batch" ? (
        <BatchSendToEditorPanel
          deps={deps}
          onSent={() => {}}
          onCancel={() => {}}
        />
      ) : (
        <EditingQueueView />
      )}
    </div>
  );
}

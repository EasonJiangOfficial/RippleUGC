"use client";

/**
 * The editor's side of the editing jobs list.
 *
 * It is a FETCH plus a heading. Every decision about order, badges, tint and
 * plain-time lines belongs to `EditingJobsList` and `lib/editing/jobs-list.ts`,
 * shared with the creator's `/editing`. If this file ever grows a rule about
 * what a state means, that rule is in the wrong place: the two surfaces drifting
 * apart is precisely what the shared component exists to prevent.
 */
import { useCallback, useEffect, useState } from "react";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import type { EditingJobRow } from "@/lib/editing/jobs-list";

/**
 * WHAT THIS EDITOR MAY DO TO THIS ROW, and nothing beyond it.
 *
 * ⚠️ IT MINTS NO STATE. Every control here is one of the four actions
 * `PATCH /api/editor/videos/[id]` already takes, which is also where the real
 * authority lives: `requireEditor` plus the assignment fence plus the pure
 * `planEditorTransition`. This function only decides which of them is worth
 * OFFERING, so a control can never appear on a row the server would refuse.
 *
 *   AWAITING_EDITOR / REVISING -> START     (a revision resets editorState, so
 *                                            "back for changes" starts again)
 *   EDITOR_WORKING             -> PAUSE or RESUME, and FINISH
 *   everything else            -> nothing. DELIVERED is with the creator,
 *                                 IN_USE and EDITOR_FINISHED are over, and
 *                                 READY_TO_SEND never left the creator.
 *
 * ⚠️ PAUSE IS NOT A STATE. It opens and closes an `EditBreak`; the row stays
 * EDITOR_WORKING throughout, which is why `paused` picks between two controls
 * inside that one state rather than being a state of its own.
 */
type JobAction = "START" | "PAUSE" | "RESUME" | "FINISH";

/**
 * Same cadence as the creator `/editing` queue and the planner. A silent
 * refresh — never the loading spinner — so an open job slideout is not
 * torn down every 15 seconds.
 */
export const EDITOR_JOBS_POLL_MS = 15_000;

export function jobActionsFor(
  row: Pick<EditingJobRow, "state" | "paused">,
): JobAction[] {
  switch (row.state) {
    case "AWAITING_EDITOR":
    case "REVISING":
      return ["START"];
    case "EDITOR_WORKING":
      return [row.paused ? "RESUME" : "PAUSE", "FINISH"];
    default:
      return [];
  }
}

const ACTION_LABEL: Record<JobAction, string> = {
  START: "Start editing",
  PAUSE: "Pause",
  RESUME: "Resume",
  FINISH: "Finish",
};

/**
 * FINISH is the one irreversible control here: it stamps the round, stops both
 * clocks and hands the post back to the creator, so it is the one that reads
 * differently. The PATCH body is `{ action: "FINISH" }` with no video id — the
 * route promotes the first confirmed VIDEO already on this round's tray, or
 * stays the Drive path when the tray is empty.
 *
 * ⚠️ IT IS NOT BLUE, AND NOT FILLED. Spec §6 gives a view ONE accent, and this
 * list already spends none on purpose (see the header of EditingJobsList) — a
 * filled blue button on every in-flight row is exactly the spend it refuses.
 * The success tone is the one this list ALREADY carries on the finished badge
 * and the review tint, so the completing control borrows the colour of the
 * thing it produces rather than the colour reserved for something else.
 */
const BUTTON_BASE = [
  "min-h-11 rounded-md px-2.5 text-control font-medium sm:min-h-8",
  "transition-colors duration-state ease-state",
  "disabled:opacity-50",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
  "focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
].join(" ");

function RowActions({
  row,
  onDone,
}: {
  readonly row: EditingJobRow;
  readonly onDone: () => void;
}) {
  const [busy, setBusy] = useState<JobAction | null>(null);
  // NOT a toast, on purpose: the failure is said on the row it belongs to,
  // which is also where the retry is.
  //
  // ⚠️ The previous note here claimed `useToast()` THROWS in this route group
  // because `WorkspaceShell` mounts no `ToastProvider`. That is wrong about the
  // runtime and sent one ticket (14b5dffe) chasing a crash that cannot happen:
  // `app/layout.tsx` is the app's ONLY root layout, and it wraps every route in
  // `AppLayout`, whose two render branches BOTH return inside a
  // `<ToastProvider>`. The editor group nests under it like every other group.
  // WorkspaceShell does not mount its own provider; it does not need to.
  // The inline choice stands on its own merits — keep it, just not for that
  // reason.
  const [failed, setFailed] = useState<string | null>(null);
  const actions = jobActionsFor(row);
  if (actions.length === 0) return null;

  const run = async (action: JobAction) => {
    if (busy) return;
    setBusy(action);
    setFailed(null);
    try {
      const res = await fetch(`/api/editor/videos/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        setFailed(
          res.status === 403
            ? "This job is not assigned to you."
            : "That did not go through. Try again.",
        );
        return;
      }
      // Re-read rather than patch the row locally: FINISH moves the creator's
      // phase, so the state, the badge, the order and the clocks all change at
      // once and only the server knows the whole answer.
      onDone();
    } catch {
      setFailed("Network error. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="editor-job-actions">
      {actions.map((action) => (
        <button
          key={action}
          type="button"
          disabled={busy !== null}
          onClick={() => void run(action)}
          data-testid={`editor-job-action-${action}`}
          className={[
            BUTTON_BASE,
            action === "FINISH"
              ? "border border-[var(--color-success)] text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)]"
              : "border border-themed text-themed hover:bg-[var(--surface-hover)]",
          ].join(" ")}
        >
          {busy === action ? "Working" : ACTION_LABEL[action]}
        </button>
      ))}
      {failed ? (
        <span
          role="status"
          data-testid="editor-job-action-error"
          className="text-mono-data text-[var(--color-danger)]"
        >
          {failed}
        </span>
      ) : null}
    </div>
  );
}

export function EditorJobsView() {
  const [rows, setRows] = useState<readonly EditingJobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (mode: "initial" | "refresh" = "initial") => {
    if (mode === "initial") {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await fetch("/api/editor/jobs");
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      const body = (await res.json()) as { rows?: EditingJobRow[] };
      setRows(body.rows ?? []);
      if (mode === "refresh") setError(null);
    } catch (e) {
      if (mode === "initial") {
        setError(e instanceof Error ? e.message : "Something went wrong.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load("refresh");
    };
    const id = setInterval(tick, EDITOR_JOBS_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load("refresh");
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  return (
    <div className="space-y-4" data-testid="editor-jobs-page">
      <div>
        <h1 className="text-heading-3 text-themed">Jobs</h1>
        <p className="mt-1 max-w-prose text-body-sm text-themed-muted">
          Every job your clients have sent you, with the ones waiting on you at
          the top.
        </p>
      </div>

      <EditingJobsList
        viewer="EDITOR"
        rows={rows}
        loading={loading}
        error={error}
        onRetry={() => void load("initial")}
        emptyTitle="No jobs yet"
        emptyBody="When a client you are assigned to sends clips for editing, the job shows up here with how long it has been waiting."
        // The editor's own listing of the creator's hand-off files. The route
        // re-checks the assignment and is the authority.
        assetsEndpoint={(postId) =>
          `/api/editor/posts/${encodeURIComponent(postId)}/edit-assets`
        }
        renderRowActions={(row) => (
          <RowActions row={row} onDone={() => void load("refresh")} />
        )}
      />
    </div>
  );
}

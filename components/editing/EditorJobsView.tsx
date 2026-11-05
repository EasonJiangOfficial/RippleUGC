"use client";

/**
 * /editor/jobs — EVERYTHING THE EDITOR HAS IN FLIGHT, in one place.
 *
 * ⛔ THE P0 THIS FIXES (2026-08-27): `EditorClaimedJobsPanel` and
 * `EditorDeliveredJobsPanel` were exported by EditorMarketplaceBoard and
 * RENDERED BY NOTHING. The board's own comment pointed at `/editor/queue`, a
 * route that does not exist. So an editor claimed a job on the marketplace,
 * the row vanished from the pool, and no surface anywhere could deliver it.
 * Both panels are mounted here, and this is the first time either has rendered
 * in production.
 *
 * THREE SECTIONS, ONE PAGE, in the order work moves through them:
 *   1. Assigned jobs      `EditTask` rows from /api/editor/jobs.
 *   2. Marketplace jobs   `EditRequest` rows this editor CLAIMED. Deliver here.
 *   3. Delivered by you   terminal, last, EXPANDED by default (owner,
 *                          2026-08-31 — it used to open collapsed).
 *
 * ⚠️ TWO TRANSPORTS, ON PURPOSE, AND NEITHER IS NEW. `/api/editor/jobs` (below)
 * and `useEditorRequests()` (EditorMarketplaceView.tsx) read two genuinely
 * different models — see EditorClaimedJobsPanel's docblock for why they must
 * not share a row renderer. `useEditorRequests` is REUSED, not re-written, so
 * this page and the marketplace quote ONE payload; two independent reads of
 * the same endpoint is exactly how the two surfaces reported different numbers
 * for one fact before.
 *
 * ⚠️ THE CAPACITY NUMBER IS THE SERVER'S, NEVER `claimed.length`. The bucket is
 * scope-filtered and page-capped; the cap counts every CLAIMED row with this
 * editor's id on it, in scope or out. Deriving "N of 6" from the list would
 * make this page MORE PERMISSIVE than the server. It is read-only here —
 * `CapacityStrip` stays on the marketplace, because it is a constraint on
 * CLAIMING and claiming happens there.
 *
 * The assigned half is a FETCH plus a heading. Every decision about order, badges, tint and
 * plain-time lines belongs to `EditingJobsList` and `lib/editing/jobs-list.ts`,
 * shared with the creator's `/editing`. If this file ever grows a rule about
 * what a state means, that rule is in the wrong place: the two surfaces drifting
 * apart is precisely what the shared component exists to prevent.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  EditorClaimedJobsPanel,
  EditorDeliveredJobsPanel,
} from "@/components/editor/EditorMarketplaceBoard";
import { useEditorRequests } from "@/components/editor/EditorMarketplaceView";
import type { EditingJobRow } from "@/lib/editing/jobs-list";
import { useEditorOnboardingRoadmap } from "@/components/editor/useEditorOnboardingRoadmap";
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/**
 * THE DISCORD WARNING, ON THE PAGE THE EDITOR IS ON EVERY DAY.
 *
 * Owner, 2026-08-27, verbatim: *"also the editor should get a warning to
 * connect to the ripple disocrd if they havent, it shoudl show a button to
 * connect discord becuase requesting payment and talking about other stuff will
 * happen through discord"*.
 *
 * ═══ NOTHING IS REBUILT ════════════════════════════════════════════════════
 * The gate object is `roadmap.discord` — the SAME `EditorPayoutDiscordGate`
 * the onboarding roadmap's step 1 and `/editor/settings` read — and it renders
 * through the SAME `AutoEditGateNoticeBody`. One component and one gate means
 * the three surfaces can never say different things about the same editor.
 *
 * ⚠️ SILENT ON `indeterminate` — `userActionable === false` means the answer is
 * about OUR bot (misconfigured / rate limited / unreachable), not about this
 * editor. A warning strip that appears because our Discord bot fell over is a
 * support ticket, not a nudge, and the editor can do nothing about it. It is
 * also silent while the roadmap is loading or errored: same fail-open rule as
 * `app/editor/layout.tsx`'s lock.
 */
function EditorDiscordWarning() {
  const t = useEditorT("jobs");
  const { status, roadmap, refresh } = useEditorOnboardingRoadmap();
  if (status !== "ready" || roadmap === null) return null;
  const gate = roadmap.discord;
  if (gate.allowed || !gate.userActionable) return null;

  return (
    <div
      data-testid="editor-jobs-discord-warning"
      className="surface-card p-4 shadow-[inset_2px_0_0_var(--color-warning)]"
    >
      {/* The gate's own sentence and its own CTA — never a second copy. The
          CTA is a plain anchor inside the body: /api/oauth/discord/link answers
          a 302 to discord.com, which fetch() would follow into an opaque CORS
          failure. */}
      <AutoEditGateNoticeBody gate={gate} onRetry={refresh} className="border-0 bg-transparent p-0 shadow-none" />
      {/* Two keys, because a <Link> sits inside the sentence and no
          interpolation can carry a React node. "Discord" is a proper noun and
          never moves; the full stop after the link stays structural JSX so it
          is not underlined with the link text. */}
      <p className="mt-3 text-control text-themed-dim">
        {t("view.discord.note")}{" "}
        <Link
          href="/editor/onboarding"
          className="font-medium text-[var(--link)] underline-offset-2 hover:underline"
        >
          {t("view.discord.cta")}
        </Link>
        .
      </p>
    </div>
  );
}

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
 *   EDITOR_WORKING             -> FINISH
 *   everything else            -> nothing. DELIVERED is with the creator,
 *                                 IN_USE and EDITOR_FINISHED are over, and
 *                                 READY_TO_SEND never left the creator.
 *
 * ⛔ NO PAUSE / RESUME. Owner, 2026-08-26: *"there should be no pause button
 * what does pause even mean"*. The `EditBreak` model, the PATCH actions and the
 * net-time maths STAY — `editNetMs` / `editBreakCount` on rows paused before
 * today feed the editor dashboard's "avg edit" metric and its edit-time
 * distribution, and deleting them would rewrite historic numbers. With no
 * control, no new break is ever opened.
 *
 * `row.paused` is therefore no longer read here ON PURPOSE: a row left paused
 * by the old UI offers exactly FINISH, and FINISH closes the open break under
 * the post's lock (see the FINISH branch of /api/editor/videos/[id]). Nothing
 * can get stuck.
 */
type JobAction = "START" | "FINISH";

/**
 * Same cadence as the creator `/editing` queue and the planner. A silent
 * refresh — never the loading spinner — so an open job slideout is not
 * torn down every 15 seconds.
 */
export const EDITOR_JOBS_POLL_MS = 15_000;

export function jobActionsFor(
  // `paused` stays in the signature: every caller passes a whole row, and the
  // field is still real data on it — it is simply no longer an input to the
  // decision now that Pause/Resume are gone.
  row: Pick<EditingJobRow, "state" | "paused">,
): JobAction[] {
  switch (row.state) {
    case "AWAITING_EDITOR":
    case "REVISING":
      return ["START"];
    case "EDITOR_WORKING":
      return ["FINISH"];
    default:
      return [];
  }
}

/**
 * CATALOGUE KEYS, not sentences: a module constant has no hook to read the
 * editor's language from. `as const` keeps each value a literal type, which is
 * what lets `t()` still refuse a key the English catalogue does not define.
 */
const ACTION_KEY = {
  START: "view.action.start",
  FINISH: "view.action.finish",
} as const satisfies Record<JobAction, string>;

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
  const t = useEditorT("jobs");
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
            ? t("view.action.error.notYours")
            : t("view.action.error.failed"),
        );
        return;
      }
      // Re-read rather than patch the row locally: FINISH moves the creator's
      // phase, so the state, the badge, the order and the clocks all change at
      // once and only the server knows the whole answer.
      onDone();
    } catch {
      setFailed(t("view.action.error.network"));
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
          {busy === action ? t("view.action.working") : t(ACTION_KEY[action])}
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
  const t = useEditorT("jobs");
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
      if (!res.ok) {
        throw new Error(t("view.load.error.status", { status: res.status }));
      }
      const body = (await res.json()) as { rows?: EditingJobRow[] };
      setRows(body.rows ?? []);
      if (mode === "refresh") setError(null);
    } catch (e) {
      if (mode === "initial") {
        setError(e instanceof Error ? e.message : t("view.load.error.unknown"));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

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

  const {
    queue,
    loading: requestsLoading,
    loadError: requestsError,
    onDeliver,
    onLoadAssets,
    onLoadPerformance,
    refresh: refreshRequests,
  } = useEditorRequests();

  const capacity = queue?.capacity;
  const claimed = queue?.claimed ?? [];
  const delivered = queue?.delivered ?? [];

  return (
    <div className="flex w-full flex-col gap-8" data-testid="editor-jobs-page">
      <EditorDiscordWarning />
      {/* ONE heading size across every editor page. This hand-rolled a
          `text-heading-3` h1 while /editor/marketplace and /editor/orgs used
          `PageHeader`'s `text-heading-1` — three sizes across five pages. */}
      {/* ⛔ NO `description`. It read "Everything you have in flight. Assigned
          client work first, then the marketplace jobs you claimed, then what
          you have already handed back." — a narration of the section order,
          above the section headings that already show it. Owner, 2026-08-27:
          *"this is way too wordy no one is going to read this"*. */}
      <PageHeader
        title={t("view.title")}
        actions={
          capacity ? (
            <span
              data-testid="editor-jobs-capacity"
              className="text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted"
            >
              {t("view.capacity", {
                active: capacity.activeClaims,
                max: capacity.maxActiveClaims,
              })}
            </span>
          ) : undefined
        }
      />

      <section className="flex flex-col gap-3">
        {/* ONE section-heading size across this page: `text-heading-3 text-themed`
            (24px). It was 12px `font-mono text-label uppercase` and before that
            10px `text-micro`. Owner, 2026-08-31, twice: *"nothing is this small
            anywhere"*, then again after the 12px pass: *"why is delivered by
            you still small"*.

            ⚠️ 12px was the wrong target. It matched the page's OWN siblings,
            but the lede paragraph under each heading is `text-body-sm` (15px),
            so the heading stayed smaller than its own body copy. Nowhere else
            in the product is a section `<h2>` mono uppercase: they are
            `text-heading-3` (24px) or `text-body-sm` (15px). Uppercase mono
            also reads as a LABEL at any size, which is half of why it looked
            small. Keep all three sections on this class. The capacity chips
            beside them stay `text-label` — those really are labels. */}
        <h2 className="text-heading-3 text-themed">
          {t("view.assigned.heading")}{" "}
          <span className="tabular-nums">({rows.length})</span>
        </h2>
      <EditingJobsList
        viewer="EDITOR"
        rows={rows}
        loading={loading}
        error={error}
        onRetry={() => void load("initial")}
        emptyTitle={t("view.empty.title")}
        emptyBody={t("view.empty.body")}
        // The editor's own listing of the creator's hand-off files. The route
        // re-checks the assignment and is the authority.
        assetsEndpoint={(postId) =>
          `/api/editor/posts/${encodeURIComponent(postId)}/edit-assets`
        }
        renderRowActions={(row) => (
          <RowActions row={row} onDone={() => void load("refresh")} />
        )}
      />
      </section>

      {/* The claimed marketplace jobs. This panel owns its own slide-out and
          the whole three-hop delivery flow; it only needs the rows, the
          server's capacity, and the transport callbacks. */}
      <EditorClaimedJobsPanel
        rows={claimed}
        capacity={capacity}
        loading={requestsLoading}
        loadError={requestsError}
        onDeliver={onDeliver}
        onLoadAssets={onLoadAssets}
        onRefresh={refreshRequests}
      />

      {/* Terminal and LAST, expanded by default — its own docblock specifies
          exactly this, and it renders nothing at all when empty. */}
      <EditorDeliveredJobsPanel
        rows={delivered}
        onLoadPerformance={onLoadPerformance}
        onRefresh={refreshRequests}
      />
    </div>
  );
}

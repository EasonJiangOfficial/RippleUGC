/**
 * ENGLISH — the `jobs` namespace: a job the editor already holds. The brief,
 * the source clips, the countdown, delivery, and the late-delivery choice.
 *
 * OWNED BY GROUP 2 of the editor-translation split.
 *
 * ═══ WHICH FILES ACTUALLY FEED THIS CATALOGUE, AND WHICH DO NOT ════════════
 * Phase 1 listed eight files. Tracing every MOUNT cut that to five, because
 * `EditorLocaleProvider` is mounted in exactly ONE place (app/editor/layout.tsx)
 * and a component that never renders beneath it can never be translated:
 *
 *   EXTRACTED (they render under /editor, so `t` resolves a real locale)
 *     components/editing/EditingJobsList.tsx   both surfaces, viewer="EDITOR"
 *     components/editor/EditorClipAssets.tsx   reached via EditingJobsList ->
 *                                              ReadOnlyPostDetail
 *     components/editing/EditorJobsView.tsx    /editor/jobs itself
 *     components/editor/JobCountdown.tsx       EditingJobsList + the marketplace
 *     components/editor/EditorJobAlertCard.tsx editor-side card, no mount yet
 *
 *   LEFT IN ENGLISH (they render ONLY on creator surfaces, never under the
 *   provider, so extraction would move copy without translating anything)
 *     components/editing/PostEditRequestPanel.tsx
 *       Mounted only by components/posts/PostEditRequestSection.tsx, itself
 *       mounted only by components/posts/PlannerSlideout.tsx (the CREATOR
 *       planner). It is a creator asking for an edit, not an editor doing one.
 *     components/editing/LateChoiceCard.tsx
 *       Mounted only by PostEditRequestPanel, and its own docblock calls it
 *       "THE CREATOR'S LATE CHOICE". Nearly all of its copy already lives in
 *       LATE_CHOICE_COPY (lib/editor/creator-request-state-meta.ts) anyway.
 *     app/editor/jobs/page.tsx
 *       A server component whose only string is the `metadata.title`. The
 *       locale is client state (localStorage plus /api/editor/locale), so a
 *       server render cannot read it.
 *
 * ⛔ NEVER TRANSLATE: Ripple, Discord, Drive, Instagram, TikTok, YouTube, any
 * `data-testid` value, and any string asserted verbatim by
 * components/editing/__tests__/* or components/editor/__tests__/*.
 *
 * ⚠️ ALSO NOT HERE, DELIBERATELY: every label EditingJobsList reads out of
 * `lib/editing/jobs-list.ts` (JOB_FILTER_LABEL, JOB_SORT_LABEL, JOB_STEP_NAMES,
 * PAUSED_BADGE_LABEL, jobBadge, liveStateLine, submittedLabel, jobStepLabel)
 * and the duration units `formatDuration` renders ("4h 20m"). Those modules are
 * outside this group's owned paths and are shared with the creator surface.
 *
 * A flat Record<string, string>: dots are part of the KEY, not a nesting level.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── components/editing/EditingJobsList.tsx ────────────────────────────────
  // `{step}` arrives already formed from `jobStepLabel` ("Step 2 of 4:
  // Editing") and `{steps}` from JOB_STEP_NAMES, both of which stay English
  // because lib/editing/jobs-list.ts is not this group's file.
  "list.stepper.aria": "{step}. Steps: {steps}.",
  "list.row.noCampaign": "No campaign",
  "list.row.unknownClient": "Unknown client",
  // FOUR keys rather than a suffixed "s", because a plural is a whole word in
  // Hindi and Urdu, not an English letter glued on the end.
  "list.row.assets.oneClipOneRef": "{clips} clip · {refs} ref",
  "list.row.assets.oneClipManyRefs": "{clips} clip · {refs} refs",
  "list.row.assets.manyClipsOneRef": "{clips} clips · {refs} ref",
  "list.row.assets.manyClipsManyRefs": "{clips} clips · {refs} refs",
  "list.row.open.aria": "Open {headline}",
  "list.row.showDetails.aria": "Show details for {headline}",
  "list.error.title": "We could not load your editing jobs.",
  "list.error.retry": "Try again",
  "list.loading": "Loading your jobs",
  "list.filters.aria": "Filter editing jobs",
  "list.sort.label": "Sort",
  "list.summary.none": "Nothing is waiting on you right now.",
  // The noun follows `{total}` and the verb follows `{yours}`, and `yours` can
  // never exceed `total` nor be zero here (zero renders `list.summary.none`),
  // so these three cover every reachable shape.
  "list.summary.singleJob": "{yours} of {total} job is waiting on you.",
  "list.summary.oneOfMany": "{yours} of {total} jobs is waiting on you.",
  "list.summary.manyOfMany": "{yours} of {total} jobs are waiting on you.",
  "list.filterEmpty": "Nothing under {filter}.",

  // ── components/editor/JobCountdown.tsx ─────────────────────────────────────
  "countdown.claim.unknown": "Claim window unknown",
  "countdown.deliver.inProgress": "In progress",
  "countdown.claim.closed": "Claim window closed: this is about to expire",
  "countdown.deliver.pastDue": "Past due: this returns to the pool",
  "countdown.claim.left": "{duration} left to claim",
  "countdown.deliver.left": "{duration} to deliver",

  // ── components/editor/EditorClipAssets.tsx: IN ────────────────────────────
  "assets.kind.video": "Clip",
  "assets.kind.image": "Photo",
  "assets.kind.audio": "Sound",
  "assets.kind.other": "File",
  "assets.loading": "LOADING",
  "assets.empty": "No extra files on this one. The creator sent the video only.",
  "assets.meta": "{kind} · {size}",
  "assets.download": "Download",
  "assets.download.aria": "Download {filename}",
  "assets.linkUnavailable": "Link unavailable",
  "assets.total.one": "{count} file · {size}",
  "assets.total.many": "{count} files · {size}",

  // ── components/editor/EditorClipAssets.tsx: OUT ───────────────────────────
  "delivery.heading": "Files you delivered",
  "delivery.empty": "Nothing sent back yet. Add the cut and anything that goes with it.",
  // The whole line per key, rather than a " · did not finish" fragment glued
  // on: a trailing clause is not a separate sentence in every language.
  "delivery.round": "Round {round} · {size}",
  "delivery.round.unfinished": "Round {round} · {size} · did not finish",
  "delivery.remove.aria": "Remove {filename}",
  "delivery.working": "WORKING",
  "delivery.busy.attaching": "Attaching",
  "delivery.busy.removing": "Removing",
  "delivery.add": "Add delivery files",
  "delivery.error.attach": "Could not attach those files.",
  "delivery.error.remove": "Could not remove that file.",

  // ── components/editing/EditorJobsView.tsx ─────────────────────────────────
  // Split around a <Link>, so the sentence is two keys and the full stop after
  // the link stays structural JSX. "Discord" is a proper noun and never moves.
  "view.discord.note": "Payment requests and everything else run through Discord.",
  "view.discord.cta": "Finish your setup",
  "view.action.start": "Start editing",
  "view.action.pause": "Pause",
  "view.action.resume": "Resume",
  "view.action.finish": "Finish",
  "view.action.working": "Working",
  "view.action.error.notYours": "This job is not assigned to you.",
  "view.action.error.failed": "That did not go through. Try again.",
  "view.action.error.network": "Network error. Try again.",
  "view.load.error.status": "The server answered {status}.",
  "view.load.error.unknown": "Something went wrong.",
  "view.title": "Jobs",
  "view.capacity": "{active} of {max} active jobs",
  "view.assigned.heading": "Assigned jobs",
  "view.empty.title": "No jobs yet",
  "view.empty.body": "Client work you are assigned lands here.",

  // ── components/editor/EditorJobAlertCard.tsx ──────────────────────────────
  "alert.headline.none": "No open jobs right now",
  "alert.headline.one": "{count} open job in the marketplace",
  "alert.headline.many": "{count} open jobs in the marketplace",
  "alert.detail.noneEmail":
    "Nothing is waiting to be claimed. We'll email you when new jobs land.",
  "alert.detail.none": "Nothing is waiting to be claimed.",
  "alert.detail.atCapacity":
    "You're holding {active} of {max} active jobs, so you can't claim another until you deliver one.",
  "alert.detail.race": "First editor to claim a job owns it.",
  "alert.cta": "Open the marketplace",
  "alert.email.toggle": "Email me when a new job is posted",
} satisfies Namespace;

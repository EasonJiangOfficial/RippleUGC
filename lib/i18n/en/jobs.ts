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
 * ⚠️ NOW HERE, AS OF THE "everything, pages, navbar items, across all editor
 * side surfaces" widening: every label EditingJobsList reads out of
 * `lib/editing/jobs-list.ts` (JOB_FILTER_LABEL, JOB_SORT_LABEL, JOB_STEP_NAMES,
 * PAUSED_BADGE_LABEL, jobBadge, liveStateLine, jobStepLabel). That module is
 * PURE and shared with the creator planner, so it holds no `t`: it exports a
 * KEY per label and `EditingJobsList` resolves it. See the block below.
 *
 * ⚠️ STILL NOT HERE, AND NEVER WILL BE: the FORMATTED time itself. The units
 * `durationLabel` ("1d 5h", "just now"), `formatDuration` ("4h 20m") and
 * `submittedLabel` ("Sent Aug 17") render are compact notation, not prose. The
 * first two ride into a `{duration}` token; `submittedLabel` is a bare chip
 * with no sentence around it and is left whole.
 *
 * A flat Record<string, string>: dots are part of the KEY, not a nesting level.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── components/editing/EditingJobsList.tsx ────────────────────────────────
  // `{step}` is `list.step.at` already rendered ("Step 2 of 4: Editing") and
  // `{steps}` the four `list.stepName.*` joined with ", ". Both are translated
  // now; the call site builds them and passes them in.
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

  // ── lib/editing/jobs-list.ts, RESOLVED AT THE CALL SITE ───────────────────
  // These are the words that USED to be unreachable English. `jobs-list.ts` is
  // a pure module shared with the CREATOR planner, so it cannot call a hook and
  // must not be handed a locale. What it exports instead is a KEY per label,
  // and `EditingJobsList` (which already holds a `t`) resolves it. A creator
  // renders outside `EditorLocaleProvider`, where `useEditorT` returns the
  // English translator, so the creator surface keeps its exact words for free
  // and no `viewer === "EDITOR"` branch exists anywhere.
  //
  // ⚠️ The English here is the SINGLE SOURCE: `JOB_FILTER_LABEL`,
  // `JOB_SORT_LABEL`, `JOB_STEP_NAMES`, `PAUSED_BADGE_LABEL`,
  // `EDITOR_STATE_LABEL`, `jobStepLabel()` and `liveStateLine()` are all
  // rendered FROM these strings through `translatorFor("en", "jobs")`. Change a
  // word here and the pure module changes with it; there is no second copy to
  // forget.

  // The filter chips. `list.filterEmpty` lowercases the SAME key mid-sentence.
  "list.filter.all": "All",
  "list.filter.active": "Active",
  "list.filter.review": "Ready to review",
  "list.filter.done": "Done",

  // The sort menu.
  "list.sort.needsYou": "Needs you first",
  "list.sort.newest": "Newest",
  "list.sort.oldest": "Oldest",

  // The four stepper segments, in order. Also joined with ", " into the
  // `{steps}` token of `list.stepper.aria`.
  "list.stepName.sent": "Sent",
  "list.stepName.editing": "Editing",
  "list.stepName.delivered": "Delivered",
  "list.stepName.accepted": "Accepted",

  // The stepper's own sentence, which becomes the `{step}` token above.
  // `{total}` is JOB_STEP_TOTAL (4) and `{name}` a `list.stepName.*` above.
  "list.step.at": "Step {done} of {total}: {name}",
  "list.step.notStarted": "Not started. Step 1 of {total} is {name}",

  // The second badge a row wears while an EditBreak is open.
  "list.pausedBadge": "Clock paused",

  // ── The row badge, in the EDITOR's voice ──────────────────────────────────
  // The creator's half of the same seven states lives in
  // CREATOR_EDITING_STATE_META and is NOT here: it renders only on /editing,
  // outside the provider, so a key for it would be words moved and nothing
  // translated. `jobBadge()` returns `labelKey: null` for that viewer.
  //
  // ⚠️ "You are editing" is deliberately the SAME sentence
  // lib/editor/editor-request-state-meta.ts gives the other editing lane. One
  // product, one voice. __tests__/editor-request-status-single-source.guard.ts
  // pins the two together character for character.
  "list.badge.readyToSend": "Not sent yet",
  "list.badge.awaitingEditor": "Assigned to you",
  "list.badge.editorWorking": "You are editing",
  "list.badge.revising": "Back for changes",
  "list.badge.delivered": "Delivered",
  "list.badge.inUse": "Approved",
  "list.badge.editorFinished": "Finished",

  // ── The live state line, in the EDITOR's voice ────────────────────────────
  // `{duration}` arrives already formed from `durationLabel` ("1d 5h", "just
  // now"), which stays English for the same reason `formatDuration` does: it is
  // compact unit notation, not prose.
  //
  // ⚠️ ONE SENTENCE, ONE KEY, INCLUDING THE PAUSED AND THE "for {duration}"
  // FORMS. The old code glued " (paused)" and " for X" onto a head string,
  // which hard-codes English clause order; a language that puts the span first
  // could not be written at all. Four combinations is four keys.
  "list.live.notSent": "Not sent yet",
  "list.live.startOverdue": "Start overdue {duration}",
  "list.live.deliveryOverdue": "Delivery overdue {duration}",
  "list.live.waitingOnYou": "Waiting on you",
  "list.live.waitingOnYou.for": "Waiting on you {duration}",
  "list.live.editing": "Editing",
  "list.live.editing.for": "Editing for {duration}",
  "list.live.editing.paused": "Editing (paused)",
  "list.live.editing.for.paused": "Editing for {duration} (paused)",
  "list.live.revising": "Back with you for changes",
  "list.live.revising.for": "Back with you for changes for {duration}",
  "list.live.revising.paused": "Back with you for changes (paused)",
  "list.live.revising.for.paused":
    "Back with you for changes for {duration} (paused)",
  "list.live.withCreator": "With the creator",
  "list.live.withCreator.for": "With the creator {duration}",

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

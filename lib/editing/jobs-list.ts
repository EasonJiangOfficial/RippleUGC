/**
 * THE EDITING JOBS LIST — one vocabulary, two audiences.
 *
 * Owner, 2026-08-23, with a mock: *"this into the editor page on the creator
 * side also add these things for the editor on their side too, but keep my ui
 * style"*.
 *
 * ═══ WHY THIS FILE EXISTS AT ALL ═══════════════════════════════════════════
 * The creator and the editor look at the SAME job and need OPPOSITE answers to
 * one question: whose turn is it. The obvious build is two lists; that is also
 * the defect this repo keeps shipping — a predicate written for one caller,
 * later read by several, changed by somebody who could only see one. So there
 * is ONE list, ONE sort, ONE badge table, and the VIEWER is an input.
 *
 * Pure: no React, no transport, no Prisma. Every label a human reads on either
 * surface is decided here and is testable without a DOM.
 *
 * ═══ IT MINTS NO NEW STATE ═════════════════════════════════════════════════
 * The state vocabulary is `CreatorEditingState` from
 * `components/creator-editing/editing-queue-format.ts` and stays there. This
 * file only re-voices it for the editor and adds the two things the mock has
 * that the existing page did not:
 *
 *   1. "NEEDS YOU FIRST" as the DEFAULT ORDER. Not a date sort. It already had
 *      the data: `CREATOR_EDITING_STATE_META[state].needsYou`. All that was
 *      missing was reading it for the other side of the handshake too.
 *   2. OVERDUE AND WAITING SAID IN PLAIN TIME ("start overdue 1d 5h"), so
 *      nobody subtracts two dates to see what is late.
 *
 * ═══ THE MOCK'S BADGES, MAPPED ONTO REAL STATES ════════════════════════════
 *   mock "assigned"        → AWAITING_EDITOR
 *   mock "in progress"     → EDITOR_WORKING
 *   mock "clock paused"    → EDITOR_WORKING + an OPEN EditBreak (lib/editor/breaks.ts).
 *                            A SECOND badge, never a replacement: pausing is not
 *                            a state of the footage machine and must not read
 *                            like one.
 *   mock "ready to review" → DELIVERED
 *   mock "approved"        → IN_USE / EDITOR_FINISHED
 *   mock "done" filter     → exactly `editingTab(state) === "DONE"`, the owner's
 *                            2026-08-20 tab boundary, reused rather than
 *                            re-decided.
 *
 * ⚠️ WHAT THE MOCK SHOWS THAT MAIN CANNOT SUPPORT, AND IS THEREFORE ABSENT:
 * its row is a FOLDER of videos ("4 videos", "2/4 done"). `ScheduledPost` does
 * carry a `batchGroupId` for exactly that, but NOTHING IN THIS CODEBASE WRITES
 * OR READS IT — the column is unused, so every post is its own hand-off and a
 * folder count would be a fiction. The progress bar here is therefore the
 * ROUND TRIP of one job (sent, started, delivered, accepted), which is real
 * data and reads the same way. Give `batchGroupId` a writer and this file gets
 * a folder; inventing one now would be the dishonest status display the rest of
 * the editing surface refuses to ship.
 *
 * ⚠️ NO EM DASHES in anything returned from this file. It is all user-facing.
 */
import {
  CREATOR_EDITING_STATE_META,
  editingTab,
  type CreatorEditingState,
} from "@/components/creator-editing/editing-queue-format";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import { translatorFor, type MessageKey } from "@/lib/i18n/catalogue";

/**
 * ═══ HOW A PURE MODULE TAKES PART IN TRANSLATION ═══════════════════════════
 * It does not. It cannot: `useEditorT` is a hook, this file has no React, and
 * threading a locale argument through nine exported functions would put the
 * reader's language into the sort comparator.
 *
 * So every label below is exported TWICE: as a catalogue KEY, which
 * `components/editing/EditingJobsList.tsx` resolves with the `t` it already
 * holds, and as the ENGLISH string, rendered right here through `EN`. The
 * English is not a second copy of the words: `lib/i18n/en/jobs.ts` is the only
 * place they are written, and `EN` reads them back out.
 *
 * ⚠️ WHY THE ENGLISH SIDE STILL EXISTS. `/editing` is the CREATOR planner.
 * It renders outside `EditorLocaleProvider`, and it must keep its exact words
 * no matter what an editor picked. It gets them for free, because `useEditorT`
 * falls back to the English translator outside the provider, so not one call
 * site needs a `viewer === "EDITOR"` branch.
 *
 * ⚠️ THIS PARAGRAPH WAS REWRITTEN ON 2026-09-01 AND PUT BACK THE SAME DAY.
 * A language selector was briefly added to `/editing`, which meant mounting a
 * provider here, which made the sentence above false for a few hours. The
 * owner then corrected the brief: *"I dont want the language selector on the
 * editing page creator side I want it on editors route landing page and on the
 * editor side becuase the editors are most likely international"*, and *"for
 * creators most fo them understand english so dont ahve the language selector
 * creator side"*.
 *
 * So the sentence above is true again, and the reason it is true is a PRODUCT
 * ruling rather than an accident of wiring: the creator side reads English on
 * purpose. The three places the control does live are `/editors`, the editor
 * rail (`components/editor/EditorLanguageSelect.tsx`) and editor settings
 * (`components/settings/EditorLanguageCard.tsx`) - all of them the editor's.
 *
 * ⛔ THEREFORE `jobBadge()` KEEPS `labelKey: null` FOR THE CREATOR, and the
 * three creator arms of `liveStateMessage()` keep `key: null`. Those nulls
 * were briefly replaced with real `creatorPage.*` keys and reverted with the
 * rest. They are not an oversight to tidy up later - they say "this viewer
 * reads English", which is now a decision somebody made out loud.
 */
const EN = translatorFor("en", "jobs");
type JobsKey = MessageKey<"jobs">;

// ponytail: JOB_FILTER_LABEL, JOB_SORT_LABEL, JOB_STEP_NAMES,
// PAUSED_BADGE_LABEL and jobBadge().label lost their last render consumer when
// EditingJobsList moved to the keys, so they are now English accessors nothing
// calls outside this file. Kept because they are the readable proof that the
// catalogue and this module agree, and because deleting exported API while
// other agents hold this tree is not worth the token. Delete them once the
// editor translation work has landed and nothing has picked them back up.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Which side of the handshake is looking at the list. */
export type JobViewer = "CREATOR" | "EDITOR";

/**
 * One job on the wire. BOTH routes return this shape, which is the only reason
 * one component can draw both surfaces.
 *
 * Every field is derived from columns that already exist. Nothing here needs a
 * migration, and this file is where you find out if that ever stops being true.
 */
export interface EditingJobRow {
  readonly id: string;
  readonly state: CreatorEditingState;
  /**
   * The other party, as this viewer sees them. Creator side: the campaign or
   * brand the post belongs to. Editor side: the creator who sent it. The mock's
   * "brand avatar + brand name" line, generalised so one row template serves
   * both without a second copy.
   */
  readonly counterpartName: string | null;
  readonly counterpartImage: string | null;
  /**
   * EDITOR side only: the UGC deal (brand) the job is for, with its planner
   * colour. Owner, 2026-10-16, on an editor saying *"i can't see the brand
   * name here i just based on the format"*: *"for the editors why cant they
   * see the brand for each job ... it should show"*. On the creator side the
   * deal already IS `counterpartName`, so it is left unset there.
   */
  readonly brandName?: string | null;
  readonly brandColor?: string | null;
  /** The row headline. Posts carry no title, so the description is it. */
  readonly headline: string;
  /** PostEditAsset rows of kind VIDEO. The mock's "N clips". */
  readonly clipCount: number;
  /** PostEditAsset rows of kind IMAGE or AUDIO. The mock's "N refs". */
  readonly refCount: number;
  /** When it left the creator. The mock's "submitted aug 17" chip. */
  readonly submittedAt: string | null;
  readonly editStartedAt: string | null;
  readonly editorDeliveredAt: string | null;
  /** `ScheduledPost.editClaimDueAt`. Null means no clock (lib/editor/deadlines.ts). */
  readonly editClaimDueAt: string | null;
  /** `ScheduledPost.editDeliveryDueAt`. Null means no clock. */
  readonly editDeliveryDueAt: string | null;
  /** An OPEN EditBreak. The mock's "clock paused". */
  readonly paused: boolean;
  /** Where the chevron goes. Different per surface, decided by the route. */
  readonly href: string;
  /**
   * The post itself, in the money-free read-only planner projection, so a click
   * on the row can open the SAME `ReadOnlyPostDetail` the editor's board already
   * uses: the caption, the script, the creator's video and the REFERENCE VIDEO.
   *
   * Owner, 2026-08-24: *"I should be able to click on the cards and it shuold
   * display the info of the post, refernce videos, ect"*.
   *
   * It rides on the list payload rather than a per-job endpoint because both
   * routes already select this post; a second round trip would fetch a row they
   * just read. Optional so a caller that cannot project one (a test fixture)
   * simply gets a row that does not open.
   */
  readonly detail?: ViewerPlannerPost | null;
}

// ═══════════════════════════════════════════════════════════════════════════
// WHOSE TURN IS IT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⚠️ THIS IS NOT `!needsYou`. Three of the seven states need NOBODY on the
 * editor's side: a job the creator has not sent yet is not the editor's
 * problem, and a finished one is nobody's. Writing the inverse of the creator's
 * flag would have put every finished job at the top of the editor's list under
 * a heading that says it needs them.
 */
export function needsViewer(
  state: CreatorEditingState,
  viewer: JobViewer,
): boolean {
  if (viewer === "CREATOR") return CREATOR_EDITING_STATE_META[state].needsYou;
  return (
    state === "AWAITING_EDITOR" ||
    state === "EDITOR_WORKING" ||
    state === "REVISING"
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// PLAIN TIME
// ═══════════════════════════════════════════════════════════════════════════

/**
 * "1d 12h". Two units at most, largest first, rounded DOWN.
 *
 * Deliberately DIFFERENT from `elapsedLabel` next door, which says "3 days ago"
 * about a fact in the past. This one measures a SPAN somebody is living
 * through, which is why it keeps the second unit: "1d" and "1d 23h" are a day
 * apart in how late you are, and the mock is right that the hours matter.
 */
export function durationLabel(ms: number): string {
  const abs = Math.max(0, Math.floor(ms));
  if (abs < MINUTE) return "just now";
  if (abs < HOUR) return `${Math.floor(abs / MINUTE)}m`;
  if (abs < DAY) {
    const h = Math.floor(abs / HOUR);
    const m = Math.floor((abs % HOUR) / MINUTE);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(abs / DAY);
  const h = Math.floor((abs % DAY) / HOUR);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

function since(ts: string | null | undefined, now: number): number | null {
  if (!ts) return null;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? null : now - t;
}

/** "aug 17" for the submitted chip. Fixed en-GB-ish short form, no locale drift. */
const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export function submittedLabel(ts: string | null | undefined): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return `Sent ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE LIVE STATE LINE
// ═══════════════════════════════════════════════════════════════════════════

export interface JobLiveState {
  readonly text: string;
  /** TRUE when a real deadline column is already in the past. */
  readonly overdue: boolean;
}

/**
 * The editor's voice for the live line, as CATALOGUE KEYS. Every combination
 * is its own key: gluing " for {duration}" or " (paused)" onto a translated
 * head hard-codes English clause order, and a language that puts the span
 * first could not be written at all.
 *
 * ⚠️ NULL FOR THE CREATOR, and that is the whole safety story. The creator's
 * half of this vocabulary ("Waiting for your editor", "Back with your editor")
 * renders only on /editing, outside the provider, so a key for it would move
 * words without translating any. `text` below is always the English sentence,
 * so the call site reads `key ? t(key, { duration }) : text` and never asks
 * which viewer it is drawing for.
 */
export type JobLiveKey = Extract<
  JobsKey,
  | "list.live.notSent"
  | "list.live.startOverdue"
  | "list.live.deliveryOverdue"
  | "list.live.waitingOnYou"
  | "list.live.waitingOnYou.for"
  | "list.live.editing"
  | "list.live.editing.for"
  | "list.live.editing.paused"
  | "list.live.editing.for.paused"
  | "list.live.revising"
  | "list.live.revising.for"
  | "list.live.revising.paused"
  | "list.live.revising.for.paused"
  | "list.live.withCreator"
  | "list.live.withCreator.for"
>;

export interface JobLiveMessage extends JobLiveState {
  /** The catalogue key, or NULL when this is the creator's voice. */
  readonly key: JobLiveKey | null;
  /** Already formatted by `durationLabel`. Null when the key takes no token. */
  readonly duration: string | null;
}

/** The four shapes `EDITOR_WORKING` and `REVISING` can take. */
function spanKey(
  base: "editing" | "revising",
  duration: string | null,
  paused: boolean,
): JobLiveKey {
  const suffix = `${duration === null ? "" : ".for"}${paused ? ".paused" : ""}`;
  return `list.live.${base}${suffix}` as JobLiveKey;
}

/**
 * The sentence the mock puts under the row, in plain time, as a key plus its
 * token. `liveStateLine` below is this function rendered in English.
 *
 * ⚠️ IT ONLY EVER CLAIMS A DEADLINE THAT EXISTS. "start overdue" is printed
 * from `editClaimDueAt` and "delivery overdue" from `editDeliveryDueAt`, both
 * written by lib/editor/deadlines.ts. Rows predating those columns carry NULL,
 * and a null clock says the neutral "waiting" line instead of inventing a
 * lateness nothing measured.
 */
export function liveStateMessage(
  row: EditingJobRow,
  viewer: JobViewer,
  now: number = Date.now(),
): JobLiveMessage | null {
  const claimLate = since(row.editClaimDueAt, now);
  const deliveryLate = since(row.editDeliveryDueAt, now);
  const say = (
    key: JobLiveKey | null,
    duration: string | null,
    text: string,
    overdue = false,
  ): JobLiveMessage => ({
    key,
    duration,
    // The English is READ BACK from the catalogue rather than written twice.
    text: key === null ? text : EN(key, duration === null ? undefined : { duration }),
    overdue,
  });

  switch (row.state) {
    case "READY_TO_SEND":
      return say("list.live.notSent", null, "");

    case "AWAITING_EDITOR": {
      if (claimLate !== null && claimLate > 0) {
        const d = durationLabel(claimLate);
        return say("list.live.startOverdue", d, "", true);
      }
      const waited = since(row.submittedAt, now);
      const d = waited === null ? null : durationLabel(waited);
      if (viewer === "CREATOR") {
        const who = "Waiting for your editor";
        return say(null, d, d === null ? who : `${who} ${d}`);
      }
      return say(
        d === null ? "list.live.waitingOnYou" : "list.live.waitingOnYou.for",
        d,
        "",
      );
    }

    case "EDITOR_WORKING":
    case "REVISING": {
      if (deliveryLate !== null && deliveryLate > 0) {
        const d = durationLabel(deliveryLate);
        return say("list.live.deliveryOverdue", d, "", true);
      }
      const running = since(row.editStartedAt, now);
      // No `editStartedAt` means the clock never started, so print the state
      // without a span rather than "Editing for 0m", which reads as a stall.
      const d = running === null ? null : durationLabel(running);
      if (viewer === "CREATOR" && row.state === "REVISING") {
        const head = "Back with your editor";
        const body = d === null ? head : `${head} for ${d}`;
        return say(null, d, row.paused ? `${body} (paused)` : body);
      }
      const base = row.state === "REVISING" ? "revising" : "editing";
      return say(spanKey(base, d, row.paused), d, "");
    }

    case "DELIVERED": {
      const back = since(row.editorDeliveredAt, now);
      const d = back === null ? null : durationLabel(back);
      if (viewer === "CREATOR") {
        const head = "Waiting on you";
        return say(null, d, d === null ? head : `${head} ${d}`);
      }
      return say(
        d === null ? "list.live.withCreator" : "list.live.withCreator.for",
        d,
        "",
      );
    }

    case "IN_USE":
    case "EDITOR_FINISHED":
      return null;
  }
}

/**
 * The same sentence, in English, as `{ text, overdue }`.
 *
 * ⚠️ ITS SHAPE IS FROZEN. `jobTint` and `sortJobs` read `.overdue`, and the
 * unit test asserts the whole object with `toEqual`, so the key and the token
 * ride on `liveStateMessage` above rather than being added here.
 */
export function liveStateLine(
  row: EditingJobRow,
  viewer: JobViewer,
  now: number = Date.now(),
): JobLiveState | null {
  const m = liveStateMessage(row, viewer, now);
  return m === null ? null : { text: m.text, overdue: m.overdue };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE BADGE
// ═══════════════════════════════════════════════════════════════════════════

export interface JobBadge {
  readonly label: string;
  /**
   * The catalogue key for `label`, or NULL for the creator's voice, which
   * lives in CREATOR_EDITING_STATE_META and renders only outside the provider.
   */
  readonly labelKey: JobsKey | null;
  /** A token-backed text colour class. Never a raw hue, never the accent blue. */
  readonly tone: string;
}

/**
 * The editor's voice for the SAME seven states. Separate table, not a rewrite
 * of the creator's: "Sent to your editor" and "Assigned to you" are the same
 * row, and each side has to read its own half of that sentence.
 *
 * ⚠️ NEVER --color-primary here. Spec §6 reserves the blue for the ONE action
 * per view; a status marker that borrows it makes a row nobody can act on look
 * like the row they can.
 */
export const EDITOR_STATE_KEY: Record<CreatorEditingState, JobsKey> = {
  // The editor never sees this state today (their read is phase EDITING only),
  // but the table stays total so a widened read cannot fall through to blank.
  READY_TO_SEND: "list.badge.readyToSend",
  AWAITING_EDITOR: "list.badge.awaitingEditor",
  EDITOR_WORKING: "list.badge.editorWorking",
  REVISING: "list.badge.revising",
  DELIVERED: "list.badge.delivered",
  IN_USE: "list.badge.inUse",
  EDITOR_FINISHED: "list.badge.editorFinished",
};

/** The same seven, in English, read back out of the catalogue. */
const EDITOR_STATE_LABEL: Record<CreatorEditingState, string> = Object.fromEntries(
  Object.entries(EDITOR_STATE_KEY).map(([state, key]) => [state, EN(key)]),
) as Record<CreatorEditingState, string>;

export function jobBadge(
  state: CreatorEditingState,
  viewer: JobViewer,
): JobBadge {
  const meta = CREATOR_EDITING_STATE_META[state];
  return {
    label: viewer === "CREATOR" ? meta.label : EDITOR_STATE_LABEL[state],
    labelKey: viewer === "CREATOR" ? null : EDITOR_STATE_KEY[state],
    tone: meta.tone,
  };
}

/** The mock's "clock paused" pill. A SECOND badge, only while really paused. */
export const PAUSED_BADGE_KEY: JobsKey = "list.pausedBadge";
export const PAUSED_BADGE_LABEL = EN(PAUSED_BADGE_KEY);

// ═══════════════════════════════════════════════════════════════════════════
// THE ROW TINT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Two tints, not three: AMBER means somebody still owes a move on this row,
 * plain means nobody does.
 *
 * ⚠️ THERE WAS A THIRD, `"review"`, AND IT PAINTED A GREEN RAIL UNDER AN
 * AMBER BADGE. It existed for exactly one case — the creator looking at
 * DELIVERED — and it was fine while that badge was green too. On 2026-09-01
 * the badge moved to amber (`CREATOR_EDITING_STATE_META`, the fix for two
 * states both labelled "Delivered"), which left the loudest signal on the row
 * saying "settled" while the word next to it asked the creator to decide. A
 * colour is read before a label is, so the row was lying first and correcting
 * itself second.
 *
 * Green now carries ONE meaning across this surface — settled — and no tint
 * spends it, because a settled row needs no tint at all. `IN_USE` and
 * `EDITOR_FINISHED` keep their green BADGES; nothing else was repainted.
 *
 * ⚠️ COLOUR IS NEVER THE ONLY CARRIER. Every tinted row also gets a solid left
 * rail (form) and the badge above says the state in words. Returned as a
 * semantic key so the component picks the token and this file stays pure.
 */
export type JobTint = "active" | "none";

export function jobTint(
  row: EditingJobRow,
  viewer: JobViewer,
  now: number = Date.now(),
): JobTint {
  const live = liveStateLine(row, viewer, now);
  if (live?.overdue) return "active";
  if (needsViewer(row.state, viewer) && row.state !== "READY_TO_SEND")
    return "active";
  if (row.state === "EDITOR_WORKING" || row.state === "REVISING") return "active";
  return "none";
}

// ═══════════════════════════════════════════════════════════════════════════
// PROGRESS
// ═══════════════════════════════════════════════════════════════════════════

/** The four real steps of one round trip. See the batchGroupId note at the top. */
export const JOB_STEP_TOTAL = 4;

/**
 * THE FOUR STEPS, NAMED.
 *
 * Owner, 2026-08-24: *"what does 4/4 done mean"*. It meant nothing, because
 * "{n}/4 done" was the badge restated as a fraction — and a bare fraction
 * printed one line under "0 clips · 0 refs" reads as a COUNT OF VIDEOS, which
 * is the one thing this bar is not (see the batchGroupId note at the top of the
 * file). The number is therefore gone from the row. What is left is a stepper
 * whose four segments are these, so it reads as a workflow.
 */
export const JOB_STEP_NAME_KEYS = [
  "list.stepName.sent",
  "list.stepName.editing",
  "list.stepName.delivered",
  "list.stepName.accepted",
] as const satisfies readonly JobsKey[];

export const JOB_STEP_NAMES = JOB_STEP_NAME_KEYS.map((k) => EN(k));

/**
 * A FINISHED JOB GETS NO PROGRESS AT ALL. The badge already says the round trip
 * is over, and a full bar beside it is the same fact a second time. This is the
 * `editingTab` boundary again rather than a fresh opinion about what finished
 * means, so the stepper can never disagree with the Done chip the row sits under.
 */
export function showJobProgress(state: CreatorEditingState): boolean {
  return editingTab(state) !== "DONE";
}

/**
 * "Step 2 of 4: Editing" — the accessible name the stepper carries.
 *
 * ⚠️ THE STEP IS `jobProgress`, NOT `jobProgress + 1`. The number that function
 * returns is the step the job is AT, and naming the one after it said
 * "Delivered" about a job the editor was still cutting. `READY_TO_SEND` is the
 * one state at zero: it is not on step one yet, so it says so rather than
 * claiming a step it has not reached.
 */
export interface JobStepMessage {
  /** "Step {done} of {total}: {name}", or the not-started sentence. */
  readonly key: JobsKey;
  readonly done: number;
  readonly total: number;
  /** The `list.stepName.*` key for the `{name}` token. */
  readonly nameKey: JobsKey;
}

export function jobStepMessage(state: CreatorEditingState): JobStepMessage {
  const done = jobProgress(state);
  return done === 0
    ? {
        key: "list.step.notStarted",
        done,
        total: JOB_STEP_TOTAL,
        nameKey: JOB_STEP_NAME_KEYS[0],
      }
    : {
        key: "list.step.at",
        done,
        total: JOB_STEP_TOTAL,
        nameKey: JOB_STEP_NAME_KEYS[done - 1],
      };
}

/** The same sentence, in English. See `jobStepMessage` for the translatable half. */
export function jobStepLabel(state: CreatorEditingState): string {
  const m = jobStepMessage(state);
  return EN(m.key, { done: m.done, total: m.total, name: EN(m.nameKey) });
}

export function jobProgress(state: CreatorEditingState): number {
  switch (state) {
    case "READY_TO_SEND":
      return 0;
    case "AWAITING_EDITOR":
    case "REVISING":
      return 1;
    case "EDITOR_WORKING":
      return 2;
    case "DELIVERED":
      return 3;
    case "IN_USE":
    case "EDITOR_FINISHED":
      return JOB_STEP_TOTAL;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// FILTER CHIPS
// ═══════════════════════════════════════════════════════════════════════════

export const JOB_FILTERS = ["ALL", "ACTIVE", "REVIEW", "DONE"] as const;
export type JobFilter = (typeof JOB_FILTERS)[number];

export const JOB_FILTER_KEY: Record<JobFilter, JobsKey> = {
  ALL: "list.filter.all",
  ACTIVE: "list.filter.active",
  REVIEW: "list.filter.review",
  DONE: "list.filter.done",
};

export const JOB_FILTER_LABEL: Record<JobFilter, string> = Object.fromEntries(
  Object.entries(JOB_FILTER_KEY).map(([f, key]) => [f, EN(key)]),
) as Record<JobFilter, string>;

/**
 * ⚠️ ACTIVE and DONE ARE THE OWNER'S TWO TABS, NOT A FRESH OPINION. They
 * delegate to `editingTab`, the 2026-08-20 boundary (the publish hold). The
 * chips add "All" and the "Ready to review" shortcut on top; they do not
 * re-decide what finished means, which is how a chip cannot disagree with the
 * label printed on the row inside it.
 */
export function matchesFilter(
  row: EditingJobRow,
  filter: JobFilter,
  viewer: JobViewer,
): boolean {
  switch (filter) {
    case "ALL":
      return true;
    case "ACTIVE":
      return editingTab(row.state) === "IN_PROGRESS";
    case "DONE":
      return editingTab(row.state) === "DONE";
    case "REVIEW":
      // "Ready to review" is DELIVERED, and it is the creator's move. On the
      // editor's side the same row is the one they are waiting to hear about.
      return row.state === "DELIVERED";
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// SORT
// ═══════════════════════════════════════════════════════════════════════════

export const JOB_SORTS = ["NEEDS_YOU", "NEWEST", "OLDEST"] as const;
export type JobSort = (typeof JOB_SORTS)[number];

export const JOB_SORT_KEY: Record<JobSort, JobsKey> = {
  NEEDS_YOU: "list.sort.needsYou",
  NEWEST: "list.sort.newest",
  OLDEST: "list.sort.oldest",
};

export const JOB_SORT_LABEL: Record<JobSort, string> = Object.fromEntries(
  Object.entries(JOB_SORT_KEY).map(([s, key]) => [s, EN(key)]),
) as Record<JobSort, string>;

/** The default, and the reason this surface exists rather than a date table. */
export const DEFAULT_JOB_SORT: JobSort = "NEEDS_YOU";

function submittedMs(row: EditingJobRow): number {
  const t = row.submittedAt ? Date.parse(row.submittedAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

/**
 * "Needs you first" is five bands, then oldest-waiting inside each band:
 *
 *   0  your move AND a real deadline is already blown
 *   1  your move
 *   2  their move AND a real deadline is already blown
 *   3  their move, still in flight
 *   4  finished, nobody owes anything
 *
 * ⚠️ BANDS 2 AND 4 ARE SEPARATE, AND THE FIRST DRAFT GOT IT WRONG. Folding
 * "not your move" into one band put a job whose delivery was 7h overdue BELOW
 * two jobs that finished last month, because the finished ones were older. A
 * blown deadline the creator cannot fix is still the next thing they need to
 * know about, and a job nobody owes anything on is the last.
 *
 * Oldest first WITHIN a band, on purpose. The point of the surface is that the
 * thing rotting longest is at the top, which a newest-first tiebreak inverts.
 *
 * Returns a NEW array. Callers hand it React state.
 */
export function sortJobs(
  rows: readonly EditingJobRow[],
  sort: JobSort,
  viewer: JobViewer,
  now: number = Date.now(),
): EditingJobRow[] {
  const out = [...rows];
  if (sort === "NEWEST") {
    return out.sort((a, b) => submittedMs(b) - submittedMs(a));
  }
  if (sort === "OLDEST") {
    return out.sort((a, b) => submittedMs(a) - submittedMs(b));
  }
  const band = (row: EditingJobRow): number => {
    const overdue = liveStateLine(row, viewer, now)?.overdue === true;
    if (needsViewer(row.state, viewer)) return overdue ? 0 : 1;
    if (editingTab(row.state) === "DONE") return 4;
    return overdue ? 2 : 3;
  };
  return out.sort((a, b) => {
    const d = band(a) - band(b);
    return d !== 0 ? d : submittedMs(a) - submittedMs(b);
  });
}

/** How many rows are this viewer's move. Drives the header count. */
export function countNeedsViewer(
  rows: readonly EditingJobRow[],
  viewer: JobViewer,
): number {
  return rows.reduce((n, r) => n + (needsViewer(r.state, viewer) ? 1 : 0), 0);
}

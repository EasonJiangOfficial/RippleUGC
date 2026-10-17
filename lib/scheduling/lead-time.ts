/**
 * lib/scheduling/lead-time.ts — HOW FAR AHEAD A POST MUST BE SCHEDULED.
 *
 * ═══ THE BOOSTED RULE (owner ruling, 2026-08-31) ═══════════════════════════
 * *"for boosted posting the scheduled posting time has to be 3 hours ahead of
 * current time"* … *"minimum"*.
 *
 * The reason is physical, not policy. A boosted post is not published by
 * Ripple: it is handed to a partner through the Google Sheet
 * (`lib/sheets/handoff-writer.ts`) and a HUMAN posts it. A boosted post
 * scheduled for ten minutes from now cannot be serviced — it does not fail
 * loudly, it simply arrives too late for anyone to act on. Three hours is the
 * lead time that makes the handoff real.
 *
 * ⚠️ THE NUMBER LIVES HERE AND NOWHERE ELSE. Both API doors that accept a
 * schedule time (`POST /api/posts`, `PATCH /api/posts/[id]`), the batch door
 * (`POST /api/posts/batch-plan`), and both compose surfaces
 * (`NewVideoComposer`, `PlannerSlideout`) read it from this module. Before
 * this file the buffer ladder was written out twice inline in the two routes
 * and mirrored a THIRD time in `lib/__tests__/scheduling-buffer.test.ts` — a
 * mirror cannot catch drift in the thing it mirrors, so that test now imports
 * {@link scheduleLeadTime} instead of re-implementing it.
 *
 * ⚠️ THIS MODULE IS PURE. No prisma, no next/server, no date library. That is
 * load-bearing: the compose surfaces are `"use client"` and must be able to
 * import the same constant the server enforces, so the earliest time the
 * picker offers and the earliest time the API accepts can never disagree.
 *
 * ⚠️ INSTANTS, NEVER WALL-CLOCK STRINGS. Everything here is epoch
 * milliseconds. "Three hours from now" is the same three hours for a creator
 * in Auckland, a creator in Los Angeles, and across a DST boundary; comparing
 * `"2026-08-31T14:00"` strings would be wrong for all three.
 */

/**
 * The boosted rail's minimum lead time: 3 hours, as milliseconds.
 * Owner ruling 2026-08-31 — see the module docblock for why it is 3 and not a
 * number someone can tune down without reading this.
 */
export const BOOSTED_MIN_LEAD_MS = 3 * 60 * 60 * 1000;

/**
 * A HELD Boosted post must be approved this long before its earliest
 * per-platform posting time (Swello's jittered time), or it is cancelled at
 * Swello (lib/swello/approval-deadline.ts). Owner 2026-10-17: "if permission
 * is not giving until 3 hours before posting time then u can cancel swello".
 * Swello locks 2h before, so the cancel sweep has a full hour.
 */
export const APPROVAL_DEADLINE_LEAD_MS = 3 * 60 * 60 * 1000;
/** Swello jitters each account up to ±60 min; an unknown jittered time is
 * assumed to be the earliest it could be. */
export const SWELLO_MAX_JITTER_MS = 60 * 60_000;

/** The same value in minutes, for `DateTimePicker`'s `minLeadMinutes` prop. */
export const BOOSTED_MIN_LEAD_MINUTES = BOOSTED_MIN_LEAD_MS / 60_000;

/**
 * Slack on top of the 4-hour held floor. At exactly 4h, Swello's full -60 min
 * jitter puts the approval cutoff at the save instant, so the post is past it
 * within the minutes it takes to reach Swello. 10 minutes keeps a real window.
 */
export const HELD_BOOSTED_SAFETY_MARGIN_MS = 10 * 60_000;

/**
 * A HELD Boosted post (creator's "Require approval", or a brand gate) must be
 * at least this far away when a save creates it or moves it: 4 hours, plus
 * HELD_BOOSTED_SAFETY_MARGIN_MS. The copy says "at least 4 hours" and names
 * the earliest allowed time, which already includes the margin.
 *
 * Approval closes APPROVAL_DEADLINE_LEAD_MS before the earliest posting time,
 * and Swello may post up to SWELLO_MAX_JITTER_MS early, so a held post nearer
 * than this has its cutoff already passed at save. It used to be sent,
 * charged, then cancelled and refunded about 3 minutes later (#1795 only made
 * that honest). Ruling 2026-10-17: refuse it up front instead, before anything
 * is sent or charged. Unheld Boosted posts keep the 3-hour minimum.
 */
export const HELD_BOOSTED_MIN_LEAD_MS = APPROVAL_DEADLINE_LEAD_MS + SWELLO_MAX_JITTER_MS + HELD_BOOSTED_SAFETY_MARGIN_MS;
export const HELD_BOOSTED_MIN_LEAD_MINUTES = HELD_BOOSTED_MIN_LEAD_MS / 60_000;
/** The refusal code for a held Boosted time under HELD_BOOSTED_MIN_LEAD_MS. */
export const BOOSTED_HELD_MIN_LEAD_CODE = "BOOSTED_HELD_MIN_LEAD_TIME";

/**
 * How much of the 3 hours the steps AFTER the door may see used up: Swello
 * authorization, the dispatcher's send, and the pending retry sweep.
 *
 * Owner, 2026-10-16: *"nothing was sent to swello"*. The picker offered the
 * earliest slot, now + 3h; the save passed the door; authorization ran 0.2 s
 * later, measured 2h59m59.8s and refused LEAD_TIME. Nothing was logged and
 * nothing retried, so the post never reached the posting partner. The door
 * keeps the owner's 3-hour rule exactly; the later checks allow the seconds
 * (or, for a retry, minutes) a saved post takes to reach them.
 */
export const BOOSTED_PIPELINE_GRACE_MS = 5 * 60 * 1000;

/** The lead a boosted post must still have once it is past the door. */
export const BOOSTED_PIPELINE_MIN_LEAD_MS = BOOSTED_MIN_LEAD_MS - BOOSTED_PIPELINE_GRACE_MS;

/** What decides the buffer. Every field is optional except the rail. */
export interface LeadTimeInput {
  /** True when this post goes out on the BOOSTED (partner) rail. */
  readonly boosted: boolean;
  /** A held post publishes through a 5-minute release buffer once approved. */
  readonly needsApproval?: boolean;
  /** "Publish as soon as the queue can pick it up." Never honoured on boosted. */
  readonly postNow?: boolean;
}

export interface LeadTime {
  /** Minimum milliseconds between now and the scheduled instant. */
  readonly ms: number;
  /** Human phrase for the refusal, e.g. "3 hours". */
  readonly label: string;
  /** True for a HELD Boosted post: the refusal names the approval cutoff. */
  readonly heldBoosted?: boolean;
}

/**
 * The buffer a schedule request must clear.
 *
 * BOOSTED WINS OVER EVERYTHING, `postNow` INCLUDED. "Post now" on the boosted
 * rail is not a fast path, it is a request nobody can fulfil — there is no
 * queue to pick it up, only a person who has not been told yet. So the boosted
 * branch is first and there is no way past it.
 */
export function scheduleLeadTime(input: LeadTimeInput): LeadTime {
  if (input.boosted) {
    return input.needsApproval
      ? { ms: HELD_BOOSTED_MIN_LEAD_MS, label: "4 hours", heldBoosted: true }
      : { ms: BOOSTED_MIN_LEAD_MS, label: "3 hours" };
  }
  // Approval reserves real lead time up front and ignores postNow.
  if (input.needsApproval) return { ms: 5 * 60 * 1000, label: "5 minutes" };
  // Otherwise just enough for BullMQ to pick the publish job up.
  if (input.postNow) return { ms: 10 * 1000, label: "10 seconds" };
  return { ms: 30 * 1000, label: "30 seconds" };
}

/** The earliest instant this lead time allows, as epoch milliseconds. */
export function earliestScheduleMs(lead: LeadTime, nowMs: number): number {
  return nowMs + lead.ms;
}

/**
 * The refusal, which must TELL THE CREATOR WHAT TO DO rather than just say no.
 *
 * `formatInstant` is how the caller renders the earliest valid time. A browser
 * passes a local-timezone formatter, because it knows the creator's zone. The
 * server does not, so it omits the argument and gets Eastern wall time with
 * "ET" (`easternInstant`), the zone Boosted posting runs in. Never a UTC ISO
 * instant: creators read this sentence (K20, 2026-10-17).
 */
export function leadTimeRefusal(
  lead: LeadTime,
  nowMs: number,
  formatInstant: (ms: number) => string = easternInstant,
): string {
  const when = formatInstant(earliestScheduleMs(lead, nowMs));
  if (lead.heldBoosted) return HELD_BOOSTED_LEAD_RULE + ` Pick ${when} or later.`;
  return lead.ms >= BOOSTED_MIN_LEAD_MS
    ? `Boosted posts are delivered by a partner, so they need ${lead.label} of ` +
        `lead time. Pick ${when} or later.`
    : `Posts must be scheduled at least ${lead.label} in the future. ` +
        `Pick ${when} or later.`;
}

/** The rule, in the creator's words. Never names the posting partner. */
export const HELD_BOOSTED_LEAD_RULE =
  "Approval closes 3 hours before a Boosted post goes out, so a post that needs approval must be at least 4 hours away.";

/** An instant as Eastern wall time, e.g. "Oct 17, 4:10 PM ET". Intl only. */
export const easternInstant = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(ms) + " ET";

/**
 * THE ONE SERVER CHECK for a held Boosted time, shared by every save door
 * (POST /api/posts, PATCH /api/posts/[id] and its Change Time / approval
 * toggle branches, the never-sent reschedule). The composer and the slideout
 * reach the same number through `scheduleLeadTime({ boosted, needsApproval })`.
 * Returns the 400 body when `atMs` is under HELD_BOOSTED_MIN_LEAD_MS (4h10m)
 * from `nowMs`, else null. Exactly the floor is accepted, like the 3-hour door.
 * The sentence names the earliest allowed time in ET (the server has no zone).
 */
export function heldBoostedLeadRefusal(
  atMs: number,
  nowMs: number,
): { error: string; code: typeof BOOSTED_HELD_MIN_LEAD_CODE; earliestAt: string } | null {
  if (atMs - nowMs >= HELD_BOOSTED_MIN_LEAD_MS) return null;
  const lead = scheduleLeadTime({ boosted: true, needsApproval: true });
  return {
    error: leadTimeRefusal(lead, nowMs),
    code: BOOSTED_HELD_MIN_LEAD_CODE,
    earliestAt: new Date(earliestScheduleMs(lead, nowMs)).toISOString(),
  };
}

/**
 * ═══ THE SAME WINDOW, SEEN FROM THE OTHER END: THE CHANGE FREEZE ═══════════
 *
 * `BOOSTED_MIN_LEAD_MS` above refuses to SCHEDULE a boosted post less than three
 * hours out, because there is no time to hand it to a person. This is that one
 * fact read backwards: once a scheduled boosted post is inside those same three
 * hours the person ALREADY HAS IT, so it can no longer be cancelled, deleted,
 * moved, or pulled off the partner rail.
 *
 * ⚠️ DERIVED, NEVER RETYPED. This used to be its own `3 * 60 * 60 * 1000`
 * literal in `lib/scheduling/destination.ts` — a second copy of the number that
 * could drift from the first. `destination.ts` now re-exports these two, so the
 * whole product still imports the freeze from wherever it always did.
 *
 * ⚠️ AND IT LIVES HERE BECAUSE THIS MODULE IS PURE. `destination.ts` imports
 * prisma, so no `"use client"` surface can read it — which is exactly why the
 * planner could offer a Delete button the server was always going to refuse.
 */
export const BOOSTED_CHANGE_FREEZE_MS = BOOSTED_MIN_LEAD_MS;

/**
 * ═══ AND THE WINDOW HAS A FLOOR, NOT ONLY A CEILING (boosted-rail-03 /
 *     boosted-writeback-06, owner ruling 2026-09-05) ═════════════════════════
 *
 * Owner, verbatim: *"If the staff doesn't post, then unfreeze the thing and
 * allow them to reschedule. Obviously for 3 hours ahead of the relative time,
 * at least. That's the minimum. Any time after that works."*
 *
 * The freeze used to be open-ended below: `scheduledAt - now` is negative once
 * the slot passes, negative is "inside the window", so a boosted post staff
 * never posted was frozen FOREVER. On the lane a SHEET_WRITTEN post **30 days**
 * past its slot answered 409 to cancel, reschedule, un-boost and delete alike,
 * with copy naming a go-live time a month in the past, while its 0.5xN credits
 * stayed charged and no path gave them back. That is the BLOCKER rubric line
 * exactly: a user stuck with no way forward and nothing true telling them.
 *
 * This 24-hour grace remains for campaign-wide unboost. Individual post
 * changes now release strictly after the slot and require the route's fresh
 * Sheet check. Do not apply that relaxation to a whole campaign.
 *
 * ⛔ THE CLOCK IS NOT THE WHOLE ANSWER, AND MUST NOT BE READ AS ONE. This says
 * "a manual change may be requested", never "nobody posted it". Whether
 * staff ANSWERED is a fact only the sheet's `post_link` column holds, and this
 * module is pure by contract (a `"use client"` planner imports it), so it cannot
 * ask. `app/api/posts/[id]/route.ts` asks — see `staffSheetAnswerForPost` — and
 * refuses cancel/delete/reschedule on an answered row whatever this returns.
 */
export const BOOSTED_FREEZE_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * The instant a boosted post stopped being changeable, or `null` if it is still
 * open (or was never on the partner rail, or its slot passed long enough ago
 * that nobody can still be mid-post).
 *
 * ⚠️ THIS IS INSTANT ARITHMETIC, AND THAT IS DELIBERATE — IT IS *WHY* IT IS
 * DST-CORRECT, NOT A GAP IN IT. "Three hours before an instant" is a DURATION
 * between two instants, and `Date.getTime()` is UTC milliseconds, so no timezone
 * participates and none can distort it. DST changes the WALL-CLOCK LABEL of an
 * instant, never the distance between two of them.
 *
 * Converting to `America/New_York` wall time and subtracting there is what WOULD
 * break: across the spring-forward transition the wall clock jumps an hour, so a
 * post at 03:30 EDT would read 3.0 wall-hours from 23:30 EST the night before
 * while being only 2.0 real hours away — unfreezing a post a human is already
 * holding. `handoff-content-sync.test.ts` and the unit's own DST cases pin the
 * real-duration behaviour on both transitions.
 *
 * (`utcToEtCells` is still the right tool for TELLING the creator when the
 * freeze began — that is a wall-clock label, which is exactly what it makes.)
 *
 * Once the slot has passed, release the clock gate so the server can check
 * whether staff actually posted. An unknown or answered Sheet still blocks
 * the change there; the UI alone never authorizes a mutation.
 */
export function boostedChangeFrozenFrom(
  post: { premiumRail: boolean; scheduledAt: Date | null },
  now: Date = new Date(),
): Date | null {
  if (!post.premiumRail || !post.scheduledAt) return null;
  // Strictly LESS than the window: at exactly T-3h the creator may still change
  // it, matching "they should be able to change the posting time 3 hours before".
  if (post.scheduledAt.getTime() - now.getTime() >= BOOSTED_CHANGE_FREEZE_MS) {
    return null;
  }
  // Once the slot has passed the creator may request a change. The route
  // still requires a fresh, confirmed unanswered Sheet read before mutation.
  // Campaign-wide unboost retains its separate grace and safety checks.
  if (now.getTime() > post.scheduledAt.getTime()) {
    return null;
  }
  return new Date(post.scheduledAt.getTime() - BOOSTED_CHANGE_FREEZE_MS);
}

/**
 * ═══ THE UI HALF: WHY A DELETE BUTTON IS DEAD BEFORE IT IS PRESSED ═════════
 *
 * The refusal itself is server-side and stays that way (`boostedFreezeResponse`
 * in `app/api/posts/[id]/route.ts` answers 409 to PATCH-cancel, PATCH-reschedule,
 * PATCH-unboost and DELETE alike). This exists ONLY so the planner can grey the
 * control out first — the planner deletes OPTIMISTICALLY, so without it the row
 * vanished, the DELETE came back 409, and the row snapped back with a toast.
 *
 * Returns the sentence to show, or `null` when the control is free to act.
 * Reads the same two fields as the server's clock (`boostedChangeFrozenFrom`),
 * plus one fact: a posting-partner post with NO target still scheduled (every
 * one refused, failed or cancelled, as after the approval-deadline cancel) is
 * not with the partner, so "Our partner already has it" would be false (K20).
 * The route's partner doors (the Swello branches of DELETE and PATCH) answer
 * before the clock freeze, so the server already lets that Delete through.
 * Targets with no status fail closed (the lock stays).
 *
 * Takes the wire shape (`scheduledAt` as an ISO string) because that is what a
 * planner row holds; a `Date` is accepted too so a server caller can share it.
 */
export function boostedFreezeLockReason(
  post: {
    premiumRail?: boolean | null;
    scheduledAt?: string | Date | null;
    publishTransport?: string | null;
    /** `object`, not `{ status? }`: a calendar row's targets carry no status. */
    targets?: ReadonlyArray<object> | null;
  },
  now: Date = new Date(),
): string | null {
  if (
    (post.publishTransport === "SWELLO" || post.publishTransport === "SWELLO_PENDING") &&
    post.targets?.length &&
    post.targets.every(t => "status" in t && (t.status === "FAILED" || t.status === "CANCELLED"))
  ) return null;
  const at =
    post.scheduledAt == null
      ? null
      : post.scheduledAt instanceof Date
        ? post.scheduledAt
        : new Date(post.scheduledAt);
  if (at && Number.isNaN(at.getTime())) return null;
  const frozenFrom = boostedChangeFrozenFrom(
    { premiumRail: post.premiumRail === true, scheduledAt: at },
    now,
  );
  return frozenFrom ? BOOSTED_FREEZE_LOCK_COPY : null;
}

/**
 * One sentence, in the words the planner already uses ("boosted", "partner"),
 * saying the true thing: the post is out of Ripple's hands, not merely refused.
 *
 * ⛔ NO EM DASH. `__tests__/design/interaction-contract.test.ts` forbids them in
 * user-visible copy; a colon does the same job.
 */
export const BOOSTED_FREEZE_LOCK_COPY =
  "This boosted post is in its final 3-hour posting window. Our partner already has it, so changes are locked until the slot has passed.";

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

/** The same value in minutes, for `DateTimePicker`'s `minLeadMinutes` prop. */
export const BOOSTED_MIN_LEAD_MINUTES = BOOSTED_MIN_LEAD_MS / 60_000;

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
    return { ms: BOOSTED_MIN_LEAD_MS, label: "3 hours" };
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
 * server does not, so it omits the argument and the message falls back to the
 * ISO instant — unambiguous, if less friendly. Either way the number the
 * creator needs is IN the sentence.
 */
export function leadTimeRefusal(
  lead: LeadTime,
  nowMs: number,
  formatInstant?: (ms: number) => string,
): string {
  const earliest = earliestScheduleMs(lead, nowMs);
  const when = formatInstant
    ? formatInstant(earliest)
    : new Date(earliest).toISOString();
  return lead.ms >= BOOSTED_MIN_LEAD_MS
    ? `Boosted posts are delivered by a partner, so they need ${lead.label} of ` +
        `lead time. Pick ${when} or later.`
    : `Posts must be scheduled at least ${lead.label} in the future. ` +
        `Pick ${when} or later.`;
}

/**
 * Ask-agent FALLBACK LADDER — what to do when the tightest scope does not hold
 * enough videos.
 *
 * ─── The report that started it (owner, 2026-08) ────────────────────────────
 * The owner asked *"Add 7 videos to Phrasly from the top trending Ai tool
 * videos this week"* and got back *"We have nothing from this week yet … I
 * prepared 7 older videos"* — retrieval had silently reached back to JUNE for a
 * "this week" question, and said so only in prose. The ruling:
 *
 *   "do you have any fallbacks for planning out videos and adding them if
 *    theres no vids from other people in the same campaign or niche? if it's
 *    campaign then revert to vds in the niche, if niche is out revert to
 *    adapted scripts from popular videos in other niches, with time stamps if
 *    theres no vids within the day go to week, week go to 2 weeks, ect …
 *    if theres some videos that meet qualificatoins but not enough vids, use
 *    the vids that do meet qualifications and the amount that dont do what i
 *    said earlier and expand the scope in whatever direction is needed"
 *
 * ─── TWO INDEPENDENT AXES ───────────────────────────────────────────────────
 * SUBJECT, narrowing → widening:
 *   1. `deal`           — videos from creators attached to the named UGC deal,
 *                         narrowed further by a niche when the question named
 *                         one ("Phrasly videos from the Ai tool niche")
 *   2. `deal-any-niche` — the SAME deal with that niche narrowing dropped.
 *                         Exists ONLY when a niche narrowed the deal rung; see
 *                         {@link buildAskSubjectLadder}.
 *   3. `niche`          — videos in the deal's (or the question's) niche
 *   4. `cross-niche`    — popular videos from OTHER niches, retrieved as
 *                         material to ADAPT, never as in-niche examples. A
 *                         different KIND of result, labelled as such everywhere
 *                         it surfaces.
 *   (`any` is the degenerate case: the question named no deal and no niche, so
 *   there was never a subject narrowing to relax.)
 *
 * ─── ⛳ WHY `deal-any-niche` EXISTS (owner report, 2026-08-24) ──────────────
 * *"Add 7 videos to Phrasly from the top trending Ai tool videos this week"*
 * came back with five videos from three OTHER brands' campaigns, and the owner
 * said *"I know theres definitly more creators and videos going viral for
 * phrasly"*. They were right, and it was measured: the Phrasly creators held
 * 117 videos posted that week, topping out at 659,100 views, and NONE was
 * retrieved.
 *
 * The mechanism: "Ai tool" resolved to a niche, and the niche is stored on the
 * CREATOR (`PublicCreator.popularNicheId`), not on the video. Thirteen of
 * Phrasly's fifteen creators are tagged Study, so `campaign AND niche` matched
 * exactly ONE creator, who had posted nothing that week. The deal rung walked
 * its entire time ladder empty and the subject rung then gave up the CAMPAIGN
 * while keeping the NICHE — which is backwards, and this file already says so
 * two paragraphs down: the deal is what the content has to be about.
 *
 * So the deal gets a second, wider pass before it is surrendered. A niche the
 * creator typed is a preference INSIDE their deal; it is not a co-equal filter
 * entitled to empty it.
 *
 * TIME, narrowing → widening: the window the creator actually named, then the
 * {@link ASK_TIME_LADDER_DAYS} trailing windows wider than it, then no window
 * at all. A window the creator STATED is rung 0 — "since July" is their scope,
 * not a rung — and every step past it is a fallback that must be reported.
 *
 * ─── ⛳ TIME RELAXES BEFORE SUBJECT, AND THAT IS A RULE, NOT A COINCIDENCE ───
 * "whatever direction is needed" leaves the order to us, so it is stated here
 * once: within one subject rung the whole time ladder is walked before the
 * subject rung moves. A slightly older video from the creator's OWN deal is a
 * better model to copy than a fresh video from somebody else's — the deal is
 * what the content has to be about, while the date is a freshness preference.
 * Inverting this would answer "7 videos for Phrasly this week" with six
 * strangers' videos posted on Tuesday.
 *
 * ─── ⛔ PARTIAL FILL ONLY WHEN A COUNT WAS STATED ────────────────────────────
 * The ladder climbs to reach a count the creator NAMED
 * (./ask-intent.ts#parseAskRequestedCount). It does NOT climb to reach
 * ./ask.ts#RETRIEVAL_K, which is a default ceiling and not a target: almost
 * every ask retrieves fewer than eight items, so treating 8 as a goal would
 * fire the whole ladder — and its queries — on essentially every question.
 * With no stated count the ladder keeps its historical behaviour exactly: it
 * advances only when a rung came back EMPTY.
 *
 * Pure — no Prisma, no network, no `Date.now()` unless the caller declines to
 * pass `now` — exactly like its siblings ./ask-time.ts and ./ask-intent.ts, so
 * every rule below is unit-testable without a database.
 */
import {
  describeAskTimeWindow,
  trailingAskTimeWindow,
  type AskTimeWindow,
} from "./ask-time";

/** Milliseconds in one day. */
const DAY_MS = 86_400_000;

/**
 * Which SUBJECT scope a retrieved video came from.
 *
 * `"cross-niche"` is the one that is not merely wider but DIFFERENT: those
 * videos are not examples of the creator's niche, they are material to adapt
 * into it, and every surface that renders a citation says so.
 */
export type AskSubjectRung =
  | "deal"
  | "deal-any-niche"
  | "niche"
  | "cross-niche"
  | "any";

/**
 * The TIME ladder, in days, widening.
 *
 * The owner named "day → week → 2 weeks, ect"; the "ect" is spelled out here
 * rather than left to the next reader: a month, a quarter, a year, and then no
 * window at all (the pre-existing final rung — see
 * ./ask.ts#retrieveVideosWithRelaxations). Only entries STRICTLY WIDER than
 * the window the creator named are used, so "this week" never falls back to
 * "today".
 */
export const ASK_TIME_LADDER_DAYS: readonly number[] = [1, 7, 14, 30, 90, 365];

/**
 * Hard cap on how many retrieval probes one ask may spend climbing.
 *
 * 20 is sized to LET THE FULL LADDER RUN, not to cut it short: 3 subject rungs
 * × 6 time rungs is 18 for the widest real case ("this week" → 14d, 30d, 90d,
 * 365d, no window), plus room for the one transcript retry a script question
 * can spend. A cap of 12 was tried first and silently amputated the
 * `cross-niche` rung — the ladder reached its budget inside the niche rung and
 * the adaptation fallback the owner asked for never ran.
 *
 * The cap is a backstop against a pathological scope, never the cost control.
 * The real cost controls are that the ladder stops the moment the count is met,
 * that a question with no stated count only advances past an EMPTY rung, and
 * that all 20 probes share ONE embedding (./search.ts#SearchFilters.embedding).
 * Every probe past the first only runs because the previous one returned zero
 * rows, i.e. on a corpus that would otherwise have answered nothing at all.
 */
export const ASK_MAX_LADDER_PROBES = 20;

/**
 * Build the TIME ladder for a question.
 *
 * `stated` is the window ./ask-time.ts parsed out of the question, or null when
 * the question named no time at all.
 *
 * ⚠️ NULL IS THE LOAD-BEARING CASE, and it returns a ONE-rung ladder holding
 * `null`. A question with no time cue must retrieve exactly as it did before
 * any of this existed — inventing a "today first" rung for it would narrow an
 * untimed question, which is the same defect ./ask-time.ts exists to remove,
 * mirrored.
 */
export function buildAskTimeLadder(
  stated: AskTimeWindow | null,
  options: { now?: Date } = {},
): ReadonlyArray<AskTimeWindow | null> {
  if (!stated) return [null];
  const statedDays = (stated.end.getTime() - stated.start.getTime()) / DAY_MS;
  const wider = ASK_TIME_LADDER_DAYS.filter((d) => d > statedDays).map((d) =>
    trailingAskTimeWindow(d, {
      now: options.now,
      tzOffsetMinutes: stated.tzOffsetMinutes,
    }),
  );
  // The final rung is NO window: the pre-existing behaviour, kept as the last
  // resort rather than replaced by the 365-day rung, so a corpus whose only
  // matching videos are two years old is still reachable.
  return [stated, ...wider, null];
}

/**
 * Build the SUBJECT ladder for a question, narrowest first.
 *
 * `hasDeal` / `hasNiche` describe what scope resolution actually produced — a
 * deal the caller owns, and a niche either named in the prose or derived from
 * that deal's attached creators (./ask.ts#deriveCampaignNicheScope).
 *
 * A question that narrowed NOTHING gets the one-rung `["any"]` ladder: there is
 * no scope to relax, so there is no fallback to report and nothing to label.
 */
export function buildAskSubjectLadder(scope: {
  hasDeal: boolean;
  hasNiche: boolean;
  /**
   * TRUE when a niche is ALSO narrowing the deal rung — i.e. the question
   * named (or the filter UI supplied) a specific niche, so rung 0 is
   * `campaign AND niche` rather than `campaign`. Inserts `deal-any-niche`
   * between the deal and the niche rung so the campaign is relaxed LAST, not
   * first. See the `deal-any-niche` note in this file's header.
   *
   * Absent/false leaves the ladder byte-identical to what it was: a deal with
   * no niche narrowing has nothing to drop, and a second identical probe would
   * be pure cost.
   */
  nicheNarrowsDeal?: boolean;
}): readonly AskSubjectRung[] {
  const rungs: AskSubjectRung[] = [];
  if (scope.hasDeal) rungs.push("deal");
  if (scope.hasDeal && scope.nicheNarrowsDeal) rungs.push("deal-any-niche");
  if (scope.hasNiche) rungs.push("niche");
  // Cross-niche exists only as a widening OF something. With no deal and no
  // niche the retrieval was already corpus-wide, and calling that "adapted
  // from other niches" would be a claim about a comparison never made.
  if (rungs.length > 0) rungs.push("cross-niche");
  return rungs.length > 0 ? rungs : ["any"];
}

/** Names for rendering a rung, supplied by the retrieval layer. */
export interface AskRungNames {
  /** `Campaign.name` as the caller's own row spells it, or null. */
  dealName?: string | null;
  /** Niche display name(s) the niche rung was scoped to. */
  nicheNames?: readonly string[];
}

/**
 * The SHORT human label for one rung — the chip on the proposal card and the
 * per-citation provenance the creator reads.
 *
 * Deliberately renders the same string everywhere so the chat answer, the
 * Sources rail and the confirm card cannot disagree about where a video came
 * from.
 */
/**
 * What joins the subject half of a rung label to its window half. Named
 * because {@link describeAskFallback} splits on it to swap the short window
 * label for the dated one.
 */
export const RUNG_LABEL_SEPARATOR = " · ";

export function askRungLabel(
  subject: AskSubjectRung,
  window: AskTimeWindow | null,
  names: AskRungNames = {},
): string {
  const niches =
    names.nicheNames && names.nicheNames.length > 0
      ? names.nicheNames.join(", ")
      : null;
  const subjectPart =
    subject === "deal"
      ? names.dealName
        ? `${names.dealName} deal`
        : "your UGC deal"
      : subject === "deal-any-niche"
        ? names.dealName
          ? `${names.dealName} deal, any niche`
          : "your UGC deal, any niche"
        : subject === "niche"
          ? niches
            ? `${niches} niche`
            : "your niche"
          : subject === "cross-niche"
            ? "adapted from other niches"
            : "all popular creators";
  const timePart = window ? window.label : "any time";
  return `${subjectPart}${RUNG_LABEL_SEPARATOR}${timePart}`;
}

/** One rung that actually contributed videos, in the order it was drawn from. */
export interface AskFallbackRung {
  readonly subject: AskSubjectRung;
  /** `describeAskTimeWindow` of the rung's window, or null for "any time". */
  readonly time: string | null;
  /** The short label — see {@link askRungLabel}. */
  readonly label: string;
  /** How many retrieved videos came from this rung. */
  readonly count: number;
}

/**
 * The structured account of a climb — the "say what you did" half of the
 * feature, as DATA rather than prose.
 *
 * Present on {@link import("./ask").AskRetrievalContext} ONLY when a fallback
 * actually happened (more than one rung contributed, or the ladder ran out
 * short). A retrieval that answered from rung 0 carries no report, because a
 * ladder that never moved is not news.
 */
export interface AskFallbackReport {
  /** The count the creator asked for, when they named one. */
  readonly requested: number | null;
  /** How many videos the climb actually produced. */
  readonly delivered: number;
  /** Every contributing rung, tightest first. */
  readonly rungs: readonly AskFallbackRung[];
  /** True when the ladder was exhausted before the stated count was met. */
  readonly short: boolean;
  /** True when any video came from the `cross-niche` (adaptation) rung. */
  readonly adapted: boolean;
  /**
   * True when ANY video came from a rung other than rung 0 — the exact deal and
   * the exact window the creator named.
   *
   * ⛳ NOT the same as `rungs.length > 1`, and the difference is a real case
   * found against production data: *"Add 12 videos to Phrasly from the best
   * videos today"* has nothing posted today, so ALL twelve come from ONE wider
   * rung. That is a single-rung result and a total fallback at the same time.
   * Reporting only on `rungs.length > 1` left every one of those twelve
   * citations with no provenance to render.
   */
  readonly relaxed: boolean;
  /**
   * How many of the delivered videos had to be drawn PAST the per-creator cap
   * (./diversify.ts#MAX_ASK_VIDEOS_PER_CREATOR) because the scope held no other
   * creator to reach for. 0 on a healthy set.
   *
   * ⛳ This is the CAP's honesty channel, and it is on the same report as the
   * rung breakdown on purpose. Diversity is the third constraint on one
   * selection, alongside subject and time — a second, competing "by the way,
   * the creators repeat" mechanism would let the two disagree about the same
   * set of videos.
   */
  readonly pastCreatorCap: number;
}

/**
 * Whether a climb produced anything worth reporting.
 *
 * Rung 0 meeting the count is the normal case and says nothing new. Anything
 * else — a second rung, a single rung one step out, or a short answer — is
 * exactly what the creator must be told.
 */
export function isReportableAskFallback(report: AskFallbackReport): boolean {
  // ⛔ ZERO RUNGS IS THE EMPTY CORPUS, NOT A SHORT CLIMB. Nothing was retrieved
  // at ANY scope, so nothing fell back — that is the pre-existing "no data"
  // case, owned by the route's own `corpusEmpty` flag. Without this guard the
  // scope note opened an empty-corpus answer with "retrieval FELL BACK … the
  // set below is MIXED:" followed by nothing, which is both false and unreadable.
  if (report.rungs.length === 0) return false;
  return report.relaxed || report.short || report.pastCreatorCap > 0;
}

/**
 * The prose the scope note carries for a climb.
 *
 * Threaded into ./ask-intent.ts#describeAskScope — the SAME note that already
 * declares the entity narrowing, the deal, the applied time filter and the
 * count ceiling — rather than emitted as a second, competing declaration.
 */
export function describeAskFallback(report: AskFallbackReport): string {
  const total = report.delivered;
  const breakdown = report.rungs
    .map((r) => {
      // The label already names the window ("Candle deal · the last 90 days")
      // and `time` names it AGAIN with its exact dates. Swap rather than
      // append, or the sentence reads "the last 90 days (the last 90 days
      // (2026-05-26 to 2026-08-23))" — measured against production data.
      const scope = r.time
        ? `${r.label.split(RUNG_LABEL_SEPARATOR)[0]}${RUNG_LABEL_SEPARATOR}${r.time}`
        : r.label;
      return `${r.count} of ${total} from ${scope}`;
    })
    .join("; ");
  const parts = [
    `The tightest scope did not hold enough videos, so retrieval FELL BACK ` +
      `down a stated ladder and the set below is MIXED: ${breakdown}. Say ` +
      `which items came from which scope — one short clause per group is ` +
      `enough — and never present a fallback item as if it came from the ` +
      `scope that was asked for.`,
  ];
  if (report.adapted) {
    parts.push(
      `Items labelled "adapted from other niches" are NOT examples from the ` +
        `creator's niche and must never be presented as such. They are ` +
        `material to ADAPT: take what makes each one work and rewrite it for ` +
        `this creator's deal and niche, stating plainly that it is an ` +
        `adaptation of a video from a different niche.`,
    );
  }
  if (report.pastCreatorCap > 0) {
    parts.push(
      `${report.pastCreatorCap} of the ${total} videos below are EXTRA videos ` +
        `from a creator already represented — even fully widened, this scope ` +
        `does not hold enough DIFFERENT creators to fill the ask. Say that the ` +
        `set leans on a small number of accounts, and do NOT present it as a ` +
        `broad read of what is working across the niche.`,
    );
  }
  if (report.short && report.requested !== null) {
    parts.push(
      `Even fully widened, the corpus holds only ${total} of the ` +
        `${report.requested} videos asked for. Say so plainly rather than ` +
        `padding the list or repeating an item.`,
    );
  }
  return parts.join(" ");
}

/** Re-exported so a consumer needs one import for the whole ladder vocabulary. */
export { describeAskTimeWindow };

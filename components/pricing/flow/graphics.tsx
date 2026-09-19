"use client";

/**
 * THE RESULT CHAPTER'S GRAPHICS — every explainer that used to be a sentence.
 *
 * Owner, 2026-09-04, reading the first build of the chapter: *"all this is too
 * wordy it needs to be expressed with graphics and ui better"* and *"and
 * more"*. What he was pointing at was a beat made of bullet lists: six lines
 * about boosted deals, three about where the extra videos come from, two boxes
 * of "what each plan saves you". Every fact in them was true and derived; the
 * form of it was a paragraph wearing a tick.
 *
 * So each one became a picture that CARRIES its numbers, with at most one line
 * of copy above it. The rule this file is written to, and the one to judge a
 * change here by: **if a viewer has to read a sentence to understand the
 * graphic, the graphic failed.**
 *
 * ═══ WHAT THESE ARE NOT ════════════════════════════════════════════════════
 * No canvas, no chart library, no new dependency — divs and one inline SVG
 * path set that already ships (`components/ui/PlatformIcon`). A landing page
 * that pulls a charting bundle to draw four bars has bought a megabyte to say
 * "18".
 *
 * ═══ EVERY NUMBER ARRIVES AS A PROP, AND IS NEVER COMPUTED HERE ════════════
 * The beats derive from `computePlanVideoDay`, `creditBreakdown` and
 * `recommendPlan`; this file draws what it is handed. That is what stops a
 * graphic and the sentence beside it quoting two different figures, which is
 * the single failure mode a "graphics, not prose" rebuild invites.
 *
 * ═══ COLOUR, RADIUS, MOTION ════════════════════════════════════════════════
 * Tokens only. This surface is the loud (Klein / navy) plate, so the whole
 * vocabulary is `--loud-text`, `--loud-muted`, `--loud-link`, `--loud-border`,
 * `--loud-hairline` and white alphas mixed with `color-mix` (Tailwind cannot
 * slash-alpha a `var()`, and `__tests__/design/opacity-modifier-on-var-is-
 * dead-css.test.ts` is the guard that says so). Radius comes from the five
 * named tokens.
 *
 * MOTION: none of its own. Every graphic is a direct child of the reveal
 * screen, so app/globals.css's `flow-part-in` stagger carries it in on the
 * water move's own beat, and the reduced-motion block that kills that stagger
 * kills this too. ⛔ Do not add a transition here: "one water move per Next"
 * (DESIGN.md, "The typeform is the floor") is a budget, not a default.
 */
/*
 * ⛔ `YouTubeIcon` FROM components/ui/PlatformIcon IS DELIBERATELY NOT USED
 * HERE, and it is the one place in this file that reaches past a token. That
 * component hard-codes `fill="#FF0000"` on purpose (its own comment says so:
 * "so the badge always renders correctly on any background"), which is right
 * for a connected-account badge and wrong on the Klein plate, where a brand
 * red is the only non-token colour on the screen. lucide's `Youtube` and
 * `Instagram` are stroked and take `currentColor`, so the three marks read as
 * one set. `TikTokIcon` has no lucide equivalent and IS `currentColor`; it is
 * drawn a size smaller because a filled glyph carries more optical weight than
 * a stroked one at the same box.
 */
import {
  Check,
  ArrowRight,
  Scissors,
  Radio,
  Play,
  Instagram,
  Youtube,
} from "lucide-react";
import { TikTokIcon, FacebookIcon } from "@/components/ui/PlatformIcon";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
import type { VideoLeg } from "@/lib/landing/earnings-flow";

/* ══════════════════════════════════════════════════════════════════════════
   SHARED SCAFFOLDING
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * One graphic's heading.
 *
 * ⛳ IT WAS A MONO MICRO EYEBROW (`font-mono text-micro font-semibold uppercase
 * tracking-[0.18em]`, 11px caps) UNTIL 2026-09-05. Owner, pointing at these:
 * *"make the text bigger for these headings"*.
 *
 * ⚠️ AND THE SIZE WAS ONLY HALF OF IT. On the same pass the labels became
 * SENTENCES — *"Amount of videos you make a day"*, *"UGC deals you can
 * handle"* — and a sentence set in caps with +0.18em tracking is a LEGEND, not
 * a heading: caps kill the word shapes a reader scans by, and the tracking
 * that makes a two-word chip legible turns a six-word line into a rail. So the
 * whole treatment moved, not just the px: sentence case, the interface face,
 * and the heading colour rather than the muted one, because a heading that is
 * quieter than the body under it is a caption.
 *
 * ⛔ `text-heading-3` IS A NAMED ROLE ON THE SCALE (tailwind.config.ts: 18px /
 * 1.3 / -0.015em / 600), NOT A ONE-OFF. There is deliberately no arbitrary
 * `text-[Npx]` here — the next reader who wants these bigger again moves them
 * to `text-heading-2`, which is the whole point of having the roles.
 */
export function GraphicHeading({ children }: { children: React.ReactNode }) {
  return (
    /* ⛳ `[text-wrap:balance]` BECAUSE THESE ARE SENTENCES NOW. Measured at
       390: "Amount of videos you make a day" broke as "…you make a / day" and
       left "day" alone on the second line. Balanced it splits after "you",
       which is where a reader would break it. ⚠️ It is on the `inline-flex`
       box on purpose — the tips that some of these carry are siblings of the
       text, so the wrap has to be decided on the flex line, not on a span. */
    <p className="inline-flex items-center gap-2 text-heading-3 text-[var(--loud-text)] [text-wrap:balance]">
      {children}
    </p>
  );
}

/**
 * How much of a leg Ripple must cover before the bar draws the tick on it.
 *
 * ⛳ A RENDERING THRESHOLD, NOT A RATE. Editing is metered, so a real answer
 * set covers 2% of the edit leg — a 4px sliver of a 500px bar. Drawn with a
 * tick it read as a stray glyph floating on a border, and the legend's accent
 * outline beside it claimed "Ripple does this" about a leg Ripple barely
 * touches. Under this share the ghost slice is still drawn (the total has to
 * add up) but it makes no claim.
 */
const CLAIM_MIN_SHARE = 0.2;

/** White at N% on the loud plate. The one tint idiom this file uses. */
function ink(percent: number): string {
  return `color-mix(in srgb, var(--loud-text) ${percent}%, transparent)`;
}

/**
 * A minute figure to one decimal, trailing `.0` trimmed.
 *
 * ⛳ IT HAS TO KEEP THE HALF. The owner's ruling on the find-ideas leg is
 * *"For max bring that number down to 2.5 minutes"* — a quarter of a
 * ten-minute leg IS two and a half minutes, and rounding it to 2 or 3 would
 * print a number he did not say next to a hollow width drawn from the exact
 * one. Every other minute figure on this bar is a whole number the visitor
 * typed, so nothing else changes shape.
 */
function tenth(minutes: number): number {
  return Math.round(minutes * 10) / 10;
}

/* ══════════════════════════════════════════════════════════════════════════
   BEAT ONE (a) — WHERE A VIDEO'S TIME GOES
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * The leg the plan does NOT take is the only one still filled in.
 *
 * Two rows on one scale, four segments each, widths in proportion to the
 * visitor's own minutes. On the "With {plan}" row the legs Ripple covers are
 * drawn HOLLOW with a tick, so the ink collapses onto filming and the reader
 * sees the shrink rather than reads about it.
 *
 * ⚠️ ONE SCALE FOR BOTH ROWS. Re-normalising the second row to its own total
 * would draw a full-width bar for a ten-minute video and say the opposite of
 * what the graphic is for.
 *
 * ⛳ THE LEGEND ROW IS DELETED, AND THE LABELS SIT ON THE SEGMENTS (2026-09-04).
 *
 * It carried a four-item key — "Find ideas 10 min / Film 10 min / Edit 15 min
 * / Warm up and post 10 min" — over a bar whose segments were unlabelled, so
 * reading the graphic meant matching four swatches to four slices and holding
 * the pairs in your head. Owner: *"everything should be understandable to the
 * creator, the graphics and everything ... it should be easy to understand and
 * intuitive"*. A chart you have to decode with a key is the opposite of that.
 *
 * ⚠️ EVERY LABEL IS **ABOVE** THE BAR ON A LEADER, NOT INSIDE THE SEGMENT, and
 * that is the whole reason this reads at 390 as well as at 1440. A label
 * inside its slice is legible only while the slice is wide, and the widths are
 * the visitor's own answers: a two-minute leg of a 62-minute video is 3% of
 * the bar, which is 11px on a phone and 29px on a desktop. Neither fits "Film
 * 2 min", and a rule that puts SOME labels inside and some outside has to
 * decide the threshold at a width CSS does not know. Anchored above, on a
 * hairline leader that lands exactly on the segment's own boundary, a label is
 * never clipped at any width and the mapping is still unambiguous.
 *
 * ⚠️ THE LABELS ALTERNATE BETWEEN TWO ROWS, for the same reason. Four labels
 * across one line collide the moment two adjacent legs are both short; on two
 * staggered rows only every OTHER label competes for horizontal space, which
 * four legs cannot exhaust.
 *
 * ⚠️ AND A LABEL PAST {@link LABEL_FLIP_SHARE} IS ANCHORED TO ITS SEGMENT'S
 * **END** rather than its start, so the last leg's label cannot run off the
 * right edge of the bar. That is the one asymmetry, and it is what "never
 * clipped" costs.
 *
 * `aria-hidden` still keeps the bar itself out of the a11y tree: the labels
 * are real text above it and `flow.jump.timeSummary` states the totals.
 */

/**
 * The share past which a label is anchored to its segment's END.
 *
 * ⛳ A LAYOUT BOUND, NOT A RATE. A label anchored to a start at 87% of the bar
 * grows rightwards out of the graphic; anchored to that segment's end it grows
 * leftwards into it. Two thirds is where the longest of the four labels stops
 * fitting to the right of its own start on the narrowest supported width.
 */
const LABEL_FLIP_SHARE = 66;
export function TimeSplit({
  t,
  legs,
  coverage,
  planName,
  todayMinutes,
  planMinutes,
  editedLabel = null,
  editRequestedShare = 0,
  askedLabel = null,
}: {
  t: Translator<"landing">;
  /** In the order they happen: ideate, film, edit, post. */
  legs: readonly { leg: VideoLeg; minutes: number }[];
  /**
   * ⛳ A FRACTION PER LEG, NOT A LIST OF LEGS (2026-09-04).
   *
   * It was `covered: VideoLeg[]`, which could only say "Ripple does this" or
   * "Ripple does not" — and on the EDIT leg neither is true. Editing is
   * credit-metered: a plan edits as many videos a month as its leftover
   * credits pay for, so it covers a SHARE of the edit leg, and a visitor who
   * asked for no editing has it covered at zero however loudly the plan
   * "includes editing". Drawing that leg hollow anyway was the graphic
   * claiming a saving the model does not make.
   *
   * `computePlanVideoDay(...).coverage` is the source, and `planMinutes` is
   * the same fractions summed, so the bar and the total cannot disagree.
   */
  coverage: Readonly<Record<VideoLeg, number>>;
  planName: string;
  todayMinutes: number;
  planMinutes: number;
  /**
   * ⛳ "{covered} of {requested} edited for you", or null when they asked for
   * none. Owner, 2026-09-04: *"why is editing not covered and chekced off when
   * max campaign allwos auto editing"* — the segment was drawn honestly and
   * read as a refusal, because the picture had no way to say WHAT was covered.
   * ⛔ IT IS A LABEL, NOT THE GEOMETRY. The edit segment is still split by
   * `coverage.edit`, the minutes Ripple really takes, so the two halves sum to
   * `planMinutes`; this sentence is what turns that split into a fact.
   */
  editedLabel?: string | null;
  /**
   * ⛳ 0..1 — THE SHARE OF THEIR MONTH THEY ASKED RIPPLE TO EDIT, which is the
   * denominator {@link TimeSplit.editedLabel} counts against.
   *
   * THE DISAGREEMENT IT SETTLES (2026-09-05). The edit segment's hollow half
   * is `coverage.edit`, the share of the edit MINUTES Ripple really takes —
   * and it has to be, because the two halves must sum to `planMinutes` or the
   * bar prints a total it does not add up to. The label beneath it counts
   * VIDEOS against the ones they asked for. Both are true and they are
   * different ratios, so on a month asking for half the videos edited the eye
   * measured 8.7% hollow under a label reading "22 of 135". Nothing was wrong;
   * the picture simply had no mark for where the ASK ended.
   *
   * This draws that mark: the inked remainder of the edit leg is split at the
   * ask, so `hollow / (hollow + asked-and-not-covered)` is exactly
   * covered-of-requested, and the leftover is the editing they never handed
   * over. ⛔ NO NEW TONE AND NO NEW WIDTH — the same ink, one dashed hairline,
   * and every minute lands where it did before.
   */
  editRequestedShare?: number;
  /**
   * ⛳ THE DASHED ASK BOUNDARY'S OWN LABEL. "135 asked", or their own count.
   *
   * The polish owed from the round that drew the boundary (2026-09-05).
   * {@link TimeSplit.editRequestedShare} put a dashed hairline inside the edit
   * segment at the point their ask runs out — and a reader who had not been
   * told what it marks saw a stray rule in the middle of a leg. The sentence
   * under the bar could not fix that either: it names two counts without
   * saying which mark on the picture is the second one.
   *
   * So the boundary gets a label anchored to itself on a leader, exactly the
   * way the four leg labels above the bar work. ⛔ NOT A SECOND SENTENCE:
   * three words on a hairline, and the reader learns what the line means from
   * where it points rather than from prose.
   */
  askedLabel?: string | null;
}) {
  const LEG_LABEL: Record<VideoLeg, MessageKey<"landing">> = {
    ideate: "flow.jump.leg.ideate",
    film: "flow.jump.leg.film",
    edit: "flow.jump.leg.edit",
    post: "flow.jump.leg.post",
  };
  const Bar = ({ hollow }: { hollow: boolean }) => (
    <div
      aria-hidden="true"
      /* ⚠️ NO OUTER BORDER ON THE HOLLOW ROW. A box drawn round the whole bar
         makes both rows the same object and the shrink stops being visible —
         which is the entire claim of this graphic. The filled row keeps its
         frame; the plan row is ink plus ghosts. */
      className="flex h-12 w-full overflow-hidden"
      style={
        hollow ? undefined : { border: `1px solid var(--loud-hairline)` }
      }
    >
      {legs.flatMap(({ leg, minutes }) => {
        const done = hollow ? Math.min(1, Math.max(0, coverage[leg] ?? 0)) : 0;
        /*
         * ⚠️ A PARTLY COVERED LEG IS DRAWN AS TWO PARTS, not rounded to one.
         * On PRO with a half-edited month Ripple genuinely takes half of the
         * edit minutes; a leg that flipped to fully hollow at some threshold
         * would print a total the bar does not add up to. The ghost half
         * carries the tick, the inked half is still theirs, and the two
         * together are exactly `planMinutes`.
         */
        /*
         * ⛳ AND THE EDIT LEG IS DRAWN AS THREE, so the hollow half reads
         * against the ASK rather than against the whole leg — see
         * `editRequestedShare`. `asked` collapses to `done` on every other
         * leg and on the "today" row, and the middle part then filters out,
         * so this is one segment for everything that is not a partly
         * handed-over edit leg.
         */
        const asked =
          hollow && leg === "edit"
            ? Math.min(1, Math.max(done, editRequestedShare))
            : done;
        const parts = [
          { part: "done", minutes: minutes * done, off: true, askEdge: false },
          {
            part: "asked",
            minutes: minutes * (asked - done),
            off: false,
            askEdge: true,
          },
          {
            part: "left",
            minutes: minutes * (1 - asked),
            off: false,
            askEdge: false,
          },
        ].filter((p) => p.minutes > 0);
        return parts.map(({ part, minutes: span, off, askEdge }, i) => (
          <div
            key={`${leg}-${part}`}
            title={`${t(LEG_LABEL[leg])} ${t("flow.jump.minutes", { minutes })}`}
            className="relative flex items-center justify-center"
            style={{
              flexGrow: span,
              flexBasis: 0,
              minWidth: "2px",
              // Filming is the leg Ripple never takes, so it is the heaviest
              // ink on both rows and the only ink left on the second.
              background: off ? "transparent" : ink(leg === "film" ? 92 : 45),
              border: off ? `1px dashed var(--loud-hairline)` : undefined,
              // The separator belongs to the LAST part of a leg, so a split
              // leg does not draw a rule through its own middle — except at
              // the ASK, which is a boundary inside the leg and is marked with
              // the same dashed hairline the covered half is outlined in.
              borderInlineEnd: off
                ? undefined
                : i < parts.length - 1
                  ? askEdge
                    ? `1px dashed var(--loud-hairline)`
                    : undefined
                  : `1px solid var(--loud)`,
            }}
          >
            {/* ⛳ THE EDIT LEG IS EXEMPT FROM {@link CLAIM_MIN_SHARE}, AND THAT
                IS THE OWNER'S ITEM 5 (2026-09-04): *"why is editing not
                covered and chekced off when max campaign allwos auto
                editing"*. The threshold exists so a 2% sliver does not float a
                tick on a leg nobody would call covered — but the edit leg now
                carries its OWN label under the bar saying exactly how many of
                their videos are edited for them, so the tick is not an
                unqualified claim there; it is the key to a labelled figure. */}
            {off && (leg === "edit" || done >= CLAIM_MIN_SHARE) ? (
              <Check
                className="h-3 w-3 shrink-0 text-[var(--loud-link)]"
                aria-hidden="true"
              />
            ) : null}
          </div>
        ));
      })}
    </div>
  );

  /**
   * ⚠️ THE ROW STACKS AT 390 AND IT IS NOT OPTIONAL. Side by side, a 120px
   * label and a 72px total leave ~120px of bar on a phone, in which a
   * five-minute leg is 30px — the graphic stops being one. Stacked, the label
   * and the total share one line and the bar takes the full width.
   */
  const Row = ({
    label,
    minutes,
    hollow,
    below = null,
  }: {
    label: string;
    minutes: number;
    hollow: boolean;
    /** The mark labels, UNDER this row's bar. See {@link PlanMarks}. */
    below?: React.ReactNode;
  }) => (
    /* ⚠️ `items-start` PLUS A TOP PAD ON THE TWO `p`s, and it is the mirror of
       the today row's `items-end` + `pb-3.5`: the flex line is now the bar AND
       the mark layer under it, so centring would float the row's name half a
       label-layer below the bar it names. The pad is half the bar's height
       less half a line. */
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-4">
      <div className="flex items-baseline justify-between gap-3 sm:contents">
        <p className="text-body-sm text-[var(--loud-muted)] sm:w-[7.5rem] sm:shrink-0 sm:pt-3.5">
          {label}
        </p>
        <p
          className="nums text-body-sm font-semibold text-[var(--loud-text)] sm:order-last sm:w-[4.5rem] sm:shrink-0 sm:pt-3.5 sm:text-end"
          dir="ltr"
        >
          {t("flow.jump.minutes", { minutes })}
        </p>
      </div>
      <div className="min-w-0 flex-1">
        <Bar hollow={hollow} />
        {below}
      </div>
    </div>
  );

  /**
   * Where each leg starts and ends along the bar, as a percentage of the whole
   * video. ⛔ THE SAME PROPORTIONS THE BAR ITSELF FLEXES BY — one arithmetic
   * for the ink and the labels, so a leader can never point between two legs.
   */
  const total = legs.reduce((sum, l) => sum + l.minutes, 0);
  let run = 0;
  const marks = legs.map(({ leg, minutes }, i) => {
    const start = total > 0 ? (run / total) * 100 : 0;
    run += minutes;
    return {
      leg,
      minutes,
      start,
      end: total > 0 ? (run / total) * 100 : 0,
      // Alternating rows: only every other label competes for width.
      lower: i % 2 === 1,
    };
  });

  /* ══ THE MARKS INSIDE THE PLAN ROW'S OWN SEGMENTS ══════════════════════
   *
   * Two boundaries exist on the "With {plan}" bar that the today row has no
   * equivalent of, and until now neither was named:
   *
   *   FIND IDEAS — the plan takes a SHARE of that leg, not the whole one
   *     (`IDEATION_COVERED_SHARE`; owner, 2026-09-05: *"instead of, let's say,
   *     10 minutes finding an idea, they could probably only spend 5 minutes.
   *     For max bring that number down to 2.5 minutes"*). The label prints the
   *     minutes still THEIRS, which is the number he said out loud, so his
   *     sentence and the hollow width are one figure.
   *   THE ASK — the dashed hairline where the editing they requested runs out.
   *
   * ⛔ THEY ARE LABELS, NOT GEOMETRY. Every position here is read back out of
   * `marks` and `coverage`, the same two things the bar flexes by, so a leader
   * can only ever land on a boundary the bar actually drew.
   *
   * ⚠️ AND THEY STAGGER, for the reason the leg labels do. The find-ideas mark
   * sits at most a filming leg to the left of the ask mark, and a two-minute
   * film leg is 3% of the bar — close enough for two labels on one line to
   * collide. On two lines they cannot.
   */
  const markFor = (leg: VideoLeg) => marks.find((m) => m.leg === leg);
  const ideateMark = markFor("ideate");
  const ideateCovered = Math.min(1, Math.max(0, coverage.ideate ?? 0));
  const editMark = markFor("edit");
  const editCovered = Math.min(1, Math.max(0, coverage.edit ?? 0));
  const askShare = Math.min(1, Math.max(editCovered, editRequestedShare));
  const planMarks: {
    key: string;
    /** Percent along the WHOLE bar, the same scale `marks` uses. */
    at: number;
    label: React.ReactNode;
    lower: boolean;
  }[] = [];
  // ⛔ ONLY WHEN THE BAR REALLY SPLIT THE LEG. At 0 nothing is covered and at 1
  // the whole leg is hollow with no boundary to point at, so a label at either
  // end would be pointing at the leg's own edge and claiming it is something
  // else.
  if (ideateMark && ideateCovered > 0 && ideateCovered < 1) {
    planMarks.push({
      key: "ideate",
      at:
        ideateMark.start +
        (ideateMark.end - ideateMark.start) * ideateCovered,
      lower: false,
      label: (
        <>
          <span className="text-[var(--loud-text)]">{t(LEG_LABEL.ideate)}</span>{" "}
          <span className="text-[var(--loud-muted)]" dir="ltr">
            {t("flow.jump.minutes", {
              minutes: tenth(ideateMark.minutes * (1 - ideateCovered)),
            })}
          </span>
        </>
      ),
    });
  }
  /*
   * ⛳ THE ASK MARK IS DRAWN AT **ZERO** TOO, AND THAT IS THE OWNER'S RULING
   * (2026-09-06, verbatim: *"tick means time taken iff"*).
   *
   * It used to require `askShare > editCovered`, i.e. a dashed rule strictly
   * inside the leg — so on the answer set the owner was actually looking at,
   * where `NEED_DEFAULTS.edited` is 0, the edit leg drew as one solid block
   * with no tick and no mark: PIXEL FOR PIXEL THE FILM LEG, the one leg Ripple
   * never takes. He read that as "Ripple does not edit" and asked *"for the
   * editing block on that section why isnt it checked off, all the eidting is
   * done for you with your videos on max and pro"*.
   *
   * Two different facts were drawing the same picture:
   *   • "you asked for none" — nothing to cover, and Ripple would do it;
   *   • "your credits cover N of M" — partly covered, capped by the allotment.
   * The tick still only means minutes that really came off, which is the
   * ruling. What changes is that the leg now says WHY it has none: the ask
   * boundary is at 0% of the leg, so the mark lands on the leg's own start and
   * reads "0 asked" — the same three words, the same leader, the same
   * arithmetic as "105 asked". ⛔ NO NEW GEOMETRY AND NO NEW TICK: `askShare`
   * is unchanged, the parts are unchanged, and `CLAIM_MIN_SHARE` is untouched.
   *
   * `askShare < 1` still excludes the far end, where the boundary IS the leg's
   * own edge and a label there would name the leg rather than the ask.
   */
  if (editMark && askedLabel && askShare < 1) {
    planMarks.push({
      key: "ask",
      at: editMark.start + (editMark.end - editMark.start) * askShare,
      lower: true,
      label: <span className="text-[var(--loud-muted)]">{askedLabel}</span>,
    });
  }

  /**
   * The mark labels, hung UNDER the plan bar on their own leaders.
   *
   * ⚠️ THE SAME FLIP RULE AS THE LEG LABELS ({@link LABEL_FLIP_SHARE}): past
   * two thirds a label anchored to its start grows out of the graphic, so it
   * is anchored to that point's right edge and grows back into it instead. A
   * fully asked-for month puts the ask boundary at the far end of the edit
   * leg, which is exactly where that matters.
   */
  const PlanMarks = () =>
    planMarks.length === 0 ? null : (
      <div data-flow-planmarks="" className="relative h-11 w-full">
        {planMarks.map(({ key, at, label, lower }) => {
          const flip = at >= LABEL_FLIP_SHARE;
          const drop = lower ? "1.5rem" : "0.375rem";
          return (
            <div
              key={key}
              data-flow-planmark={key}
              className="absolute bottom-0 top-0"
              style={
                flip
                  ? { insetInlineEnd: `${100 - at}%` }
                  : { insetInlineStart: `${at}%` }
              }
            >
              {/* The leader, downwards this time: a hairline from the bottom
                  edge of the bar to the top of the label it belongs to. */}
              <span
                aria-hidden="true"
                className={`absolute top-0 ${flip ? "end-0" : "start-0"}`}
                style={{
                  height: drop,
                  borderInlineStart: `1px solid var(--loud-hairline)`,
                }}
              />
              <p
                className={`nums whitespace-nowrap text-micro leading-tight tracking-normal sm:text-body-sm ${
                  flip ? "text-end" : ""
                }`}
                style={{ paddingTop: drop }}
              >
                {label}
              </p>
            </div>
          );
        })}
      </div>
    );

  return (
    <div data-flow-timesplit="">
      <div className="mt-5 flex flex-col gap-4">
        {/* ═══ THE LABELS, ANCHORED TO THE TODAY ROW'S OWN SEGMENTS ═════════
            One block with the label layer and the bar, so the leaders land on
            the boundaries rather than near them. The label layer is `relative`
            and each label is absolutely placed at its segment's edge. */}
        {/* ⚠️ `items-end` PLUS A BOTTOM PAD ON THE LABEL PAIR, not
            `items-center`: the flex line is the label layer AND the bar, so
            centring would float the row's name half a label-layer above the
            bar it names. The pad is half the bar's height less half a line. */}
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:gap-4">
          {/* ⚠️ THE PAD IS ON THE TWO `p`s, NOT ON THIS WRAPPER: at `sm` the
              wrapper is `display: contents` and has no box of its own to pad. */}
          <div className="flex items-baseline justify-between gap-3 sm:contents">
            <p className="text-body-sm text-[var(--loud-muted)] sm:w-[7.5rem] sm:shrink-0 sm:pb-3.5">
              {t("flow.jump.rowToday")}
            </p>
            <p
              className="nums text-body-sm font-semibold text-[var(--loud-text)] sm:order-last sm:w-[4.5rem] sm:shrink-0 sm:pb-3.5 sm:text-end"
              dir="ltr"
            >
              {t("flow.jump.minutes", { minutes: todayMinutes })}
            </p>
          </div>
          <div className="min-w-0 flex-1">
            <div
              data-flow-timelabels=""
              className="relative h-[3.25rem] w-full"
            >
              {marks.map(({ leg, minutes, start, end, lower }) => {
                const flip = start >= LABEL_FLIP_SHARE;
                return (
                  <div
                    key={leg}
                    className="absolute bottom-0 top-0"
                    style={
                      flip
                        ? { insetInlineEnd: `${100 - end}%` }
                        : { insetInlineStart: `${start}%` }
                    }
                  >
                    <p
                      /* ⚠️ A SIZE DOWN BELOW `sm`, AND IT IS A MEASUREMENT.
                         At 390 the bar is ~350px and "Warm up and post 20 min"
                         is 178px at `body-sm`: on the answer set with a
                         two-minute film leg its neighbour on the lower row
                         overlapped it by 12px. At `micro` (with the token's
                         caps tracking cancelled — these are sentence-case
                         labels, not eyebrows) the same label is ~150px and the
                         tightest pair on any of the three proof sets clears by
                         26px. ⛔ Measured with Playwright at 390 and 1440, not
                         estimated: `typeform-story/*-bar.json`. */
                      className={`nums whitespace-nowrap text-micro leading-tight tracking-normal sm:text-body-sm ${
                        flip ? "text-end" : ""
                      }`}
                      style={{ paddingTop: lower ? "1.5rem" : undefined }}
                    >
                      <span className="text-[var(--loud-text)]">
                        {t(LEG_LABEL[leg])}
                      </span>{" "}
                      <span className="text-[var(--loud-muted)]" dir="ltr">
                        {t("flow.jump.minutes", { minutes })}
                      </span>
                    </p>
                    {/* The leader. A hairline from under the label to the top
                        of the bar, on the segment's own edge. */}
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-0 ${
                        flip ? "end-0" : "start-0"
                      }`}
                      style={{
                        top: lower ? "2.75rem" : "1.25rem",
                        borderInlineStart: `1px solid var(--loud-hairline)`,
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <Bar hollow={false} />
          </div>
        </div>
        <Row
          label={t("flow.jump.rowPlan", { plan: planName })}
          minutes={planMinutes}
          hollow
          below={
            <>
              <PlanMarks />
              {/* ⛳ THE EDIT LEG'S SENTENCE LIVES **IN THE BAR'S OWN COLUMN**
                  NOW (2026-09-06). It was a full-width `<p>` two elements
                  further down, AFTER the "Ripple does this" legend — so the
                  one line that says whether the leg is uncovered because they
                  asked for none or because the credits ran out sat below a
                  legend about a different mark, indented by nothing, reading
                  as a footnote. Inside `below` it is in the same column as the
                  bar and directly under the leg's own mark, which is what
                  "attached to the leg" has to mean on a graphic whose whole
                  rule is that the picture explains itself.
                  ⛔ NOT A SECOND COPY: the element moved, `data-flow-edited-
                  label` moved with it, and nothing else about it changed. */}
              {editedLabel ? (
                <p
                  data-flow-edited-label=""
                  /* ⚠️ A MEASURE, AND IT IS NEW HERE. As a full-width `<p>`
                     under the legend this line ran the whole plate — 95
                     characters at 1440, measured. In the bar's column it is
                     the only prose on the graphic, so it gets a reading
                     width. */
                  className="nums mt-1 max-w-[58ch] text-body-sm text-[var(--loud-muted)] [text-wrap:pretty]"
                >
                  {editedLabel}
                </p>
              ) : null}
            </>
          }
        />
      </div>

      <p className="mt-3 inline-flex items-center gap-2 text-body-sm text-[var(--loud-muted)]">
        <Check
          className="h-3 w-3 shrink-0 text-[var(--loud-link)]"
          aria-hidden="true"
        />
        {t("flow.jump.rippleDoes")}
      </p>
      {/* The scale is stated for a screen reader, which cannot see a width. */}
      <p className="sr-only">
        {t("flow.jump.timeSummary", {
          today: todayMinutes,
          plan: planName,
          planMinutes,
        })}
      </p>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   BEAT ONE (b) — VIDEOS A DAY
   ══════════════════════════════════════════════════════════════════════════ */

export interface DayColumn {
  key: string;
  label: string;
  videos: number;
  /**
   * The same figure unrounded, for the bar's HEIGHT only. Two plans one video
   * apart draw two visibly different bars; two plans 0.4 apart should not draw
   * the same one. ⛔ Never printed — {@link DayColumn.videos} is the label.
   */
  exact?: number;
  /** The plan's own posting ceiling, when this column is a plan. */
  cap?: number;
  /** True when {@link DayColumn.cap} is what held the figure down. */
  capped?: boolean;
  recommended?: boolean;
}

/**
 * Today against each plan, as four figures on one axis.
 *
 * ⚠️ THE BAR IS SCALED ACROSS ALL FOUR COLUMNS, so the recommended plan's lead
 * is a LENGTH and not a number the reader has to subtract. The cap marker is a
 * dashed rule at that plan's own ceiling, drawn only where the ceiling
 * actually bit — an ungrounded line on a column that never reached it would
 * read as a threat rather than as an explanation.
 */
export function VideosADay({
  t,
  columns,
}: {
  t: Translator<"landing">;
  columns: readonly DayColumn[];
}) {
  const peak = Math.max(1, ...columns.map((c) => c.exact ?? c.videos));
  return (
    <div
      data-flow-videos=""
      className="mt-5 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4"
    >
      {columns.map((c) => {
        const height = Math.max(
          3,
          Math.round(((c.exact ?? c.videos) / peak) * 100),
        );
        const capAt =
          c.capped && c.cap
            ? Math.min(100, Math.round((c.cap / peak) * 100))
            : null;
        return (
          <div key={c.key} data-day-column={c.key} className="flex flex-col">
            {/* The figure first: it is the thing being compared. */}
            <p
              className={`nums font-display font-[700] leading-[0.85] tracking-[-0.02em] text-[clamp(2rem,4.5vw,3.25rem)] ${
                c.recommended
                  ? "text-[var(--loud-link)]"
                  : "text-[var(--loud-text)]"
              }`}
              dir="ltr"
            >
              {c.videos}
            </p>
            <p className="mt-1 text-body-sm text-[var(--loud-muted)]">
              {c.label}
            </p>
            {/*
              THE BAR, AND IT HAS A TRACK. `aria-hidden`: the figure above IS
              the value. ⚠️ A bare fill with no track reads as a tally mark
              rather than as a measurement — measured at 1440, a 10px stub
              against an empty column said nothing at all. The track is the
              full height at a faint ink, so a short bar is visibly short
              AGAINST something instead of merely small.
            */}
            {/* ⚠️ TALLER THAN IT IS WIDE, AND BOTH HALVES MATTER. A 24px bar
                in a 250px column is the blank-half layout the owner keeps
                flagging; a 128x80 block is the opposite failure — measured at
                1440 and 390 it read as a colour swatch rather than as a
                height, and Today's part-filled track looked like two stacked
                blocks. Portrait is what makes a column a measurement. */}
            <div
              aria-hidden="true"
              className="relative mt-4 h-36 w-full max-w-[7rem]"
            >
              <div
                className="absolute inset-x-0 bottom-0 top-0"
                style={{ background: ink(8) }}
              />
              <div
                className="absolute inset-x-0 bottom-0"
                style={{
                  height: `${height}%`,
                  background: c.recommended ? "var(--loud-link)" : ink(60),
                }}
              />
              {/*
                THE CAP MARKER. ⚠️ A SHORT RULE, NOT A FULL-WIDTH ONE: drawn
                across the column it reads as a divider between rows rather
                than as a ceiling on this bar.
              */}
              {capAt !== null ? (
                <div
                  className="absolute inset-x-0"
                  style={{
                    bottom: `${capAt}%`,
                    borderTop: `1px dashed var(--loud-text)`,
                  }}
                />
              ) : null}
            </div>
            {c.capped && c.cap ? (
              <p className="nums mt-2 text-micro uppercase tracking-[0.12em] text-[var(--loud-muted)]">
                {t("flow.jump.capMark", { cap: c.cap })}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   BEAT ONE (c) — UGC DEALS YOU COULD RUN
   ══════════════════════════════════════════════════════════════════════════ */

export interface DealColumn {
  key: string;
  label: string;
  /** Deals of THEIR OWN size this column can carry. */
  deals: number;
  recommended?: boolean;
}

/**
 * The most tiles drawn before the count stops being a picture and starts being
 * a wall. ⛳ A LAYOUT BOUND, NOT A LIMIT ON THE ANSWER: the figure above the
 * tiles is always the real number, and MAX's deal cap is `Infinity`, so a
 * generous per-deal rate can legitimately produce a two-figure count. Past
 * this the row draws the cap's worth and the figure carries the rest.
 */
const MAX_DEAL_TILES = 12;

/**
 * ⛳ THE DEALS STORY, AS FOUR COUNTS OF TILES (2026-09-04).
 *
 * Owner, on the deals question: *"whats this info used for, the monthly amount
 * of vids is divided across these deals, do you meanion how many more ugc
 * deals a person can onboard and how many more vids they can do a day with
 * ripple if they used it? Say a ugc deal makes them post 3 vids a day, thats
 * the basline you should do calculations from"*.
 *
 * So the question now pays for itself: their videos a day divided by their
 * deals is what ONE deal costs them, and each plan's day divided by that is
 * how many deals of the same size it could carry. Drawn as tiles rather than
 * as four more numerals because the claim is "more of these", and a count of
 * objects says that in one look; the tiles past TODAY's count are the accent,
 * so the extra ones are the thing the eye lands on.
 *
 * ⛔ NOTHING IS COMPUTED HERE. `recommendPlan(...).dealsPossible` is the
 * source, capped there by `PLAN_LIMITS[tier].campaigns`.
 */
export function DealsPossible({
  t,
  columns,
  today,
}: {
  t: Translator<"landing">;
  columns: readonly DealColumn[];
  /** Deals they run right now — the count the accent tiles begin after. */
  today: number;
}) {
  return (
    <div
      data-flow-deals=""
      className="mt-5 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4"
    >
      {columns.map((c) => {
        const drawn = Math.min(c.deals, MAX_DEAL_TILES);
        return (
          <div key={c.key} data-deal-column={c.key} className="flex flex-col">
            <p
              className={`nums font-display font-[700] leading-[0.85] tracking-[-0.02em] text-[clamp(2rem,4.5vw,3.25rem)] ${
                c.recommended
                  ? "text-[var(--loud-link)]"
                  : "text-[var(--loud-text)]"
              }`}
              dir="ltr"
            >
              {c.deals}
            </p>
            <p className="mt-1 text-body-sm text-[var(--loud-muted)]">
              {c.label}
            </p>
            {/* ⚠️ `aria-hidden`: the figure above IS the value, and twelve
                squares in the accessibility tree are twelve announcements of
                nothing. The tiles wrap, so a wide count grows downwards rather
                than off the column. */}
            {/* ⚠️ `max-w-[7rem]` AND A FLOOR, BOTH MEASURED. The width is
                {@link VideosADay}'s own column so the two graphics stack as
                one pair rather than as two grids that nearly line up; the
                floor keeps four columns of different counts on one baseline,
                which is what stops a two-tile column reading as a broken one.
                24px squares: at 14px the accent tile and the ink tile were the
                same mark at arm's length, which is the whole claim lost. */}
            <div
              aria-hidden="true"
              className="mt-4 flex min-h-[3.5rem] w-full max-w-[7rem] flex-wrap content-start gap-1.5"
            >
              {Array.from({ length: drawn }, (_, i) => (
                <span
                  key={i}
                  className="h-6 w-6"
                  style={{
                    background: i < today ? ink(38) : "var(--loud-link)",
                  }}
                />
              ))}
              {c.deals === 0 ? (
                <span
                  className="h-6 w-6"
                  style={{ border: `1px dashed var(--loud-hairline)` }}
                />
              ) : null}
            </div>
            {c.deals > MAX_DEAL_TILES ? (
              <p className="nums mt-2 text-micro uppercase tracking-[0.12em] text-[var(--loud-muted)]">
                {t("flow.jump.dealsMoreTiles", {
                  count: c.deals - MAX_DEAL_TILES,
                })}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   BEAT THREE (a) — THE MONTH THEY DESCRIBED, AS FIGURES
   ══════════════════════════════════════════════════════════════════════════ */

export interface AnswerFigure {
  key: string;
  /** Their own number, already formatted. */
  value: string;
  /** One short noun phrase. ⛔ Never a sentence, never a parenthesis. */
  label: string;
}

/**
 * The five answers, as five figures.
 *
 * ⬅️ WAS FIVE BORDERED CHIPS, EACH A WHOLE SENTENCE (2026-09-04): "You post
 * 150 videos a month, about 5 a day", "75 of them edited for you by Ripple",
 * "No boosted deals needed", "UGC deals (brand campaigns you post for): 2",
 * "About 300 credits a month (credits pay for editing and boosted deals)". At
 * 1440 that is a paragraph cut into boxes; at 390 it is five stacked
 * paragraphs, one of them three lines long, above the thing the reader came
 * for. Owner, 2026-09-04: *"everything should be understandable to the
 * creator, the graphics and everything, dont overwhelm them, it should be easy
 * to understand and intuitive"*.
 *
 * ⚠️ THE DISPLAY FACE IS ALLOWED HERE, and it is the one place on this beat
 * that gets it: these are the visitor's OWN numbers, echoed back, and the
 * whole point of the strip is that they are recognisable at a glance rather
 * than read. Same idiom as {@link VideosADay} one beat earlier, deliberately.
 *
 * ⛔ NO EXPLANATIONS IN THE STRIP. What a boosted deal is, what a UGC deal is
 * and what credits pay for were all just explained on the beat before this
 * one, as pictures. Repeating them in a parenthesis is the reiteration the
 * owner keeps cutting.
 *
 * ⚠️ THREE ACROSS AT 390, FIVE AT `sm`. Five figures on a phone row is a 78px
 * column, in which "videos a month" wraps to three lines; three across is
 * 110px and two rows, which is what the strip was asked to do.
 */
export function AnswerFigures({
  figures,
}: {
  figures: readonly AnswerFigure[];
}) {
  return (
    <ul
      data-flow-answers=""
      className="mt-7 grid grid-cols-3 gap-x-4 gap-y-5 sm:grid-cols-5"
    >
      {figures.map((f) => (
        <li key={f.key} data-answer-figure={f.key}>
          <p
            className="nums font-display font-[700] leading-[0.9] tracking-[-0.02em] text-[clamp(1.75rem,3.2vw,2.5rem)] text-[var(--loud-text)]"
            dir="ltr"
          >
            {f.value}
          </p>
          <p className="mt-1 text-body-sm leading-tight text-[var(--loud-muted)]">
            {f.label}
          </p>
        </li>
      ))}
    </ul>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   ⬅️ BEAT ONE (c) — `MoneyPair` DELETED 2026-09-05

   It drew the two money figures — what they earn today and what they'd make
   with the plan — as a dl under the heading "What that pays". Owner, on that
   section: *"also remove this section beucase it'll be stated up top how much
   potential money you could make with ripple"*, one ruling after *"this
   should be talking about money not videos"*.

   The two rulings are one change: the money moved to the TOP of the beat as
   its hero, so this section was the same two numbers printed a second time,
   smaller, on the same screen. Both figures, both labels
   (`flow.reveal.eyebrow` / `.withEyebrow`) and the `data-reveal-hero` hook
   the count-up test reads now live in EarningsFlow.tsx's `JumpBeat`.

   ⛔ DO NOT RE-ADD IT AS A "SUMMARY". A figure restated further down the same
   screen is the wordiness this whole chapter was rebuilt to remove.
   ══════════════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════════════
   BEAT TWO (a) — WHAT A BOOSTED DEAL IS
   ══════════════════════════════════════════════════════════════════════════ */

/** One node of the boosted diagram: a glyph in a box, with a caption under it. */
function Node({
  children,
  caption,
  badge,
}: {
  children: React.ReactNode;
  caption: string;
  badge?: string;
}) {
  return (
    <div className="flex w-[5.5rem] shrink-0 flex-col items-center gap-2 text-center">
      <div
        className="flex h-14 w-14 items-center justify-center rounded-xl text-[var(--loud-text)]"
        style={{
          border: `1px solid var(--loud-hairline)`,
          background: ink(8),
        }}
      >
        {children}
      </div>
      <p className="text-body-sm leading-tight text-[var(--loud-muted)]">
        {caption}
      </p>
      {badge ? (
        <p
          className="nums rounded-full px-2 py-0.5 text-micro font-semibold text-[var(--loud-text)]"
          style={{ background: ink(14) }}
          dir="ltr"
        >
          {badge}
        </p>
      ) : null}
    </div>
  );
}

function Arrow() {
  return (
    <ArrowRight
      className="h-4 w-4 shrink-0 text-[var(--loud-muted)] rtl:-scale-x-100"
      aria-hidden="true"
    />
  );
}

/**
 * Your video → Ripple's phones → every platform Ripple posts to, with the
 * per-platform price under each mark and the per-video total at the end.
 *
 * ⛳ FACEBOOK IS ON IT, AND IN THE ARITHMETIC (2026-09-04). Owner, reading a
 * diagram that drew three marks and priced a video across three: *"have
 * facebook on there an include it in calculations"*. The count is not a prop
 * decision — `BOOSTED_PLATFORMS` (lib/pricing/credit-breakdown.ts) is what the
 * cards, the credit bar and the recommender all read, so the marks drawn here
 * and the credits quoted under them can never be a different number.
 *
 * That is the whole of the owner's *"explain stuff like boosted campaigns:
 * what they mean, how many credits it costs per video"*, in one look. The six
 * sentences it replaced said the same thing in the order a lawyer would.
 *
 * ⚠️ THE PLATFORM MARKS ARE THE PRODUCT'S OWN. `components/ui/PlatformIcon`
 * is what the dashboard draws; a second set of brand glyphs on the marketing
 * surface is how two surfaces start disagreeing about which platforms exist.
 *
 * ⚠️ MOBILE WRAPS TO TWO ROWS by design (`flex-wrap`): at 390 the six nodes
 * and their arrows do not fit on one line, and shrinking the glyphs to make
 * them fit would put a 28px brand mark on a phone.
 */
export function BoostedDiagram({
  t,
  perPlatform,
  perVideo,
}: {
  t: Translator<"landing">;
  /** Credits ONE boosted post costs on ONE platform. */
  perPlatform: string;
  /** Credits one boosted video costs across all of them. */
  perVideo: string;
}) {
  /**
   * ⚠️ THE CAPTION KEY IS A LITERAL PER ROW, not `\`flow.plan.diagram.${key}\``.
   * A template-literal message key is unchecked against the catalogue and
   * invisible to `__tests__/design/editor-surface-is-translated.test.ts`, which
   * is how a missing translation ships as raw braces.
   */
  const marks: readonly {
    key: string;
    label: MessageKey<"landing">;
    Icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { key: "instagram", label: "flow.plan.diagram.instagram", Icon: Instagram },
    { key: "tiktok", label: "flow.plan.diagram.tiktok", Icon: TikTokIcon },
    { key: "youtube", label: "flow.plan.diagram.youtube", Icon: Youtube },
    { key: "facebook", label: "flow.plan.diagram.facebook", Icon: FacebookIcon },
  ];
  return (
    <div
      data-flow-boosted-diagram=""
      className="mt-5 flex flex-wrap items-start gap-x-3 gap-y-5"
    >
      <Node caption={t("flow.plan.diagram.video")}>
        <Play className="h-6 w-6" aria-hidden="true" />
      </Node>
      <div className="flex h-14 items-center">
        <Arrow />
      </div>
      <Node caption={t("flow.plan.diagram.phones")}>
        <Radio className="h-6 w-6" aria-hidden="true" />
      </Node>
      <div className="flex h-14 items-center">
        <Arrow />
      </div>
      {marks.map(({ key, label, Icon }) => (
        <Node
          key={key}
          caption={t(label)}
          badge={t("flow.plan.diagram.perPlatform", { credits: perPlatform })}
        >
          {/* ⚠️ THE FILLED GLYPHS GO A SIZE DOWN. TikTok's and Facebook's
              marks are solid paths; at the same box as a stroked lucide icon
              they carry visibly more optical weight and the row stops reading
              as one set. */}
          <Icon
            className={
              key === "tiktok" || key === "facebook" ? "h-5 w-5" : "h-6 w-6"
            }
          />
        </Node>
      ))}
      <div className="flex min-h-14 items-center">
        <p
          className="nums rounded-full px-3 py-1.5 text-body-sm font-semibold text-[var(--loud-text)]"
          style={{ border: `1px solid var(--loud-border)` }}
          dir="ltr"
        >
          {t("flow.plan.diagram.perVideo", { credits: perVideo })}
        </p>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   BEAT TWO (b) — WHAT CREDITS BUY, AND WHERE THEIRS GO
   ══════════════════════════════════════════════════════════════════════════ */

export interface CreditSegment {
  /**
   * ⛳ `"deals"` ADDED 2026-09-04. A boosted DEAL past the tier's included
   * count is charged monthly, and it is inside the one figure the cards beat
   * prints as "what your month uses" — so a bar without it drew a month
   * visibly cheaper than the number one beat later.
   */
  key: "edits" | "boosted" | "deals" | "left";
  credits: number;
  label: string;
}

/** The one place a segment's ink is decided. Used by the bar and its key. */
function segmentInk(key: CreditSegment["key"]): string {
  if (key === "left") return ink(24);
  if (key === "edits") return "var(--loud-link)";
  if (key === "boosted") return ink(56);
  return ink(38);
}

/**
 * Two price tiles, then one bar of THEIR month.
 *
 * The tiles are the unit prices — an edit and a boosted post, the only two
 * things credits pay for. The bar under them is the plan's whole monthly
 * allotment split by what the visitor's own answers spend, with the leftover
 * said in what it could still buy. A segment they asked for none of is ABSENT
 * rather than drawn at zero width: a zero-width segment with a label is a
 * rendering artefact, not a fact.
 *
 * ⚠️ `flexGrow` ON CREDITS, NOT A PERCENTAGE WIDTH. The three segments always
 * sum to the allotment (or to the allotment plus a top-up), so proportion is
 * exactly what flex distributes, and there is no rounding gap at the end of
 * the bar for a stray background to show through.
 */
export function CreditSpend({
  t,
  tiles,
  segments,
  allotment,
  topUp,
  topUpVideosPerDay,
}: {
  t: Translator<"landing">;
  tiles: readonly { key: string; name: string; cost: string }[];
  segments: readonly CreditSegment[];
  /**
   * The plan's own monthly allotment, so the bar can mark where it runs out.
   *
   * ⛳ ADDED 2026-09-04 AFTER READING THE CAPTURE. The bar is drawn from what
   * the visitor's answers SPEND, and a month that spends 360 against PRO's 90
   * drew a full, confident bar with a small pill on the end — a picture that
   * said "you are covered" about a month four times over budget. The marker is
   * the same dashed-ceiling idiom `VideosADay` already uses for a posting cap.
   */
  allotment: number;
  /** The pack that closes a gap, as "+{credits}". Null when nothing is short. */
  topUp: string | null;
  /**
   * Videos a day that pack actually adds, or 0 when it adds none. Derived by
   * re-running `computePlanVideoDay` with the pack's credits in the editing
   * budget — never a rate multiplied by hand.
   */
  topUpVideosPerDay?: number;
}) {
  const TILE_ICON: Record<string, typeof Scissors> = {
    edit: Scissors,
    boost: Radio,
  };
  const shown = segments.filter((s) => s.credits > 0);
  const spent = shown.reduce((n, s) => n + s.credits, 0);
  /** Their month costs more than the plan includes: say where the line is. */
  const overspends = allotment > 0 && spent > allotment;
  return (
    <div data-flow-credit-spend="">
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {tiles.map((tile) => {
          const Icon = TILE_ICON[tile.key] ?? Scissors;
          return (
            <div
              key={tile.key}
              data-credit-tile={tile.key}
              className="flex items-center gap-3 px-4 py-3"
              style={{ border: `1px solid var(--loud-hairline)` }}
            >
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--loud-link)]"
                style={{ background: ink(8) }}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-body-sm text-[var(--loud-muted)]">
                  {tile.name}
                </span>
                <span
                  className="nums block text-body font-semibold text-[var(--loud-text)]"
                  dir="ltr"
                >
                  {tile.cost}
                </span>
              </span>
            </div>
          );
        })}
      </div>

      {shown.length > 0 ? (
        <>
          <div
            className="mt-5 flex h-9 w-full overflow-hidden"
            style={{ border: `1px solid var(--loud-hairline)` }}
          >
            {/* ⚠️ THE SEGMENTS GET THEIR OWN BOX so the allotment marker is a
                percentage OF THEM. The top-up pill is sized by its label, in
                px, and a marker positioned across both would sit wherever the
                text happened to be wide. */}
            <div aria-hidden="true" className="relative flex min-w-0 flex-1">
              {shown.map((s) => (
                <div
                  key={s.key}
                  title={s.label}
                  style={{
                    flexGrow: s.credits,
                    flexBasis: 0,
                    minWidth: "2px",
                    borderInlineEnd: `1px solid var(--loud)`,
                    background: segmentInk(s.key),
                  }}
                />
              ))}
              {overspends ? (
                <div
                  className="absolute inset-y-0"
                  style={{
                    insetInlineStart: `${(allotment / spent) * 100}%`,
                    borderInlineStart: `1px dashed var(--loud-text)`,
                  }}
                />
              ) : null}
            </div>
            {topUp ? (
              <div
                aria-hidden="true"
                className="nums flex shrink-0 items-center px-3 text-micro font-semibold text-[var(--loud-text)]"
                style={{ background: ink(28) }}
              >
                {topUp}
              </div>
            ) : null}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
            {shown.map((s) => (
              <li
                key={s.key}
                data-credit-segment={s.key}
                className="nums flex items-start gap-2 text-body-sm text-[var(--loud-muted)]"
              >
                <span
                  aria-hidden="true"
                  className="mt-[0.45em] h-2.5 w-2.5 shrink-0"
                  style={{ background: segmentInk(s.key) }}
                />
                {s.label}
              </li>
            ))}
            {overspends ? (
              <li className="nums flex items-center gap-2 text-body-sm text-[var(--loud-muted)]">
                <span
                  aria-hidden="true"
                  className="mt-[0.45em] h-2.5 w-0 shrink-0 self-stretch"
                  style={{ borderInlineStart: `1px dashed var(--loud-text)` }}
                />
                {t("flow.plan.bar.included", { credits: allotment })}
              </li>
            ) : null}
            {topUp ? (
              <li className="nums flex items-center gap-2 text-body-sm text-[var(--loud-link)]">
                {/* ⚠️ TWO KEYS, because a pack that buys no extra day must not
                    claim one: at the posting cap the extra credits pay for
                    editing they have no room to post. */}
                {topUpVideosPerDay && topUpVideosPerDay > 0
                  ? t("flow.plan.bar.topUpVideos", {
                      credits: topUp,
                      videos: topUpVideosPerDay,
                    })
                  : t("flow.plan.bar.topUp", { credits: topUp })}
              </li>
            ) : null}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   PLAN BEAT — VA vs Ripple
   ══════════════════════════════════════════════════════════════════════════ */

export interface VaCompareRow {
  key: string;
  label: string;
  other: string;
  ripple: string;
}

/**
 * Two columns, checks on Ripple. Numbers arrive as props.
 *
 * Owner, 2026-09-18: subscription vs a VA at $2 / post / platform, Ripple at
 * $2 across all four, and safer than VA / API (VPN drop = shadowban). Not a
 * paragraph — a table with ticks.
 */
export function VaCompare({
  otherLabel,
  rippleLabel,
  otherHero,
  rippleHero,
  rows,
}: {
  otherLabel: string;
  rippleLabel: string;
  otherHero?: string;
  rippleHero?: string;
  rows: VaCompareRow[];
}) {
  return (
    <div
      data-flow-va-compare=""
      role="table"
      className="mt-4 w-full max-w-[34rem]"
    >
      {otherHero && rippleHero ? (
        <div className="mb-6 grid grid-cols-2 gap-3">
          <div>
            <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]">
              {otherLabel}
            </p>
            <p
              data-flow-va-hero="other"
              className="nums mt-1 text-[clamp(1.75rem,5vw,3rem)] font-[700] leading-none tracking-[-0.02em] text-[var(--loud-muted)]"
              dir="ltr"
            >
              {otherHero}
            </p>
          </div>
          <div>
            <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-text)]">
              {rippleLabel}
            </p>
            <p
              data-flow-va-hero="ripple"
              className="nums mt-1 text-[clamp(1.75rem,5vw,3rem)] font-[700] leading-none tracking-[-0.02em] text-[var(--loud-text)]"
              dir="ltr"
            >
              {rippleHero}
            </p>
          </div>
        </div>
      ) : null}
      <div
        role="row"
        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] gap-2 border-b border-[var(--loud-hairline)] pb-2"
      >
        <div role="columnheader" />
        <div
          role="columnheader"
          className="text-end font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]"
        >
          {otherLabel}
        </div>
        <div
          role="columnheader"
          className="text-end font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-text)]"
        >
          {rippleLabel}
        </div>
      </div>
      {rows.map((row) => (
        <div
          key={row.key}
          role="row"
          data-flow-va-row={row.key}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] items-center gap-2 border-b border-[var(--loud-hairline)] py-3 last:border-b-0"
        >
          <div
            role="rowheader"
            className="text-body-sm text-[var(--loud-muted)]"
          >
            {row.label}
          </div>
          <div
            role="cell"
            className="nums text-end text-body text-[var(--loud-muted)]"
          >
            {row.other}
          </div>
          <div
            role="cell"
            className="flex items-center justify-end gap-1.5 text-end"
          >
            <Check
              className="h-4 w-4 shrink-0 text-[var(--loud-link)]"
              aria-hidden="true"
            />
            <span className="nums text-body font-semibold text-[var(--loud-text)]">
              {row.ripple}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}


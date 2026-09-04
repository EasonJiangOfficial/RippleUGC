/**
 * FEATURE CARDS — the card roster and the wave choreography, as pure data.
 *
 * Owner, 2026-09-03: *"then after the white settles I want cards like this to
 * load in and settle like waves — in the cards it should be the other features
 * of ripple not mentioned, the minor features like ripple agent, google drive
 * uploader, a post planner, finance and metric tracking, it's on ramp
 * https://ramp.com/ — I like the visual style of the animations and imagery
 * going on in these cards copy it ... the cards for mine though should have
 * glass morphism"*, and *"above the cards on the left should say 'Optimize
 * Everything UGC'"*.
 *
 * ═══ WHY THE TIMING IS HERE AND NOT IN THE COMPONENT ═══════════════════════
 * `entranceDelay` is the whole brief's "like waves" clause reduced to one
 * function of (row, column). A wave is only a wave if the delays run along a
 * DIAGONAL — delay ∝ (row + column) — and the two obvious wrong answers both
 * look fine in a still frame and wrong in motion:
 *
 *   • delay ∝ index      — a straight left-to-right sweep, row by row, which
 *                          reads as a list loading, not a swell.
 *   • delay ∝ row only   — whole rows arrive as slabs; nothing travels.
 *
 * A pure function is also the only way to TEST it. The entrance is a
 * `whileInView` spring, so jsdom can never observe the animation itself; what
 * `__tests__/FeatureCards.test.tsx` can prove is that the ordering this file
 * computes is the diagonal the brief asked for, at every breakpoint's column
 * count, and that no two cards on the same diagonal drift apart.
 *
 * ⚠️ THE COLUMN COUNT IS AN ARGUMENT, NOT A CONSTANT. The grid is 3-up on
 * desktop, 2-up at md and 1-up at 375, and the wave has to stay a wave in all
 * three. At one column, (row + col) collapses to (index), which is correct:
 * a single column has no diagonal, and a top-to-bottom cascade is what a wave
 * looks like edge-on.
 *
 * ⛔ NOT `i18n-exempt` BAIT. The `title`/`blurb` fields below are ENGLISH
 * SOURCE STRINGS that this file hands to the component, and the landing
 * catalogue (`lib/i18n/en/landing.ts`) is owned by another unit this round, so
 * the keys they will eventually live under are recorded in `i18nKey` and
 * listed in the build report rather than invented here. That is a deliberate,
 * temporary state and it is written down so the next person does not have to
 * infer it: when the catalogue gains `featureCards.*`, the component swaps
 * `card.title` for `t(card.i18nKey + ".title")` and the literals here go away.
 *
 * ⚠️ EVERY CARD NAMES A FEATURE THAT ACTUALLY SHIPS. Checked against the app
 * routes on this branch, because a landing page that advertises a screen the
 * product does not have is the one defect on this surface that costs money:
 *   · Ripple agent            components/inspiration/AskPanelFullPage.tsx
 *   · Drive uploader          components/posts/DriveUploaderInstructions.tsx
 *   · Post planner            components/posts/PostPlannerTable.tsx, /posts
 *   · Finances + Analytics    /finances, /dashboard  (Sidebar.tsx rows)
 *   · Inspiration library     /inspiration
 *   · Portfolio site          /dashboard/portfolio  (Sidebar.tsx row)
 * Referrals was CONSIDERED and rejected: `Sidebar.tsx` gates it behind
 * `NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED`, so it is not a feature every visitor
 * would find after signing up.
 */

/** The vignette component each card mounts. Kept as a string tag so this file
 *  stays free of JSX and can be imported by a node-environment test. */
export type VignetteKind =
  | "agent"
  | "drive"
  | "planner"
  | "earnings"
  | "portfolio";

/**
 * Where a card sits on the 12-column bento at `lg`, 1-indexed, as CSS grid
 * counts. `rowSpan: 2` is a card that straddles two rows.
 */
export type CardSpan = {
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
};

export type FeatureCard = {
  /** Stable id — the test key, the React key, and the harness's replay target. */
  id: string;
  /**
   * The small category label above the title, set in PP Mondwest
   * (`font-pixel`).
   *
   * Owner ruling, 2026-09-03: *"ONE sans only — Inter ... Contrast comes from
   * two accent faces: PP Editorial New (the serif — italic accent words inside
   * a heading) and PP Mondwest (the pixel serif — small eyebrows/labels/tags,
   * e.g. a card's category label above its title, sparingly)"*. This field is
   * that call site, and it is the ONLY one on this section: six eyebrows is
   * "sparingly", six eyebrows plus pixel-set stat labels inside the vignettes
   * would not be.
   *
   * ⚠️ ONE WORD, LOWER CASE IN THE SOURCE. It is uppercased by CSS, not by the
   * string, so a translator is never handed SHOUTING to translate and a
   * locale whose script has no case (Hindi, Urdu) simply renders it as
   * written instead of unchanged-but-odd.
   */
  eyebrow: string;
  /**
   * The Ramp move: the headline breaks into a DARK clause and a MUTED clause
   * ("Cards & Expenses" / "that handle themselves"). Two fields, not one
   * string with a marker, so a translator can re-order them.
   */
  title: string;
  titleTail: string;
  blurb: string;
  vignette: VignetteKind;
  /**
   * The card's place on the `lg` bento.
   *
   * Owner, 2026-09-03: *"why are the feature cards the same size, if you look
   * on ramp theyre not the same size"*. He is right, and the first build was
   * wrong in a way that is invisible until you put the two side by side:
   * Ramp's grid is a 2-up row of wide cards over a 3-up row of narrow ones,
   * with the miniatures cropped differently in each, and that MIX is what
   * gives the section rhythm. A uniform 3×2 reads as a spec sheet.
   *
   * ⚠️ EXPLICIT `col`/`row`, NOT AUTO-FLOW. A bento with a `rowSpan: 2` in it
   * cannot be laid out by source order: auto-placement would push the cards
   * after the tall one into whatever hole was left, and the hole moves the
   * moment any card's height changes. Naming the cell makes the layout a
   * fact rather than an emergent property, and it is what lets the wave read
   * a card's real (row, col) — see `bentoDelay`.
   *
   * ⛔ THESE APPLY AT `lg` ONLY. Below that the grid is 2-up then 1-up and the
   * cards flow in SOURCE order, which is why the array is ordered
   * hero-first — owner: *"375 = single column with the two hero cards
   * first"*.
   */
  span: CardSpan;
  /** Namespace the copy will move to once `lib/i18n/en/landing.ts` gains it. */
  i18nKey: string;
};

/**
 * ⚠️ THE ARRAY ORDER IS THE MOBILE ORDER, AND IT IS NOT THE DESKTOP ORDER.
 * At `lg` every card names its own cell, so source order is irrelevant there.
 * Below `lg` the cards flow, so this order IS the layout — and the owner
 * pinned it: *"375 = single column with the two hero cards first"*.
 *
 * ═══ THE BENTO, AT lg, 12 COLUMNS ═════════════════════════════════════════
 *
 *   +-----------------------------------------------+
 *   | agent                                     12  |   copy left, well right
 *   +-----------------------+-----------------------+
 *   | earnings          6   | portfolio         6   |
 *   +---------------------------+-------------------+
 *   | planner               7   | drive         5   |
 *   +---------------------------+-------------------+
 *
 *   (2026-09-03, owner: "Use ramp Sizing" / "ramps layout is not that each
 *   card is the same width" / "The Inspiration Library shouldn't be a card
 *   because it's mentioned before" — one hero row, then two mixed rows.)
 *
 * ⛔ THE CELLS ARE CHOSEN BY THE SCREENSHOT, NOT THE OTHER WAY ROUND, AND THAT
 * IS THE SECOND VERSION OF THIS LAYOUT. The first bento picked widths from
 * editorial instinct and then squeezed a capture into each one; the owner's
 * verdict on the result was *"some of these screenshots don't look good or fit
 * in the card"* — a portfolio page zoomed to illegibility in a tall cell, a
 * trending rail chopped through its thumbnails, a settings screen reduced to a
 * wall of grey text. His rule, and it is the right one: *"pick the card
 * size/aspect to suit the crop — if a screenshot needs a wide well, give that
 * card a wide span; a tall one, a tall span."*
 *
 * So each cell's aspect is now within a few percent of its capture's:
 *
 *   agent        3.71:1  the research console, header to both chip rows
 *   drive        3.65:1  the promise line and the selected UGC deal
 *   portfolio    3.53:1  the public page's whole five-tile stat strip
 *   earnings     2.11:1  two money tiles, whole and large
 *   planner      2.00:1  four queue rows, titles and deal chips
 *   inspiration  0.90:1  two whole 9:16 thumbnails  <- the only tall one
 *
 * ⚠️ `object-cover` IS WHAT PUNISHES A MISMATCH. A 0.9:1 capture in a 3.5:1
 * well is not "a bit tight", it is 75% of the picture thrown away, off-centre,
 * with no way to say which 25% survives. Matching the aspect is what lets the
 * overlays below sit on the real elements they belong to, because nothing
 * shifts between the crop and the render.
 *
 * ⚠️ EVERY CARD STILL NAMES A FEATURE THAT SHIPS — see the file docblock.
 */
export const FEATURE_CARDS: FeatureCard[] = [
  {
    id: "agent", eyebrow: "assistant",
    title: "Ripple agent", titleTail: "answers before you ask",
    blurb: "Research a niche, read a brief, or fix a caption without leaving the page.",
    vignette: "agent",
    // 2026-09-03, owner: "just match the ramp sizing of the blocks" → "Use ramp
    // Sizing". Ramp's bento, measured at 2000px: a 1312px container, three
    // equal cards per row at ~420×526, 24px headings. So every card is 4 of 12
    // Sizing", then, on a first cut that made every card a third: "You realize
    // ramps layout is not that each card is the same width, right?" — so the
    // rows step down the way Ramp's do: one full-width hero card, two halves,
    // three thirds. Each card's aspect comes from its span (see `cardAspect`)
    // and its picture is cut by the card's bottom edge, which is Ramp's move.
    span: { col: 1, row: 1, colSpan: 12, rowSpan: 1 },
    i18nKey: "featureCards.agent",
  },
  {
    id: "planner", eyebrow: "scheduling",
    title: "Post planner", titleTail: "holds the whole week",
    blurb: "Every scheduled post, every account, on one board you can drag.",
    vignette: "planner",
    span: { col: 1, row: 3, colSpan: 7, rowSpan: 1 },
    i18nKey: "featureCards.planner",
  },
  {
    id: "earnings", eyebrow: "analytics",
    title: "Finance and metric tracking", titleTail: "adds itself up",
    blurb: "Earnings per deal and views per video, counted the day they land.",
    vignette: "earnings",
    span: { col: 1, row: 2, colSpan: 6, rowSpan: 1 },
    i18nKey: "featureCards.earnings",
  },
  {
    id: "drive", eyebrow: "uploads",
    title: "Google Drive uploader", titleTail: "posts what you drop",
    blurb: "Drop a video in the folder. Ripple schedules and posts it, hands-free.",
    vignette: "drive",
    span: { col: 8, row: 3, colSpan: 5, rowSpan: 1 },
    i18nKey: "featureCards.drive",
  },
  {
    id: "portfolio", eyebrow: "your page",
    title: "Creator portfolio", titleTail: "sells you while you sleep",
    blurb: "A public page of your best work, generated from the videos you posted.",
    vignette: "portfolio",
    span: { col: 7, row: 2, colSpan: 6, rowSpan: 1 },
    i18nKey: "featureCards.portfolio",
  },
];

/** The bento is 12 columns wide at `lg`. */
export const BENTO_COLUMNS = 12;

/**
 * Well height in px for a card, derived from its cell rather than set per
 * card — owner: *"each card's vignette is scaled to its well (the larger
 * cards get the more detailed crop)"*.
 *
 * ⚠️ ONE RULE, NOT SIX NUMBERS. Six hand-tuned heights drift the moment a
 * card moves cell; a function of the span cannot. The tall card gets roughly
 * double because it literally occupies two rows plus the gap between them.
 */
/**
 * The aspect ratio of the capture that goes in this card's well.
 *
 * ⚠️ THIS REPLACED A `wellHeight` IN PX, AND THE SWAP IS WHY THE FRAMING
 * FIXES HOLD. With a fixed height the well's shape was
 * (cell width / that number), which changes at every breakpoint and every
 * container width — so a crop composed to fit at 1440 was silently
 * `object-cover`-cropped somewhere else, off-centre, and that is how
 * thumbnails ended up "chopped at the bottom of the well" and stat tiles
 * "cut at the right edge". Giving the well the PICTURE'S OWN RATIO means the
 * capture fills it exactly, at every width, with nothing thrown away — which
 * is also what lets the overlays stay registered to the real elements they
 * point at.
 *
 * ⛔ AND IT ONLY WORKS WITH `items-start` ON THE GRID. A stretched card would
 * force its well taller than the ratio and re-introduce the crop; the section
 * therefore lets each card be its natural height, which is also where the
 * bento's vertical rhythm now comes from.
 *
 * ⚠️ THE TWO CARDS IN EACH BENTO ROW ARE CROPPED SO THEIR WELLS COME OUT THE
 * SAME HEIGHT, and that pairing is what fixes two defects at once:
 *
 *   row 1  agent 8 cols @ 1.60  +  earnings 4 cols @ 0.77
 *   row 2  planner 7 cols @ 1.40  +  inspiration 5 cols @ 0.98
 *   row 3  drive 6 cols @ 1.20  +  portfolio 6 cols @ 1.20
 *
 * (cellWidth / aspect) is equal within a row, so the grid's `items-stretch`
 * has nothing left to stretch. Get it wrong and you pick one of two failures
 * the owner has already rejected: `items-start` leaves the "weird gaps"
 * between cards, and stretching a card whose well is TALLER-aspect than its
 * picture makes `object-cover` scale to the height and eat the picture's LEFT
 * EDGE — which is exactly how a capture reading "$2,191.81" came out as
 * "1.81", and "RESEARCH CONSOLE" came out as "HE AGENT".
 *
 * ⛔ SO CHANGING ONE CARD'S CROP MEANS CHANGING ITS ROW PARTNER'S. They are a
 * pair, not six independent numbers.
 *
 * The numbers are the committed WebP dimensions, so they cannot drift from
 * the files: re-crop an asset and this changes with it.
 */
export function cropAspect(vignette: VignetteKind): number {
  // 2026-09-03, owner: "The screenshots need to be on parts of the screen
  // that actually mean something and actually show off the product well and
  // then not cut off." Every crop below is a WHOLE product region, clipped
  // from the signed-in app at 1440×900 @2x (see screen-vignette.tsx), and
  // the two cards of a row share an aspect so the row stays level:
  //   row 1  agent 12 cols (well is the right 60% of a horizontal card)
  //   row 2  earnings 6 cols @ 1.46  +  portfolio 6 cols @ 1.45
  //   row 3  planner 7 cols @ 2.09  +  drive 5 cols @ 1.49   (2.09/7 ≈ 1.49/5)
  switch (vignette) {
    case "agent": return 2124 / 1114;      // research console + transcribe card
    case "earnings": return 2288 / 1568;   // four stat tiles + earnings calendar
    case "planner": return 2224 / 1064;    // tabs, search, the UP NEXT queue
    case "portfolio": return 2014 / 1388;  // creator header, stats, two charts
    case "drive": return 1684 / 1134;      // Drive panel: deal, hashtags, caption
  }
}

/** Seconds between one diagonal of the wave and the next. */
export const WAVE_STEP_S = 0.085;
/** Seconds the heading gets before the first card leaves the floor. */
export const HEADING_LEAD_S = 0.16;

/**
 * Delay, in seconds, for the card at `index` when the grid is `columns` wide.
 *
 * The wave travels bottom-left → top-right in the sense the brief asked for:
 * the card nearest the reading origin (row 0, col 0) settles first and the
 * far corner settles last, with everything on the same anti-diagonal arriving
 * together. `HEADING_LEAD_S` keeps the heading strictly ahead of card 0 —
 * *"heading first"* — without a second timeline to keep in sync.
 */
export function entranceDelay(index: number, columns: number): number {
  const cols = Math.max(1, Math.floor(columns));
  const row = Math.floor(index / cols);
  const col = index % cols;
  return HEADING_LEAD_S + (row + col) * WAVE_STEP_S;
}

/**
 * Wave delay for a card at its BENTO cell, in seconds.
 *
 * `entranceDelay` above still owns the flowed grids (2-up, 1-up), where a
 * card's position really is a function of its index. At `lg` the cards name
 * their own cells, so index tells you nothing — owner: *"keep the wave
 * entrance ordered by the card's grid position"*.
 *
 * ⚠️ THE COLUMN TERM IS DIVIDED BY 4, AND THAT IS THE WHOLE TRICK. A bento
 * column is 1/12 of the width, not 1/3, so using `col - 1` raw would spread
 * the first row alone across eight steps — the far card would still be on the
 * floor after the near one had settled twice over, which reads as two
 * separate animations rather than one wave. Dividing by 4 maps the 12-column
 * axis back onto the same 0..2 range a three-up grid has, so the wave crosses
 * the section at one speed at every breakpoint.
 */
export function bentoDelay(span: CardSpan): number {
  const row = span.row - 1;
  const col = (span.col - 1) / 4;
  return HEADING_LEAD_S + (row + col) * WAVE_STEP_S;
}

/** Longest bento delay plus one travel — the wall-clock wave at `lg`. */
export function bentoWaveDuration(cards: FeatureCard[]): number {
  if (cards.length === 0) return 0;
  return Math.max(...cards.map((c) => bentoDelay(c.span))) + WAVE_TRAVEL_S;
}

/**
 * `cardPhase`, but for a bento cell — what the harness samples at `lg`.
 * Same eased shape and same guarantees (clamped, monotone) as `cardPhase`;
 * only the delay source differs.
 */
export function bentoPhase(
  progress: number,
  span: CardSpan,
  cards: FeatureCard[],
): { opacity: number; y: number; scale: number } {
  const t = Math.min(1, Math.max(0, progress)) * bentoWaveDuration(cards);
  const p = Math.min(
    1,
    Math.max(0, (t - bentoDelay(span)) / WAVE_TRAVEL_S),
  );
  const e = 1 - Math.pow(1 - p, 3);
  return {
    opacity: e,
    y: WAVE_RISE_PX * (1 - e),
    scale: WAVE_SCALE_FROM + (1 - WAVE_SCALE_FROM) * e,
  };
}

/**
 * The spring the cards ride in on. Overshoots slightly (`damping` under the
 * critical value for this stiffness) because *"settle like waves"* is a
 * settle, not a stop: a card that arrives and holds dead still on the first
 * frame reads as a fade-in with extra steps.
 */
export const WAVE_SPRING = {
  type: "spring" as const,
  stiffness: 190,
  damping: 20,
  mass: 0.9,
};

/**
 * The offset a card DROPS FROM — negative, i.e. from ABOVE the grid.
 *
 * ⚠️ IT USED TO BE +56 (rising from below) AND THAT WAS THE WRONG GESTURE.
 * Owner: *"this section should fade in like a wave like staggered dropping
 * down"*. Rising from below reads as a list loading; dropping from above with
 * a spring overshoot reads as weight landing, which is what a wave settling
 * looks like.
 */
export const WAVE_RISE_PX = -40;
export const WAVE_SCALE_FROM = 0.965;

/** How long one card takes to travel, once its delay has elapsed. */
export const WAVE_TRAVEL_S = 0.62;

/** Wall-clock length of the whole wave at `columns` wide, for `n` cards. */
export function waveDuration(n: number, columns: number): number {
  if (n <= 0) return 0;
  return entranceDelay(n - 1, columns) + WAVE_TRAVEL_S;
}

/**
 * The card's visual state at a NORMALISED progress through the whole wave.
 *
 * ⚠️ THIS EXISTS FOR THE HARNESS AND FOR THE TEST, NOT FOR PRODUCTION. On the
 * real page the entrance is a `whileInView` spring, which is both nicer (it
 * overshoots) and impossible to sample: there is no "progress 0.45" of a
 * spring you can screenshot. `app/review/harness/feature-cards` drives this
 * function instead, so any frame of the wave can be captured by URL rather
 * than by scrolling to a guessed pixel offset — the same trick, and the same
 * reason, as `CheckerFlip`'s `progressOverride`.
 *
 * The eased shape here is a close approximation of the spring's path, minus
 * the overshoot. It is deliberately NOT the production animation and must not
 * become it.
 */
export function cardPhase(
  progress: number,
  index: number,
  columns: number,
  total: number,
): { opacity: number; y: number; scale: number } {
  const span = waveDuration(total, columns);
  const t = Math.min(1, Math.max(0, progress)) * span;
  const start = entranceDelay(index, columns);
  const raw = (t - start) / WAVE_TRAVEL_S;
  const p = Math.min(1, Math.max(0, raw));
  // easeOutCubic — monotone, so a sampled frame never reads as "going back".
  const e = 1 - Math.pow(1 - p, 3);
  return {
    opacity: e,
    y: WAVE_RISE_PX * (1 - e),
    scale: WAVE_SCALE_FROM + (1 - WAVE_SCALE_FROM) * e,
  };
}

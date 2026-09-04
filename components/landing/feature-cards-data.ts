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
  | "inspiration"
  | "portfolio";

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
  /** Namespace the copy will move to once `lib/i18n/en/landing.ts` gains it. */
  i18nKey: string;
};

export const FEATURE_CARDS: FeatureCard[] = [
  {
    id: "agent",
    eyebrow: "assistant",
    title: "Ripple agent",
    titleTail: "answers before you ask",
    blurb: "Research a niche, read a brief, or fix a caption without leaving the page.",
    vignette: "agent",
    i18nKey: "featureCards.agent",
  },
  {
    id: "drive",
    eyebrow: "uploads",
    title: "Google Drive uploader",
    titleTail: "posts what you drop",
    blurb: "Drop a video in the folder. Ripple schedules and posts it, hands-free.",
    vignette: "drive",
    i18nKey: "featureCards.drive",
  },
  {
    id: "planner",
    eyebrow: "scheduling",
    title: "Post planner",
    titleTail: "holds the whole week",
    blurb: "Every scheduled post, every account, on one board you can drag.",
    vignette: "planner",
    i18nKey: "featureCards.planner",
  },
  {
    id: "earnings",
    eyebrow: "analytics",
    title: "Finance and metric tracking",
    titleTail: "adds itself up",
    blurb: "Earnings per deal and views per video, counted the day they land.",
    vignette: "earnings",
    i18nKey: "featureCards.earnings",
  },
  {
    id: "inspiration",
    eyebrow: "research",
    title: "Inspiration library",
    titleTail: "shows what is working",
    blurb: "Trending videos in your niche, saved and transcribed in one click.",
    vignette: "inspiration",
    i18nKey: "featureCards.inspiration",
  },
  {
    id: "portfolio",
    eyebrow: "your page",
    title: "Creator portfolio",
    titleTail: "sells you while you sleep",
    blurb: "A public page of your best work, generated from the videos you posted.",
    vignette: "portfolio",
    i18nKey: "featureCards.portfolio",
  },
];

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

/** The offset a card rises FROM. Transform-only, so it never triggers layout. */
export const WAVE_RISE_PX = 56;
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

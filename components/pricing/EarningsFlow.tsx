"use client";

/**
 * THE EARNINGS TYPEFORM — one question per screen, full viewport, no
 * scroll-jacking. It is the SAME component on the landing page and on
 * `/pricing/decide`; see {@link EarningsFlowProps}.
 *
 * Owner, on why the two surfaces are one form: *"Make their plan cards also
 * for building the type form, like the landing page type form and also the
 * decision screen type form. They should do the same form, right? Just have it
 * connected."* A visitor who fills it out on the landing page and later signs
 * up is NOT asked again — that is what makes it one form rather than two that
 * look alike. A second copy on the decision page is exactly how the two would
 * drift, so there is one.
 *
 * ═══ THE RULES THIS COMPONENT EXISTS TO KEEP ═══════════════════════════════
 * 1. IT IS A FLOW. One question per screen, a progress rail, Back/Next. The
 *    outcome exists only on the last screen; no live headline updates beside
 *    the controls, because that turns a flow back into a widget.
 * 2. NO PRICE, ANYWHERE, BEFORE THE REVEAL. Not a plan name, not a dollar
 *    figure for RippleUGC, not the word "credits". The only dollars on a
 *    question screen are the visitor's OWN base pay. A test asserts this on
 *    the RENDERED TEXT of every pre-reveal screen, not on a source grep,
 *    because one helpful "Pro starts at $149" in a hint would undo it
 *    silently.
 * 3. EVERY NUMBER COMES FROM lib/landing/earnings-flow.ts. No arithmetic in
 *    JSX, no magic minutes, no second month length.
 * 4. NOTHING TOUCHES THE SCROLL POSITION EXCEPT A LINK THE VISITOR CLICKED.
 *    See "TAKING THE VIEWPORT" below.
 *
 * Defaults are pre-filled on every screen, so "Next x6" is a complete run.
 *
 * ═══ TAKING THE VIEWPORT WITHOUT SCROLL-JACKING ════════════════════════════
 * The stage is a normal-flow element that is `min-height: 100svh` tall. When
 * the visitor scrolls to it, it fills the screen BECAUSE IT IS THAT TALL — not
 * because anything intercepted a wheel event. There is no `wheel`,
 * `touchmove` or `scroll` listener anywhere in this file and no
 * `body { overflow: hidden }`. The back button, Page Down, Home, End, spacebar
 * scrolling, find-in-page, the screen-reader virtual cursor and reader mode
 * all keep working, for free, because none of them were fought.
 *
 * `scroll-snap-align: start` on the stage plus `scroll-snap-type: y proximity`
 * on the scroll container (app/globals.css) settles it flush when the visitor
 * stops near it. ⚠️ NOTHING MAY DEPEND ON THAT FIRING. `proximity` is
 * discretionary in the spec and Chromium, Firefox AND WebKit may all decline
 * depending on distance, velocity and input device. The GUARANTEE is the
 * height; the alignment is a nicety.
 *
 * ⚠️ THE PAGE'S FIXED NAV IS 56px AND SITS ON TOP OF EVERYTHING (`fixed
 * top-0 inset-x-0 z-50 h-14`). A full-`svh` stage whose own bar is also 56px
 * puts the step counter and the exit UNDERNEATH it at the exact moment a snap
 * succeeds. Hence {@link NAV_HEIGHT_PX}: the stage is `100svh` minus the nav,
 * with a matching `scroll-margin-top` so a snap or an anchor lands below it.
 * A guard test pins the nav's own height to this constant.
 *
 * ═══ ⚠️ `svh` DOES NOT TRACK THE ON-SCREEN KEYBOARD ════════════════════════
 * Since Chrome 108 on Android, and on iOS Safari, the keyboard shrinks only
 * the VISUAL viewport. The layout viewport and every viewport unit stay put,
 * so a `100svh` stage does not shrink, height media queries do not
 * re-evaluate, and a sticky footer sits behind the keyboard. The real
 * mechanism is `window.visualViewport`, which this component subscribes to and
 * writes out as `--kb-inset`. Absent (old browsers, SSR) it is `0px`, which is
 * exactly the no-keyboard behaviour.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { InfoTip } from "@/components/ui/InfoTip";
import { CreditsTip } from "./CreditsTip";
/*
 * ⚠️ RE-EXPORTED ON PURPOSE. `app/LandingClient.tsx` already imports
 * `BoostedTip` from this module for the plan cards' boosted row; the credits
 * row wants the same treatment, and a second import path for a sibling
 * tooltip is how two surfaces start disagreeing about which `i` is which.
 */
export { CreditsTip };
import { ArrowLeft, ArrowRight, Check, RotateCcw, X } from "lucide-react";

import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  PLAN_AUTOMATED_LEGS,
  VIDEO_LEGS,
  computeEarningsFlow,
  computeDealCapacityProjection,
  computePlanVideoDay,
  dealScaledMonthlyIncome,
  dealScaledVideosPerDay,
  exceedsPhysicalDay,
  formatHours,
  formatMoney,
  vaWarmPostMonthUsd,
  VA_WARM_POST_USD_PER_POST_PER_PLATFORM,
  RIPPLE_WARM_POST_USD_PER_POST,
  WARMUP_PLATFORMS_PER_ACCOUNT_SET,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
/*
 * ⛔ THE TWO BOOSTED FACTS ARE IMPORTED, NEVER TYPED. Beat two's why line names
 * how many boosted deals each tier includes and what an extra one costs a
 * month; a literal here would be a second price list beside the one the ledger
 * charges from (lib/plan/boosted-campaigns.ts).
 */
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
/*
 * ⚠️ A VALUE IMPORT, AND IT IS SAFE. The cycle the header of
 * lib/landing/earnings-flow.ts warns about is between THOSE TWO MODULES —
 * pricing-display imports the earnings arithmetic, so the arithmetic may only
 * import its types back. This file is a leaf consumer of both and closes
 * nothing: app/LandingClient.tsx has imported `PRICING` as a value all along.
 * The plan beat needs the real price (owner, 2026-09-04: *"the pricing cards
 * are right under the thing"* — the recommendation has to say what it costs),
 * and the cards' step needs both prices for the interval toggle.
 */
import { PRICING, SOLD_TIERS, formatPrice, type SoldTier } from "@/lib/pricing-display";
import { creditBreakdown, formatCredits } from "@/lib/pricing/credit-breakdown";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  FLOW_ANSWER_DEFAULTS,
  FLOW_SCREENS,
  RESULT_BEATS,
  REVEAL_STEP,
  readField,
  writeField,
  type FlowAnswers,
  type ResultBeat,
} from "./flow/screens";
import { writeAnswers } from "./flow/storage";
import {
  derivePosted,
  planEditingBudget,
  recommendPlan,
  type PlanNeeds,
  type Recommendation,
  type TierFit,
} from "./flow/recommend";
import {
  BoostedDiagram,
  CreditSpend,
  AnswerFigures,
  DealsPossible,
  GraphicHeading,
  TimeSplit,
  VaCompare,
  VideosADay,
  type CreditSegment,
  type DayColumn,
  type DealColumn,
} from "./flow/graphics";
import { WaterTransition } from "./flow/WaterTransition";
import { waterDropScale, waterGroundFor, waterRadius } from "./flow/water";

/**
 * The height of the page's fixed nav, in pixels. ONE constant, not typed
 * twice: the stage subtracts it from `100svh` and uses it as
 * `scroll-margin-top`. `app/__tests__/landing-typeform.test.ts` asserts the
 * nav in `app/page.tsx` is still `h-14`, so the two cannot drift apart.
 */
export const NAV_HEIGHT_PX = 56;

/**
 * i18n-exempt: tier names are PRODUCT names, the same word on the card, on the
 * Stripe receipt and in every language. Translating them would invent tiers.
 */
const TIER_NAME: Record<SoldTier, string> = {
  lite: "Lite",
  pro: "Pro",
  max: "Max",
};

const CHIP =
  "inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border px-4 py-2.5 text-control transition-colors duration-state ease-state";
const CHIP_ON =
  "border-[var(--loud-link)] bg-[color-mix(in_srgb,var(--loud-link)_18%,transparent)] text-[var(--loud-text)]";
const CHIP_OFF =
  "border-[var(--loud-hairline)] text-[var(--loud-muted)] hover:border-[var(--loud-link)] hover:text-[var(--loud-text)]";
const GHOST_BUTTON =
  "inline-flex items-center gap-2 border border-[var(--loud-hairline)] px-4 py-2.5 text-control text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-[var(--loud-text)] disabled:cursor-default disabled:opacity-40";
const PRIMARY_BUTTON =
  "inline-flex items-center gap-2 bg-[var(--accent-fill)] px-6 py-2.5 text-control text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]";

/**
 * MEASURE THE MOVE, then start it. Called synchronously from `goTo`, BEFORE the
 * step changes, because everything it needs is about to disappear: the answer
 * that was chosen is on the outgoing screen, and the colour on screen is the
 * plate the ring has to be laid over.
 *
 * Writes the run's geometry to the stage as custom properties (they inherit,
 * so the ring, the bar's clip and the canvas all read the same numbers):
 *   --flow-from / -ink / -muted   what is on screen NOW — the plate under a
 *                                 forward ring, the ring itself on Back, and
 *                                 the ink the leaving screen keeps
 *   --flow-ox / --flow-oy         where the drop lands, in stage coordinates
 *   --flow-r                      the ring's radius: the farthest corner
 *   --flow-drop                   the drop's scale relative to that ring
 *   --flow-bar-ox / --flow-bar-oy the same origin in the sticky bar's own box
 *
 * Returns false — and writes nothing — when the move cannot be seen: no layout
 * (jsdom, a `display: none` ancestor) or `prefers-reduced-motion`. The caller
 * then cuts cleanly, with ground and ink switching in one frame.
 *
 * ⚠️ THE ORIGIN. Forward: the chosen chip (the `:checked` radio's label) when
 * the screen has one, else the Next button — a slider screen has no chip, and
 * the finger is on Next. Back: the Back button, always; the previous screen's
 * answer is not on screen yet to be landed on.
 *
 * ponytail: `--flow-from` is the stage's COMPUTED background, which during an
 * in-flight run is already the destination colour — so a second Next inside
 * ~800ms starts from a uniformly finished plate rather than from the exact
 * half-swept frame. Snapshotting the layers would fix it; nobody has asked.
 */
function beginWater(
  stage: HTMLElement | null,
  bar: HTMLElement | null,
  button: HTMLElement | null,
  back: boolean,
): boolean {
  if (!stage) return false;
  const rect = stage.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return false;
  }
  const chosen = back
    ? null
    : stage
        .querySelector<HTMLInputElement>(
          '[data-flow-screen][data-active="true"] input:checked',
        )
        ?.closest("label");
  const at = (chosen ?? button)?.getBoundingClientRect();
  const ox = at ? at.left + at.width / 2 - rect.left : rect.width / 2;
  const oy = at ? at.top + at.height / 2 - rect.top : rect.height * 0.86;
  const r = waterRadius(ox, oy, rect.width, rect.height);
  const styles = getComputedStyle(stage);
  const barRect = bar?.getBoundingClientRect() ?? rect;
  const set = (name: string, value: string) => stage.style.setProperty(name, value);
  set("--flow-from", styles.backgroundColor);
  set("--flow-from-ink", styles.getPropertyValue("--loud-text"));
  set("--flow-from-muted", styles.getPropertyValue("--loud-muted"));
  set("--flow-ox", `${ox}px`);
  set("--flow-oy", `${oy}px`);
  set("--flow-r", `${r}px`);
  set("--flow-h", `${rect.height}px`);
  set("--flow-drop", String(waterDropScale(r)));
  set("--flow-bar-ox", `${ox - (barRect.left - rect.left)}px`);
  set("--flow-bar-oy", `${oy - (barRect.top - rect.top)}px`);
  return true;
}

export interface EarningsFlowProps {
  /**
   * Fires when the visitor reaches the reveal, with their completed answers.
   * The parent holds `completed` + the answers and hands the projection down
   * to the cards — the cards never reach into this component's state.
   */
  onComplete?: (answers: EarningsFlowInput, needs: PlanNeeds) => void;
  /** Fires on Start over, so the parent can revert the cards' badges. */
  onReset?: () => void;
  /** Pre-fill, for a redo of stale answers. Defaults to `FLOW_DEFAULTS`. */
  initialAnswers?: EarningsFlowInput;
  /**
   * Pre-fill for the PLAN half. Separate from `initialAnswers` because the two
   * halves are stored as separate objects (see `FlowAnswers`), and because an
   * older answer set can legitimately carry one and not the other.
   */
  initialNeeds?: PlanNeeds;
  /** Open directly on the reveal — a restored, still-fresh answer set. */
  startOnReveal?: boolean;
  /** A caption above screen 1: "Still about right? These are from 12 Mar." */
  prefilledNote?: string | null;
  /**
   * Where the X and "See what each plan gets you" go. Both go through ONE
   * shared handler, and on the landing page it is a real in-page anchor.
   */
  plansHref?: string;
  /**
   * `/pricing/decide` has no `#plans` section to scroll to — it swaps its own
   * view instead. When supplied, the two controls call this rather than
   * navigating.
   */
  onExit?: () => void;
  /**
   * The plan cards, rendered INSIDE the reveal — at its end, after the
   * recommendation and the savings. Owner, 2026-09-03, on a second pricing
   * block below the typeform: *"Why does this pricing section still exist? I
   * just want you to combine it with the previous type form and screen
   * section."* The landing passes its cards here; /pricing/decide and the
   * tests pass nothing and get the reveal as it was. The per-tier fit table
   * renders either way — it is the working, the cards are the offer.
   */
  plans?: ReactNode;
}

export function EarningsFlow({
  onComplete,
  onReset,
  initialAnswers,
  initialNeeds,
  startOnReveal = false,
  prefilledNote = null,
  plansHref = "#plans",
  onExit,
  plans,
}: EarningsFlowProps = {}) {
  const t = useEditorT("landing");
  const uid = useId();
  /**
   * ONE state object for BOTH halves of the form. `answers` below is a read of
   * its earnings half and is what every existing line keeps using; the plan
   * half is `all.needs`. Two `useState`s would let a screen write one and the
   * completion handler read the other.
   */
  const [all, setAll] = useState<FlowAnswers>({
    earnings: initialAnswers ?? FLOW_ANSWER_DEFAULTS.earnings,
    needs: initialNeeds ?? FLOW_ANSWER_DEFAULTS.needs,
  });
  const answers = all.earnings;
  const setAnswers = useCallback(
    (update: (prev: EarningsFlowInput) => EarningsFlowInput) =>
      setAll((prev) => ({ ...prev, earnings: update(prev.earnings) })),
    [],
  );
  const [step, setStep] = useState(startOnReveal ? REVEAL_STEP : 0);
  /** Screens where the visitor chose "other" and is typing their own number. */
  const [othersOpen, setOthersOpen] = useState<Record<string, boolean>>({});
  /** Raw text of each "other" field, so a half-typed value is not clamped. */
  const [otherText, setOtherText] = useState<Record<string, string>>({});

  const stageRef = useRef<HTMLElement | null>(null);
  const fieldsetRefs = useRef<(HTMLFieldSetElement | null)[]>([]);
  const revealRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  /**
   * Focus moves on a NAVIGATION, never on first paint. Without this the stage
   * would steal focus (and, on WebKit, the scroll position) from whatever the
   * visitor was actually reading at the top of the page.
   */
  const navigated = useRef(false);

  /**
   * ⛳ HOW MANY BEATS THE RESULT HAS ON THIS SURFACE, AND WHY IT IS `onExit`
   * THAT DECIDES. `/pricing/decide` owns a card view of its own and passes
   * `onExit` to swap to it, so its chapter ends on the PLAN beat and hands
   * over. The landing passes its cards in as `plans` and gets the third beat,
   * which is what the owner asked for in place of the deleted "See what each
   * plan gets you" button.
   *
   * ⛔ NOT gated on `plans` being non-null. The landing computes `plans` from
   * its own `flowAnswers`, which is set by `onComplete` — so `plans` is null
   * for the render in which the visitor first reaches the chapter, and a beat
   * count that flickered would take the progress rail with it.
   */
  const resultBeats: readonly ResultBeat[] = onExit
    ? RESULT_BEATS.slice(0, RESULT_BEATS.length - 1)
    : RESULT_BEATS;
  const lastStep = REVEAL_STEP + resultBeats.length - 1;
  const totalScreens = lastStep + 1;
  const isReveal = step >= REVEAL_STEP;
  /** Which beat of the result chapter is on screen, or `null` on a question. */
  const beat: ResultBeat | null = isReveal
    ? (resultBeats[Math.min(step - REVEAL_STEP, resultBeats.length - 1)] ?? null)
    : null;
  const result = useMemo(() => computeEarningsFlow(answers), [answers]);
  /*
   * ⛔ THE BILLING INTERVAL IS NOT STATE HERE, AND THAT IS DELIBERATE. The
   * owner's *"Also I don't see the yearly toggle to get to the yearly prices"*
   * is about the CARDS, and the cards are `plans` — a node the page hands in.
   * A toggle in this column driving prices in a node this component cannot see
   * would need `plans` to become a render prop; the page already owns both the
   * cards and (since 2026-09-04) the toggle above them, and reads the
   * remembered choice through `readInterval` in ./flow/storage.
   */

  /* ── The on-screen keyboard. See the header. ───────────────────────────── */
  const [keyboardInset, setKeyboardInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    // Unsupported → 0px, which is exactly today's no-keyboard behaviour.
    if (!vv) return;
    const sync = () => {
      // A few pixels of rounding is not a keyboard. 80px is well under any
      // real soft keyboard and well over browser-chrome jitter.
      const inset = Math.max(0, window.innerHeight - vv.height);
      setKeyboardInset(inset > 80 ? Math.round(inset) : 0);
    };
    sync();
    // ⚠️ These are `visualViewport` events, NOT window scroll/wheel events.
    // Nothing here reads or writes `window.scrollY`; this only measures.
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, []);

  /* ── Focus follows the screen, and the screen is brought into view ─────── */
  useEffect(() => {
    if (!navigated.current) return;
    const target = isReveal ? revealRef.current : fieldsetRefs.current[step];
    // `preventScroll` matters: the browser's own "scroll the focused thing into
    // view" is a scroll we did not choose the destination of, and on WebKit it
    // is not honoured consistently. We do the scroll ourselves, below, where
    // the destination is exact.
    target?.focus({ preventScroll: true });

    /*
     * ═══ THE ANSWER MUST BE VISIBLE WITHOUT THE VISITOR MOVING ═════════════
     * Owner, 2026-09-01: *"why is the typeform making you scroll up"*.
     *
     * ⚠️ THE STAGE WAS RESTING 56px TOO LOW, MEASURED: at a 900px viewport it
     * sat at `top: 112` instead of `top: 56`, which put the last 56px of it —
     * the sticky bar holding BACK and NEXT — below the fold. The offset was
     * applied TWICE: this stage carries `scroll-margin-top: NAV_HEIGHT_PX`
     * AND app/globals.css sets `scroll-padding-top: var(--nav-height)` on the
     * scroll container, and a browser adds them. Advancing then left the
     * visitor looking at the wrong part of a screen they had to scroll to
     * finish.
     *
     * ⛔ NOT `scrollIntoView`, precisely because that is the API both offsets
     * apply to — it would land at 112 again. An explicit absolute target
     * bypasses both and is exact on every browser. ⛔ And NOT a blanket
     * `scrollTo(0)` on every step, which would fight a visitor who scrolled
     * deliberately.
     *
     * THE THREE CONDITIONS THIS RUNS UNDER, all of which matter:
     *   1. `navigated.current` — never on first paint. Unchanged, and it is
     *      what keeps the stage from stealing the page on load.
     *   2. Only when the stage is actually out of position (a 4px dead band,
     *      so sub-pixel layout never triggers a scroll).
     *   3. Only as the consequence of a click or a keypress the visitor made,
     *      which is the same permission the exit anchors already had. Nothing
     *      here listens to `wheel`, `touchmove` or `scroll`; the honest claim
     *      in this file's header is unchanged.
     */
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    /*
     * ⚠️ A STAGE WITH NO LAYOUT HAS NO POSITION TO CORRECT, and skipping it is
     * correct in a browser as well as in a test: a zero-height box is behind a
     * `display: none` ancestor, so scrolling "to" it would move the page to an
     * arbitrary place the visitor cannot see.
     *
     * It is also what keeps this out of jsdom. Every rect there is 0, so
     * without this the effect computes a -56px offset on EVERY step of EVERY
     * test and calls `window.scrollTo`, which jsdom does not implement — it
     * raises a jsdomError that vitest reports as `Errors 1 error` and exits
     * non-zero with zero failed tests. That is the teardown-error class from
     * #745, and it turns a green suite red. ⛔ Do not "fix" that by stubbing
     * `scrollTo` in a setup file: the guard belongs here, because the
     * behaviour it describes is real.
     */
    if (rect.height === 0) return;
    const offset = rect.top - NAV_HEIGHT_PX;
    if (Math.abs(offset) <= 4) return;
    window.scrollTo({ top: window.scrollY + offset });
  }, [step, isReveal]);

  /**
   * Which way the visitor last moved. It drives ONE thing: the sign of
   * `--flow-shift` in app/globals.css, so the incoming screen enters from the
   * side you came from. Forward feels forward, Back feels back.
   *
   * ⚠️ It is a data attribute and NOT a class, and it holds no other meaning:
   * nothing branches on it in JS, so a stale value can only ever make one
   * transition travel the wrong way, never strand a screen. Under
   * `prefers-reduced-motion` the whole rule collapses to 0ms and this is inert.
   */
  const [dir, setDir] = useState<"forward" | "back">("forward");
  /**
   * ═══ THE WATER, ONE RUN PER NAVIGATION ════════════════════════════════════
   * `run` counts the navigations that PLAY; 0 is the resting state, and it is
   * what the ring, the old plate and the canvas key on — a new number mounts
   * fresh layers, so a second Next mid-run simply starts the next run.
   * `leaving` is the screen on its way out: it stays mounted, inert and
   * `aria-hidden`, for exactly the length of the run so it can sink and
   * dissolve under the ring's edge instead of being cut in one frame.
   *
   * ⚠️ NEITHER IS SET WHEN THE MOVE CANNOT BE SEEN — `beginWater` refuses a
   * stage with no layout (jsdom, `display: none`) and a visitor who asked for
   * reduced motion. Both get the clean cut: ground and ink switch in the same
   * frame, and no screen is ever mounted twice.
   */
  const [run, setRun] = useState(0);
  const [leaving, setLeaving] = useState<number | null>(null);
  const endRun = useCallback(() => {
    setLeaving(null);
    setRun(0);
  }, []);

  const goTo = useCallback(
    (next: number) => {
      navigated.current = true;
      // ⛔ NOT inside a `setStep` updater. Updaters must stay pure — React
      // double-invokes them in Strict Mode — and a cosmetic comparison against
      // the rendered `step` is both correct here and one line.
      //
      // ⬅️ 2026-09-04: THE SHARED-ELEMENT MORPH WENT WITH THE THREE DIRECTIONS.
      // `document.startViewTransition` + `flushSync` lived here to morph one
      // question into the next for direction B. The owner picked water instead
      // (*"When you hit Next it should show a cool effect ... big water
      // droplets coming down, ripple effects, or any wave effects"*), and a
      // page-wide capture is a second, competing transition on the same click.
      // The water is measured HERE, synchronously, before the state changes:
      // the origin is where the answer was chosen and the old colour is what
      // is on screen right now, and both are gone the frame the step moves.
      const back = next < step;
      setDir(back ? "back" : "forward");
      const plays = beginWater(
        stageRef.current,
        barRef.current,
        back ? backRef.current : nextRef.current,
        back,
      );
      // ⛔ The reveal is never a leaving screen: its figure counts up on mount
      // and would count again while fading. It cuts, and the ring drains.
      setLeaving(plays && !isReveal ? step : null);
      setRun((r) => (plays ? r + 1 : 0));
      setStep(next);
    },
    [isReveal, step],
  );

  const advance = useCallback((snapshot?: FlowAnswers) => {
    // ⛳ THE CHAPTER IS WALKED, NOT SCROLLED. Advancing past the last question
    // now keeps advancing — through the realisation, the plan and the cards —
    // and only the LAST beat is a dead end.
    if (step >= lastStep) return;
    const next = step + 1;
    const payload = snapshot ?? all;
    goTo(next);
    if (next === REVEAL_STEP) {
      // ⚠️ localStorage IS the store for this feature (owner ruling — see
      // components/pricing/flow/storage.ts). Completion is the only moment it
      // is written, and it is stamped with the time the visitor said it.
      /**
       * ⛳ `posted` IS DERIVED ON THE WAY OUT, NOT ANSWERED (2026-09-04).
       * `recommendPlan` derives it again from the earnings half, so this is
       * belt-and-braces — but a payload that stored the untouched
       * `NEED_DEFAULTS.posted` beside a volume answer of ten is a stored
       * contradiction, and the next reader of that key is not always this
       * component. Owner: *"initially in the form I said I can make 10 but its
       * saying 5 without ripple? this is a bug"*.
       *
       * ⚠️ WHEN A CHIP CLICK ADVANCES, pass the just-written snapshot. `setAll`
       * has not committed yet, so `all` would still be the previous screen.
       */
      const needs = { ...payload.needs, posted: derivePosted(payload.earnings) };
      writeAnswers(payload.earnings, needs);
      onComplete?.(payload.earnings, needs);
    }
  }, [all, goTo, lastStep, onComplete, step]);

  /**
   * ONE forward action for the whole stage, so Enter and the primary button can
   * never disagree. It is `advance` everywhere except the last beat of a
   * surface that owns its own card view (`/pricing/decide`), where forward
   * means "hand over" rather than "one more beat".
   */
  const goForward = useCallback(() => {
    if (isReveal && onExit && step === lastStep) return onExit();
    advance();
  }, [advance, isReveal, lastStep, onExit, step]);

  const startOver = useCallback(() => {
    setAll(FLOW_ANSWER_DEFAULTS);
    setOthersOpen({});
    setOtherText({});
    goTo(0);
    onReset?.();
  }, [goTo, onReset]);

  /*
   * ⬅️ THE THREE AMBIENCE DIALS ARE GONE (2026-09-04), and so is the
   * `DirectionBackground` they fed. `fieldIntensity`, `editingDial` and
   * `boostingDial` mapped the answers onto a comb-line field, a glyph drift and
   * a particle field — the three directions the owner asked to see side by side
   * on 2026-09-03 and then rejected: *"For this typeform can you get rid of
   * these weird graphs?"* Nothing else read them. What replaces them is not
   * another ambience: it is a transition, so it is keyed on the STEP rather
   * than on an answer, and it lives in ./flow/water.ts.
   */

  /*
   * ⬅️ `goToPlans` DELETED 2026-09-04, WITH THE ONE CONTROL THAT CALLED IT.
   * Owner, on the reveal's "See what each plan gets you": *"Why is there a
   * button to go to the prices of the plans when, legit, the pricing cards are
   * right under the thing? Either make it a separate page or a separate step
   * after the conclusion where the pricing cards reveal themselves, or just
   * remove these buttons or replace them somewhere else"*. The cards are a
   * STEP now (`RESULT_BEATS`), so there is nothing to shortcut to and no
   * anchor left to handle.
   *
   * ⚠️ `plansHref` SURVIVES AND IS STILL LOAD-BEARING: Escape uses it, below.
   * That is the keyboard's way out of the questions and it is not an
   * advertised shortcut past them — the distinction the deleted "Skip to
   * pricing" control got wrong in 2026-09-01.
   */

  /**
   * Escape leaves the questions. It has exactly one owner inside this stage —
   * there is no popover here to fight it for the key (the info panels live on
   * the plan cards, below, and stop their own Escape from propagating).
   */
  const onKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (onExit) return onExit();
    document.querySelector(plansHref)?.scrollIntoView({ block: "start" });
  };

  const screen = FLOW_SCREENS[Math.min(step, FLOW_SCREENS.length - 1)];

  return (
    <section
      ref={stageRef}
      aria-labelledby={`${uid}-stage`}
      /* Read only by CSS — see `--flow-shift` in app/globals.css. */
      data-flow-dir={dir}
      /* ═══ THE GROUND CYCLES WITH THE STEPS ══════════════════════════════
         Owner, 2026-09-04: *"It could change the background color to a darker
         blue, a lighter blue, or white alongside a different animation
         effect"*. Read only by CSS: each value re-declares the `--loud-*`
         tokens the whole stage is painted from, so ONE attribute re-grounds the
         plate, the hairlines, the chips and the ghost numeral together, and the
         crossfade is a `background-color`/`color` transition on
         `--duration-state`.

         ⚠️ ALL FOUR QUESTION GROUNDS ARE DECLARED, INDEX `0` INCLUDED. An
         earlier draft let `0` inherit the mount's ground; that was right on the
         landing (Klein) and wrong on /pricing/decide, whose mount is already
         the navy index 1 paints — measured, steps 0 and 1 came back the same
         colour and the first Next changed nothing but the motion. The ONE
         screen that still keeps the mount's own ground is the reveal, which
         `waterGroundFor` returns `WATER_GROUND_HOME` for and app/globals.css
         declares nothing against. See components/pricing/flow/water.ts. */
      data-flow-ground={waterGroundFor(step, isReveal)}
      /* Present for the length of one run. It is what the incoming screen's
         rise, the numeral's beat and the bar's ring are gated on, so first
         paint, reduced motion and a stage with no layout all get a still
         stage with nothing animating on it. */
      data-flow-run={run > 0 ? "" : undefined}
      className="surface-display graticule relative w-full"
      style={
        {
          // ⚠️ `svh`, never `vh`: `100vh` on iOS Safari is the LARGE viewport,
          // so a `100vh` stage is taller than the screen and the Next bar sits
          // under the browser chrome. `--kb-inset` is the keyboard (see the
          // header) and is `0px` on every desktop and every browser without
          // `visualViewport`.
          "--kb-inset": `${keyboardInset}px`,
          scrollMarginTop: `${NAV_HEIGHT_PX}px`,
          scrollSnapAlign: "start",
        } as React.CSSProperties
      }
    >
      {/* The stage's own name. NOT the first question: a landmark labelled
          with a question changes its name as the visitor advances, and a
          screen reader's landmark list becomes six different sections. */}
      <h2 id={`${uid}-stage`} className="sr-only">
        {t("flow.stage.label")}
      </h2>
      {/* STATEMENT MOMENT 1 of 3 — THE WATER. ONE move per Next, and the
          stage's colour is a beat of it rather than a crossfade beside it:
          the old plate is held underneath, and a drop in the NEXT ground's
          colour lands on the chosen answer and expands as a ring until it IS
          the next ground (app/globals.css, `[data-flow-ring]`). Back drains
          the same ring into the button. The canvas draws the three crests
          that trail it. All of it `aria-hidden`, BEHIND the form,
          `pointer-events-none`, and clipped to the stage without
          `overflow: hidden` — so it decorates an arrival, never gates one,
          never covers a question and never traps a scroll. The layers are
          keyed on the run, so a second Next mid-run mounts a fresh move. */}
      {run > 0 ? (
        <div key={run} data-flow-layers="" aria-hidden="true">
          <div data-flow-plate="" />
          <div data-flow-ring="" onAnimationEnd={endRun} />
        </div>
      ) : null}
      <WaterTransition run={run} dir={dir} isReveal={isReveal} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          goForward();
        }}
        onKeyDown={onKeyDown}
        /* `relative z-10` puts the questions ABOVE the water canvas, which is
           `absolute inset-0 z-0`. Without it an absolutely-positioned sibling
           paints over static content whatever the DOM order, and the one thing
           this transition must never do is sit on top of the question. */
        className="relative z-10 mx-auto flex w-full max-w-[1200px] flex-col px-5 md:px-10"
        data-earnings-stage={beat === "cards" ? undefined : ""}
        /* ⛳ THE ONE SCREEN THAT IS NOT FULL HEIGHT. Every question and the
           first two result beats fill the viewport, which is what makes this a
           flow. The CARDS beat holds only its eyebrow and one line, because the
           cards themselves render after this form (outside its 1200px column)
           — and a `100svh` stage above them would put a whole empty viewport
           between the step that says "here are all three" and the three. */
        style={
          beat === "cards"
            ? undefined
            : {
                minHeight: `calc(100svh - ${NAV_HEIGHT_PX}px - var(--kb-inset, 0px))`,
              }
        }
      >
        {/* ── The bar: progress, and the exit ───────────────────────────── */}
        <div className="flex shrink-0 items-center gap-4 border-b border-[var(--loud-hairline)] py-4">
          {/*
            THE COUNT IS IN THE FIELDSET'S ACCESSIBLE NAME, not only in a live
            region. A live region and a focus move race each other, and the
            loser is silence; folding the count into the name the focus move
            already announces gives one announcement and loses nothing. This
            visible rail is therefore decoration.
          */}
          <p
            key={step}
            data-flow-beat=""
            className="nums shrink-0 font-mono text-micro uppercase text-[var(--loud-muted)]"
            aria-hidden="true"
            dir="ltr"
          >
            {String(Math.min(step + 1, totalScreens)).padStart(2, "0")}
            {" / "}
            {String(totalScreens).padStart(2, "0")}
          </p>
          <div className="flex flex-1 gap-1" aria-hidden="true">
            {Array.from({ length: totalScreens }, (_, i) => (
              <div
                key={i}
                /* The fill itself is a `::after` that scales in from the
                   leading edge (app/globals.css), so the rail ADVANCES rather
                   than blinking a colour on. The base stays the hairline
                   colour underneath it, which is what a not-yet-reached
                   segment should look like if the transform never runs. */
                data-flow-rail=""
                data-filled={i <= step ? "true" : "false"}
                className="h-0.5 flex-1"
                style={{ background: "var(--loud-hairline)" }}
              />
            ))}
          </div>
          {/*
            ⬅️ THE "SKIP TO PRICING" EXIT WAS HERE AND IS GONE (2026-09-01).
            Owner: *"this shouldnt exist on the typeform"*. His whole reason for
            asking for a flow was that the questions come BEFORE the cards, and
            a control offering to skip them defeats the feature.

            ⚠️ NOBODY IS TRAPPED. This is a normal-flow section on a scrolling
            page (see "TAKING THE VIEWPORT" in the header) — scrolling, the back
            button, find-in-page and the nav's own #pricing link all still leave
            it, and `onKeyDown` below still exits on Escape for the keyboard.
            What is gone is the ADVERTISED shortcut past the questions, not the
            way out. Escape still exits (`onKeyDown` below), which is a
            keyboard escape hatch and not an advertised shortcut.
          */}
        </div>

        {/* ── The body ──────────────────────────────────────────────────── */}
        <div className="relative flex flex-1 items-center py-8">
          {/*
            STATEMENT MOMENT 2 of 3 — THE GHOST NUMERAL.
            The step count, set as a background ornament rather than only as
            the 4px rail at the top. It is what makes a ten-question form feel
            like a sequence you are moving THROUGH instead of a queue you are
            stuck in, and it costs one element and no motion of its own.

            ⛔ DECORATION, AND NOT THE ONLY CARRIER. `aria-hidden`; the real
            count rides in each fieldset's accessible name (see below) and the
            visible rail is unchanged. Its ink is --loud-text at 0.07, which
            is deliberately far below text contrast — a reader must never
            mistake it for something to read, and nothing is lost if it is
            invisible on a dim screen.

            ⛔ It never renders on the reveal, where the money is.
          */}
          {!isReveal ? (
            <p
              key={step}
              data-flow-beat=""
              aria-hidden="true"
              dir="ltr"
              className="nums pointer-events-none absolute -top-2 end-0 select-none font-[700] leading-[0.72] tracking-[-0.04em] text-[clamp(8rem,24vw,24rem)] text-[color-mix(in_srgb,var(--loud-text)_7%,transparent)]"
            >
              {String(step + 1).padStart(2, "0")}
            </p>
          ) : null}
          {/* ⬅️ ONE COLUMN NOW, ON EVERY SCREEN (2026-09-04). It was 7 of 12
              with the spike graph in the other 5; the owner cut the graphs
              (*"can you get rid of these weird graphs?"*) and a 7-column
              question beside five columns of nothing is the empty-half layout
              he has flagged before. The question takes the width and the ghost
              numeral keeps the right edge occupied. */}
          <div className="relative grid w-full grid-cols-1 items-center gap-10 md:grid-cols-12">
            <div className="md:col-span-12">
              {prefilledNote && !isReveal ? (
                <p className="nums mb-5 font-mono text-micro uppercase text-[var(--loud-muted)]">
                  {prefilledNote}
                </p>
              ) : null}

              {FLOW_SCREENS.map((s, i) => {
                const active = !isReveal && i === step;
                // On its way out for the length of one run: rendered, inert,
                // hidden from the tree, positioned over the incoming screen's
                // slot so it takes no space, and sinking (app/globals.css).
                const isLeaving = run > 0 && leaving === i && i !== step;
                const value = readField(all, s.field);
                const otherOpen = othersOpen[s.id] ?? !s.chips.includes(value);
                const question = t(s.questionKey);
                return (
                  <fieldset
                    key={s.id}
                    ref={(el) => {
                      fieldsetRefs.current[i] = el;
                    }}
                    hidden={!active && !isLeaving}
                    /*
                      ⚠️ `inert` IS LOAD-BEARING. Six fieldsets in one form with
                      none of them inert means a screen reader meets six
                      legends and six radio groups, and the tab order is the
                      intended one six times over. `hidden` covers most of it;
                      `inert` is what makes it true for anything that ignores
                      `display: none`.
                    */
                    inert={!active}
                    tabIndex={-1}
                    /*
                      The GROUP takes focus, not the heading. Focusing the group
                      announces the question and the controls' context in one
                      move and keeps everything in the accessibility tree.
                      ⛔ `aria-hidden` never goes on a focusable element — that
                      is prohibited, and it focuses "nothing" for a screen
                      reader. The count rides in the accessible name instead.
                    */
                    aria-label={t("flow.progress", {
                      n: i + 1,
                      total: FLOW_SCREENS.length,
                      question,
                    })}
                    data-flow-screen={s.id}
                    data-active={active ? "true" : isLeaving ? "leaving" : "false"}
                    /* ⚠️ Only ever on the LEAVING copy, which is inert and can
                       take no focus — never on the active screen (see below). */
                    aria-hidden={isLeaving ? "true" : undefined}
                    className="border-0 p-0"
                  >
                    {/*
                      ⚠️ THE CHAPTER EYEBROW LIVES INSIDE THE LEGEND. A
                      `<legend>` is laid out in the fieldset's own top slot
                      whatever the DOM order is, so an eyebrow written as a
                      SIBLING before it still paints underneath the question —
                      which is what shipped in the first screenshot pass. One
                      element, correct order, and the owner's third question
                      still survives on screen as the chapter it became.
                    */}
                    {/*
                      ═══ THE TYPE CONTRAST ═════════════════════════════════
                      Crashed-tight display against a stretched-loose eyebrow.
                      That contrast IS the rhythm of this screen, and it is
                      what the flat `text-3xl / md:text-5xl` pair it replaces
                      did not have.

                      ⚠️ `clamp`, NOT a breakpoint jump, and the floor is
                      chosen for the small end: 2.25rem (36px) keeps the
                      longest question ("How many videos do you make in a
                      day?") on three lines with no horizontal scroll at 375px.
                      ⛔ Do not raise the floor without re-checking 375px —
                      display type that overflows is not bold, it is broken.

                      `leading-[0.95]` and `-0.02em` are the tight half;
                      `tracking-[0.18em]` on the eyebrow is the loose half.
                    */}
                    {/*
                      ⚠️ THE SCALE MOVED UP (2026-09-03, /overdrive): floor
                      2.25rem → 2.75rem (44px at 375px) and ceiling 3.75rem →
                      5.5rem (88px at 1440px).

                      ⛔ AND IT STOPS THERE, DELIBERATELY. The /overdrive
                      recipe's `clamp(3rem, 12vw, 14rem)` is 173px at 1440 and
                      it is right for the reveal's HERO — which is six
                      characters of money and is set at exactly that below.
                      It is wrong here for a measurable reason, not a timid
                      one: a question is a SENTENCE. "How many videos do you
                      want warmed up and posted for you every month?" at 173px
                      is five lines of 147px leading, i.e. ~735px of type, and
                      the stage is `100svh - 56px` with a progress bar and a
                      sticky Back/Next bar inside it. It would push Continue
                      off-screen, which is the exact regression 094cd6cb1
                      fixed and which the owner already hit once on this flow.
                      Display scale that the reader has to scroll to finish is
                      not bolder, it is broken.

                      WEIGHT STAYS 700. tailwind.config.ts clamps every weight
                      utility at 590 and permits 700 only at display sizes.
                      900 would be the first thing in the product past a
                      documented cap.
                    */}
                    <legend className="font-bold leading-[0.9] tracking-[-0.02em] text-[clamp(2.75rem,6.5vw,5.5rem)] text-[var(--loud-text)] [text-wrap:balance]">
                      {s.inTimeChapter || s.inPlanChapter ? (
                        <span className="mb-4 block font-mono text-micro font-semibold uppercase leading-normal tracking-[0.18em] text-[var(--loud-muted)]">
                          {t(
                            s.inTimeChapter
                              ? "flow.question.time"
                              : "flow.question.plan",
                          )}
                        </span>
                      ) : null}
                      {question}
                    </legend>
                    <p className="mt-3 max-w-[46ch] text-body text-[var(--loud-muted)]">
                      {t(s.hintKey)}
                    </p>

                    {/*
                      NATIVE RADIOS, styled as chips. Not `role="radio"` on
                      buttons: native gets roving focus, arrow-key selection,
                      grouping, form semantics and forced-colors support for
                      free, and a hand-rolled version gets the keyboard
                      contract wrong anyway (in a real radio group the arrows
                      move focus AND select; they do not merely move).

                      A click or tap on a chip writes the answer and goes
                      forward. Arrow keys still only select — they fire
                      `onChange` without `onClick` — so a screen-reader or
                      keyboard user can change their mind without skipping.
                    */}
                    {s.control === "slider" ? (
                      /*
                        A RANGE PLUS A TYPED NUMBER, mirroring app/credits.
                        The track is capped at `NEED_SLIDER_MAX` so it can be
                        aimed; the text field is how the full `NEED_LIMITS`
                        range stays reachable. `step=1` for the same reason
                        /credits gives: a coarser step puts the page's own
                        default off the grid.

                        ⚠️ `type="text" inputMode="numeric"`, never
                        `type="number"` — same reasons as the "other" field
                        below, and a guard test asserts the absence.
                        ⚠️ `accent-color` is the native way to paint a range
                        in the one accent this plate has. No custom thumb, so
                        forced-colors and every platform's own focus ring keep
                        working.
                      */
                      <div className="mt-8 max-w-[26rem]">
                        <div className="flex items-end justify-between gap-4">
                          <output
                            aria-hidden="true"
                            dir="ltr"
                            className="nums font-[700] leading-[0.85] tracking-[-0.02em] text-[clamp(2.5rem,7vw,4rem)] text-[var(--loud-text)]"
                          >
                            {value}
                          </output>
                          <input
                            id={`${uid}-${s.id}-exact`}
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t("flow.field.exact")}
                            value={otherText[s.id] ?? String(value)}
                            onChange={(e) => {
                              const text = e.target.value;
                              setOtherText((o) => ({ ...o, [s.id]: text }));
                              const parsed = Number.parseInt(
                                text.replace(/[^\d]/g, ""),
                                10,
                              );
                              if (Number.isFinite(parsed)) {
                                setAll((a) =>
                                  writeField(
                                    a,
                                    s.field,
                                    Math.min(s.max, Math.max(s.min, parsed)),
                                  ),
                                );
                              }
                            }}
                            onBlur={() =>
                              setOtherText((o) => ({
                                ...o,
                                [s.id]: String(readField(all, s.field)),
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key !== "Enter") return;
                              e.preventDefault();
                              e.stopPropagation();
                              const committed = readField(all, s.field);
                              const nextAll = writeField(all, s.field, committed);
                              setOtherText((o) => ({
                                ...o,
                                [s.id]: String(committed),
                              }));
                              advance(nextAll);
                            }}
                            className="nums w-24 border border-[var(--loud-hairline)] bg-transparent px-3 py-2.5 text-end text-[16px] text-[var(--loud-text)] outline-none transition-colors duration-state ease-state focus:border-[var(--loud-link)]"
                            dir="ltr"
                          />
                        </div>
                        <input
                          type="range"
                          min={s.min}
                          max={s.sliderMax ?? s.max}
                          step={1}
                          value={Math.min(value, s.sliderMax ?? s.max)}
                          aria-label={question}
                          onChange={(e) => {
                            const next = Number(e.target.value);
                            setOtherText((o) => ({ ...o, [s.id]: String(next) }));
                            setAll((a) => writeField(a, s.field, next));
                          }}
                          className="mt-5 h-11 w-full cursor-pointer bg-transparent accent-[var(--loud-link)]"
                        />
                        <p className="nums mt-1 font-mono text-micro uppercase tracking-[0.18em] text-[var(--loud-muted)]">
                          {s.suffixKey ? t(s.suffixKey) : null}
                        </p>
                      </div>
                    ) : (
                    <div className="mt-8 grid max-w-[26rem] grid-cols-2 gap-2.5 sm:flex sm:flex-wrap">
                      {s.chips.map((chip) => {
                        const on = !otherOpen && value === chip;
                        return (
                          <label
                            key={chip}
                            className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF}`}
                          >
                            <input
                              type="radio"
                              name={`${uid}-${s.id}`}
                              className="sr-only"
                              checked={on}
                              onChange={() => {
                                // Arrow keys select. They must not skip the
                                // screen — only a click/tap is "I picked this".
                                setOthersOpen((o) => ({ ...o, [s.id]: false }));
                                setAll((a) => writeField(a, s.field, chip));
                              }}
                              onClick={() => {
                                const nextAll = writeField(all, s.field, chip);
                                setOthersOpen((o) => ({ ...o, [s.id]: false }));
                                setAll(nextAll);
                                advance(nextAll);
                              }}
                            />
                            {/* `inline-block`: the pop in app/globals.css is a
                                `transform`, which does nothing on an inline
                                box. */}
                            <span className="nums inline-block" dir="ltr">
                              {s.prefix ?? ""}
                              {chip}
                              {s.suffixKey ? ` ${t(s.suffixKey)}` : ""}
                            </span>
                          </label>
                        );
                      })}
                      <label
                        className={`${CHIP} ${otherOpen ? CHIP_ON : CHIP_OFF}`}
                      >
                        <input
                          type="radio"
                          name={`${uid}-${s.id}`}
                          className="sr-only"
                          checked={otherOpen}
                          onChange={() => {
                            setOthersOpen((o) => ({ ...o, [s.id]: true }));
                            setOtherText((o) => ({
                              ...o,
                              [s.id]: String(value),
                            }));
                          }}
                        />
                        {t("flow.other")}
                      </label>
                    </div>
                    )}

                    {otherOpen && s.control === "chips" ? (
                      <div className="mt-5 flex max-w-[16rem] items-center gap-2">
                        <label
                          htmlFor={`${uid}-${s.id}-other`}
                          className="text-control text-[var(--loud-muted)]"
                        >
                          {/* i18n-exempt: a bare `$` is the same glyph in every
                              language this page ships, and the field it marks
                              holds the visitor's OWN number. */}
                          {s.prefix ?? t(s.otherLabelKey ?? "flow.otherLabel")}
                        </label>
                        {/*
                          ⚠️ `type="text" inputMode="numeric"`, NOT
                          `type="number"`. `pattern` is IGNORED on
                          `type="number"`; the spinner arrows are a 12px tap
                          target; and `type="number"` reports an empty string
                          for invalid input, so one stray keystroke blanks the
                          field and silently clamps to `min`.
                          ⚠️ 16px on small viewports: below that, iOS Safari
                          ZOOMS the page on focus, which pushes
                          `scrollingElement.scrollWidth` past 390 and fails this
                          section's own done-check on a real iPhone while
                          passing in Playwright. The system body is 14px, so
                          this is a deliberate exception.
                        */}
                        <input
                          id={`${uid}-${s.id}-other`}
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          value={otherText[s.id] ?? String(value)}
                          onChange={(e) => {
                            const text = e.target.value;
                            setOtherText((o) => ({ ...o, [s.id]: text }));
                            const parsed = Number.parseInt(
                              text.replace(/[^\d]/g, ""),
                              10,
                            );
                            if (Number.isFinite(parsed)) {
                              setAll((a) => writeField(a, s.field, parsed));
                            }
                          }}
                          onBlur={() => {
                            // Echo the CLAMPED value, so the visitor sees what
                            // was actually used. A pasted `1e9` cannot produce
                            // a headline.
                            const clamped = readField(
                              { ...all, earnings: computeEarningsFlow(answers).input },
                              s.field,
                            );
                            setAll((a) => writeField(a, s.field, clamped));
                            setOtherText((o) => ({
                              ...o,
                              [s.id]: String(clamped),
                            }));
                          }}
                          onKeyDown={(e) => {
                            // Enter COMMITS the typed number and goes forward.
                            if (e.key !== "Enter") return;
                            e.preventDefault();
                            e.stopPropagation();
                            const raw = otherText[s.id] ?? String(value);
                            const parsed = Number.parseInt(
                              raw.replace(/[^\d]/g, ""),
                              10,
                            );
                            const committed = Number.isFinite(parsed)
                              ? Math.min(s.max, Math.max(s.min, parsed))
                              : readField(all, s.field);
                            const nextAll = writeField(all, s.field, committed);
                            setAll(nextAll);
                            setOtherText((o) => ({
                              ...o,
                              [s.id]: String(committed),
                            }));
                            advance(nextAll);
                          }}
                          className="nums w-full border border-[var(--loud-hairline)] bg-transparent px-3 py-2.5 text-[16px] text-[var(--loud-text)] outline-none transition-colors duration-state ease-state focus:border-[var(--loud-link)]"
                          dir="ltr"
                        />
                        {s.suffixKey ? (
                          <span className="shrink-0 text-body-sm text-[var(--loud-muted)]">
                            {t(s.suffixKey)}
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {s.id === "volume" ? (
                      <p className="nums mt-4 text-body-sm text-[var(--loud-muted)]">
                        {t("flow.field.videosPerDay.suffix", {
                          count: result.videosPerMonth,
                        })}
                      </p>
                    ) : null}
                  </fieldset>
                );
              })}

              {isReveal && beat ? (
                <ResultChapter
                  t={t}
                  beat={beat}
                  answers={answers}
                  needs={all.needs}
                  result={result}
                  revealRef={revealRef}
                />
              ) : null}
            </div>

            {/* ⬅️ THE PER-QUESTION GRAPHIC IS GONE (2026-09-04). Owner: *"For
                this typeform can you get rid of these weird graphs?"* It was a
                spike trace per screen (`ScreenGraphic`), deleted with the three
                ambience directions in the same pass. Nothing replaced it in
                this slot on purpose: the transition IS the graphic now, and it
                plays on the whole stage rather than in a column. */}
          </div>
        </div>

        {/* ── Back / Next. STICKY, not fixed: fixed elements and the iOS
            keyboard are a known fight. ─────────────────────────────────── */}
        <div
          /* ⛔ READ BY CSS SO THE BAR CROSSFADES WITH THE PLATE. It is painted
             from `--loud`, the same token `[data-flow-ground="N"]` re-declares
             on the section — but a custom property is not interpolated, so
             without its own `transition` the bar SNAPPED to the destination
             colour in one frame while the section behind it took the full
             crossfade. Measured on /pricing/decide before the fix: at t=53ms
             the bar was already rgb(2, 9, 58) and the section was still
             rgb(0, 47, 167), and it stayed a hard-edged unwashed band across
             the bottom of the stage for ~700ms of every Next. The rule lives
             beside the ground's in app/globals.css and derives from the same
             `--duration-state`, so the two can never drift apart. */
          data-flow-bar=""
          ref={barRef}
          /* ⚠️ NO `bg-` CLASS: the bar's fill is painted by app/globals.css
             from the SAME ring as the plate (`[data-flow-bar]::before` is the
             old plate, `::after` is the ring, clipped to the ring's own
             circle), so the bar can never show the next colour a frame before
             the plate under it does — the seam a plain `bg-[var(--loud)]`
             produced, measured at t=53ms on /pricing/decide. */
          className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--loud-hairline)] py-4"
          /* F1: at 375 the Back/Next row sat flush on the bottom edge. 1rem
             was not enough clearance for a touch target on a phone, and on a
             device WITH a home indicator `env()` wins anyway — so the floor
             goes to 1.5rem and the safe-area inset still overrides it wherever
             it is larger. */
          style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
        >
          {/* ⚠️ `type="button"`. A bare <button> in a <form> defaults to
              `type="submit"`, so Enter on BACK would advance the flow. */}
          <button
            key={step}
            ref={backRef}
            data-flow-beat=""
            type="button"
            onClick={() => goTo(Math.max(0, step - 1))}
            disabled={step === 0}
            className={GHOST_BUTTON}
          >
            <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("flow.back")}
          </button>

          {isReveal ? (
            /* ⬅️ THE ANCHOR THAT STOOD HERE IS GONE (2026-09-04). It read "See
               what each plan gets you" and scrolled to cards that were already
               below it — owner: *"Why is there a button to go to the prices of
               the plans when, legit, the pricing cards are right under the
               thing?"* What stands in its place is not a link at all: it is
               this chapter's own Next, and on the last beat there is none,
               because the cards ARE the last beat. */
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={startOver} className={GHOST_BUTTON}>
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t("flow.startOver")}
              </button>
              {step < lastStep || onExit ? (
                <button
                  ref={nextRef}
                  /* ⚠️ `type="button"`, not submit: the chapter carries a
                     control of its own (the interval toggle) and Enter on it
                     must not be a submission that walks the visitor forward. */
                  type="button"
                  className={PRIMARY_BUTTON}
                  onClick={goForward}
                >
                  {beat === "jump"
                    ? t("flow.result.next.plan")
                    : t("flow.result.next.cards")}
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                </button>
              ) : null}
            </div>
          ) : (
            <button
              ref={nextRef}
              type="submit"
              className={PRIMARY_BUTTON}
              onClick={(e) => {
                e.preventDefault();
                advance();
              }}
            >
              {step === REVEAL_STEP - 1 ? t("flow.seeResult") : t("flow.next")}
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
      {/* ═══ THE PLANS, LAST — AND OUTSIDE THE FORM'S 1200px COLUMN ═════════
          Owner, 2026-09-04: *"For these pricing cards make them simpler and
          wider as well"* and, of the breakdown above, *"Put this information
          above the pricing cards."* The cards used to render INSIDE the
          reveal (2026-09-03: one section, results and cards), which put them
          inside this form's 1200px column: 314px a card at 1440, every list
          wrapping. They still live in this one section and still only
          appear on the reveal — the gate is the landing's `flowAnswers` and
          is unchanged — but they render after the form's bar, so the
          landing can put them on the page's own column (.landing-container,
          1240 + gutters) and they come last of all, after "Start over".
          `/pricing/decide` passes nothing and this renders nothing. */}
      {beat === "cards" ? plans ?? null : null}
    </section>
  );

}

/**
 * ═══ THE RESULT CHAPTER — THREE BEATS, ONE MOTIVE ═════════════════════════
 *
 * Owner, 2026-09-04, in order:
 *   1. *"The goal of the typeform is to make the creator realize how many more
 *      videos they could be pumping out if they just optimize the workflow
 *      with Ripple."*
 *   2. *"Readjust the results at the end of the form based on that motive."*
 *   3. On the reveal's top-right button: *"Why is there a button to go to the
 *      prices of the plans when, legit, the pricing cards are right under the
 *      thing? Either make it a separate page or a separate step after the
 *      conclusion where the pricing cards reveal themselves, or just remove
 *      these buttons or replace them somewhere else"*.
 *
 * So the result is no longer ONE long screen ending in a shortcut to cards
 * that were already below it. It is three beats, walked with the same water
 * move as every question:
 *
 *   JUMP   the realisation, and nothing else. The biggest thing on the screen
 *          is how many more VIDEOS, in their own numbers; the money follows it
 *          rather than leading it. Three rows say where the extra videos come
 *          from, each with a figure out of their own answers.
 *   PLAN   the one plan that covers that, its price, one sentence of why, and
 *          then the two things a first-timer cannot be expected to know:
 *          what a boosted deal IS and what credits pay for. Owner on the line
 *          this replaces: *"This doesn't make sense and doesn't mean anything
 *          to a UGC creator. You have to explain stuff like boosted campaigns:
 *          what they mean, how many credits it costs per video, how many
 *          videos they could get out with the amount of credits, etc."*
 *   CARDS  all three plans. The step the owner asked for, which is what makes
 *          the deleted button unnecessary rather than merely absent.
 *
 * ⚠️ WHAT MOVED, SO NOTHING IS ASSUMED LOST:
 *   · The with-Ripple money hero and its before-figure are still on the JUMP
 *     beat and still say `flow.reveal.eyebrow` ("What you earn today, before
 *     Ripple") — they are simply no longer the largest thing, because the
 *     owner has now said what the largest thing is for.
 *   · "What each plan saves you" (owner, 2026-09-01: *"list pro and max"* +
 *     *"savings"*) moved to the PLAN beat, beside the price it justifies.
 *   · The four `AUTOMATED_CAPABILITIES` chips and the two stat tiles are GONE
 *     as elements and PRESENT as facts: the three "where the extra videos come
 *     from" rows are the same three automated legs, said as sentences with the
 *     same minutes, and "more videos you could make" is now the headline.
 *
 * ⛔ NO GRAPHS. Unchanged ruling (2026-09-04: *"can you get rid of these weird
 * graphs?"*).
 */
/**
 * Each beat's landmark name, and the reason it is a MAP rather than a ternary
 * inside the `aria-label`: `__tests__/design/editor-surface-is-translated.test.ts`
 * reads every string literal inside a copy-bearing JSX attribute, and a
 * `beat === "jump" ? … : …` puts four of them there. A typed lookup keeps the
 * keys checked against the catalogue and out of the attribute.
 *
 * ⚠️ TWO OF THE THREE ARE REUSED, NOT NEW. Beat one is announced with the same
 * words the reveal always used, and beat three with the label the cards already
 * wore on the landing page. A second spelling of either is how one section
 * starts calling the same thing two names.
 */
const BEAT_LABEL: Record<ResultBeat, MessageKey<"landing">> = {
  jump: "flow.progressResult",
  plan: "flow.result.plan",
  cards: "pricing.costEyebrow",
};

function ResultChapter({
  t,
  beat,
  answers,
  needs,
  result,
  revealRef,
}: {
  t: Translator<"landing">;
  beat: ResultBeat;
  answers: EarningsFlowInput;
  needs: PlanNeeds;
  result: ReturnType<typeof computeEarningsFlow>;
  revealRef: React.RefObject<HTMLDivElement | null>;
}) {
  /**
   * ONE recommendation for the whole chapter. Both the JUMP beat (which names
   * the plan whose credits it quotes) and the PLAN beat read it, and computing
   * it twice is how two beats start naming different tiers.
   */
  /**
   * ⚠️ THE EARNINGS ANSWERS ARE PASSED IN, and that is what makes the pick a
   * calculation. `recommendPlan` sizes `postsFit` against the day each tier's
   * automation actually gets them to (`computePlanVideoDay`), so when Pro's
   * own automation would put them past 60 posts a day the pick is MAX. Without
   * the second argument it would fall back to the stated day — see the note
   * above `RECOMMENDABLE_TIERS` in ./flow/recommend.
   */
  const rec = useMemo(() => recommendPlan(needs, answers), [needs, answers]);
  return (
    <div
      ref={revealRef}
      tabIndex={-1}
      aria-label={t(BEAT_LABEL[beat])}
      /* ⚠️ STILL `data-flow-screen="reveal"`. app/globals.css keys the
         reveal's zero entrance shift on that value ("a figure must never be
         mid-move while somebody reads it"), and all three beats are figures.
         `data-flow-result` is the beat's own identity, for tests and nothing
         else. */
      data-flow-screen="reveal"
      data-flow-result={beat}
      data-active="true"
      className="outline-none"
    >
      {beat === "jump" ? (
        <JumpBeat t={t} answers={answers} rec={rec} result={result} />
      ) : null}
      {beat === "plan" ? (
        <PlanBeat t={t} answers={answers} rec={rec} />
      ) : null}
      {beat === "cards" ? <CardsBeat t={t} rec={rec} /> : null}
    </div>
  );
}

/**
 * BEAT ONE — THE REALISATION.
 *
 * Owner, 2026-09-04: *"The goal of the typeform is to make the creator realize
 * how many more videos they could be pumping out if they just optimize the
 * workflow with Ripple."* So this beat is one figure and two pictures, in that
 * order, and the money comes last.
 *
 * ⛳ THE HERO IS A CALCULATION, NOT A BAND, AND NOT A DEFAULT (2026-09-04).
 * It read "With Ripple you could make 10 to 20", which was the stated day
 * times a `GROWTH_FLOOR` of 2 and a `GROWTH_CEILING` of 4. Owner, reading it:
 * *"is the 10-20 number the calculation or is the amount you set as default?
 * You shouldnt use default numbers, use calculations from the quesitons"*, and
 * then: *"for the typeform are you calculating how many more posts they could
 * make with pro and max by using their recording time, and then subtracting
 * their editing time, warmup time, inspo time since ripple covers it?"*
 *
 * That is now exactly what happens. `computePlanVideoDay` keeps the time
 * budget the visitor stated — their videos a day times their own four legs —
 * and re-prices one video with the legs the plan automates removed, then caps
 * the answer at what the plan may publish. One number, out of their answers.
 *
 * ⛔ NEVER LITE. The plan named here is `rec.recommended`, and
 * `RECOMMENDABLE_TIERS` excludes Lite (commit bfdb3bebb).
 */
function JumpBeat({
  t,
  answers,
  rec,
  result,
}: {
  t: Translator<"landing">;
  answers: EarningsFlowInput;
  rec: Recommendation;
  result: ReturnType<typeof computeEarningsFlow>;
}) {
  const plan = TIER_NAME[rec.recommended];
  /**
   * ⚠️ THE EDITING BUDGET IS PASSED, AND IT IS WHAT SEPARATES PRO FROM MAX.
   * `planEditingBudget` (./flow/recommend) prices the visitor's own boosted
   * ask against the tier's allotment and says how many videos a month its
   * leftover credits can edit. Without it every credit-metered tier would
   * claim the whole edit leg for free, which is the build the owner rejected:
   * *"I swear pro and max are different"*.
   */
  const day = computePlanVideoDay(
    answers,
    rec.recommended,
    planEditingBudget(rec.needs, rec.recommended),
  );
  const impossibleDay = exceedsPhysicalDay(answers);
  const dealCapacity =
    rec.needs.deals > 0 &&
    (rec.recommended === "pro" || rec.recommended === "max")
      ? computeDealCapacityProjection(answers, rec.recommended, rec.needs.deals)
      : null;
  /**
   * Today first, then every sold tier — Lite included, because a comparison
   * that hides the tier the reader can also buy is an argument, not a figure.
   * ⛔ Lite is still never the RECOMMENDED one; it is simply drawn.
   */
  const columns: DayColumn[] = [
    {
      key: "today",
      label: t("flow.jump.rowToday"),
      videos: result.input.videosPerDay,
    },
    ...SOLD_TIERS.map((tier) => {
      const d = computePlanVideoDay(answers, tier, planEditingBudget(rec.needs, tier));
      const videos = dealScaledVideosPerDay(
        answers.videosPerDay,
        rec.needs.deals,
        tier,
      );
      return {
        key: tier,
        label: TIER_NAME[tier],
        videos,
        exact: videos,
        cap: d.postsPerDay,
        capped: videos >= d.postsPerDay,
        recommended: tier === rec.recommended,
      };
    }),
  ];
  const legs = VIDEO_LEGS.map((leg) => ({
    leg,
    minutes: result.input.minutesPerLeg[leg],
  }));
  /**
   * ⛳ THE DEALS STORY (owner, 2026-09-04: *"whats this info used for ... do
   * you meanion how many more ugc deals a person can onboard"*). Same four
   * columns as the videos graphic, so the two read as one pair; every figure
   * is `recommendPlan`'s, which capped each tier at its own campaign limit.
   */
  const dealColumns: DealColumn[] = [
    {
      key: "today",
      label: t("flow.jump.rowToday"),
      deals: rec.needs.deals,
    },
    ...SOLD_TIERS.map((tier) => ({
      key: tier,
      label: TIER_NAME[tier],
      deals: rec.dealsPossible[tier],
      recommended: tier === rec.recommended,
    })),
  ];
  /** More deals of THEIR size the picked plan carries than they run today. */
  const moreDeals = Math.max(
    0,
    rec.dealsPossible[rec.recommended] - rec.needs.deals,
  );

  return (
    <>
      {/* ⛳ THE CHAPTER MARK. It printed `flow.progressResult` ("Your result"),
          the same words the progress rail uses, which named the SCREEN rather
          than the beat. Owner, 2026-09-04: *"for the typeform it should tell a
          story about the creator's workflow and the potential"* — a story's
          chapters say where you are, and this one is where they are today and
          where Ripple takes them. ⚠️ `flow.progressResult` is unchanged and
          still this beat's landmark name; only what is printed moved. */}
      <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]">
        {t("flow.result.jump")}
      </p>

      {/* ⛳ THE JUMP FROM, AND IT IS MONEY NOW (2026-09-05).
          Owner, on a hero that read "You make 5 videos a day today. / With Max
          you could make 9 a day.": *"this should be talking about money not
          videos"*. A UGC creator does not buy a video count, they buy what the
          count PAYS — so the small figure is the month they already earn and
          the display figure below it is the month this plan gets them to.
          ⛔ NEITHER NUMBER IS NEW OR RE-DERIVED. `monthlyBasePay` and
          `PlanVideoDay.monthlyEarningsOnPlan` are the SAME two figures the
          deleted "What that pays" section printed; they moved up, and its two
          labels came with them rather than being retyped. */}
      <p className="mt-6 text-body-sm text-[var(--loud-muted)]">
        {t("flow.reveal.eyebrow")}
      </p>
      <p className="nums mt-1 text-body-lg text-[var(--loud-text)]" dir="ltr">
        {/* ⚠️ `data-reveal-hero` STAYS ON THE COUNTED FIGURE. It is the one
            number that animates, and the reduced-motion test reads it by that
            name; moving it to the display figure below would silently retarget
            that assertion at an element that never counts. */}
        <span data-reveal-hero="">
          <CountUp value={result.monthlyBasePay} />
        </span>
      </p>

      {/*
        THE HERO. The one display role on this screen — 48px at 375, 176px at
        1440. WEIGHT STAYS 700: tailwind.config.ts clamps weight utilities at
        590 and permits 700 only at display sizes.
        `[text-wrap:balance]` and a `max-w` keep it to two lines at 390.

        ⚠️ THE LABEL IS ABOVE THE FIGURE AND IT IS NOT OPTIONAL. The number is
        PRO's or MAX's, not every visitor's, and an unqualified money figure
        beside a before-figure promises everybody a number only one tier
        delivers — the exact reason `flow.reveal.withEyebrow` carries `{plan}`.

        ⚠️ `filmMissing` IS A REAL BRANCH, NOT A GUARD CLAUSE. Filming is the
        divisor, and a hand-edited `film: 0` makes the day infinite. The
        question requires a minute; if an answer still arrives at zero the beat
        asks them to check it rather than printing a $0 it cannot stand behind.
      */}
      <p className="mt-6 text-body-sm text-[var(--loud-muted)]">
        {t("flow.reveal.withEyebrow", { plan })}
      </p>
      <p
        data-flow-jump=""
        /* ⚠️ `pt-[0.18em]` IS NOT SPACING, IT IS THE OVERFLOW OF `leading-
           [0.85]`, AND IT MUST STAY EM-RELATIVE. A line-height under 1 makes
           the content box SHORTER than the font's own line box, so the glyphs
           spill out of it — measured at 1440, where the display face's
           ascenders struck straight through the label above and the "$" of
           $6,750 sat on top of the word "make". A fixed px margin cannot fix
           it: the spill is (naturalLineBox − 0.85) / 2 ≈ 0.18em, so it is 32px
           at the 11rem end of the clamp and 7px at the 3rem end. This cancels
           it at every width, and it is padding rather than margin so the two
           figures keep the rhythm the labels set. */
        className="nums mt-2 max-w-[16ch] pt-[0.18em] font-display font-[700] leading-[0.85] tracking-[-0.03em] text-[clamp(3rem,10vw,11rem)] text-[var(--loud-text)] [text-wrap:balance]"
        dir="ltr"
      >
        {day.filmMissing
          ? t("flow.jump.checkMinutes")
          : formatMoney(
              dealScaledMonthlyIncome(
                answers.basePayPerVideo,
                answers.videosPerDay,
                rec.needs.deals,
                rec.recommended,
              ),
            )}
      </p>
      {day.cappedByPlan ? (
        <p className="nums mt-4 max-w-[46ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.jump.cap", { plan, cap: day.postsPerDay })}
        </p>
      ) : null}
      {dealCapacity &&
      !dealCapacity.capacityLimitedByInput &&
      dealCapacity.capacityScenario.totalMonthlyEarnings >
        dealCapacity.sameVolume.totalMonthlyEarnings ? (
        <p className="nums mt-4 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.capacity.scenario", { same: formatMoney(dealCapacity.sameVolume.totalMonthlyEarnings), deals: dealCapacity.scenarioDeals, videos: dealCapacity.scenarioVideosPerDay.toLocaleString("en-US", { maximumFractionDigits: 1 }), scenario: formatMoney(dealCapacity.capacityScenario.totalMonthlyEarnings), limit: t(rec.recommended === "pro" ? "flow.capacity.proLimit" : "flow.capacity.maxLimit") })}
        </p>
      ) : null}

      {/* ═══ GRAPHIC (a) — WHERE A VIDEO'S TIME GOES ════════════════════════
          This is what replaced the three "where the extra videos come from"
          sentences. Owner: *"all this is too wordy it needs to be expressed
          with graphics and ui better"*. The bar carries the same minutes the
          sentences did and says the shrink in one look. */}
      <div className="mt-10 border-t border-[var(--loud-hairline)] pt-6">
        <GraphicHeading>{t("flow.jump.timeHeading")}</GraphicHeading>
        <TimeSplit
          t={t}
          legs={legs}
          coverage={day.coverage}
          planName={plan}
          todayMinutes={day.minutesPerVideoToday}
          planMinutes={day.minutesPerVideoOnPlan}
          /* ⛳ ITEM 5. The segment was already split honestly; what it could
             not say was WHAT the split was of. ⛔ Absent when they asked for
             no editing: "0 of 0 edited for you" is arithmetic, not a fact. */
          /* ⛳ AND THE DENOMINATOR THAT LABEL COUNTS AGAINST (2026-09-05).
             The bar marks where the ask ends, so the hollow half reads as
             covered-of-requested rather than as a share of the whole leg. */
          editRequestedShare={day.editedShare}
          /* ⛳ AND THE BOUNDARY'S OWN NAME (2026-09-05). The dashed rule landed
             last round with nothing on the picture saying what it marked.
             ⛳ AND IT IS DRAWN AT ZERO TOO NOW (2026-09-06). It used to be
             withheld on a month that asked for no editing — which is the
             month the owner was looking at when he asked *"for the editing
             block on that section why isnt it checked off, all the eidting is
             done for you with your videos on max and pro"*. With no tick, no
             dashed rule and no mark, the edit leg drew exactly like the FILM
             leg, the one Ripple never takes, and the only thing separating the
             two facts was a sentence under the legend. "0 asked" on the leg's
             own start is the ask boundary at its true position, so the leg
             says which of the two it is. ⛔ Still absent on a tier that cannot
             edit at all: LITE has no ask to mark. */
          askedLabel={
            PLAN_AUTOMATED_LEGS[rec.recommended].includes("edit")
              ? t("flow.jump.asked", { count: day.editsRequestedPerMonth })
              : null
          }
          editedLabel={
            day.editsRequestedPerMonth > 0
              ? t("flow.jump.editedOf", {
                  covered: day.editedPerMonth,
                  requested: day.editsRequestedPerMonth,
                })
              : /* ⛳ AND THE OTHER HALF OF ITEM 5. A visitor who asked for no
                   editing sees the edit leg fully inked and no tick, which is
                   TRUE — Ripple is editing nothing for them — and reads as a
                   refusal on a tier that plainly does edit. That is the
                   owner's question in his own words, so the bar answers it
                   where he asked it rather than one beat later.
                   ⛔ Only on a tier that really can: Lite cannot, and the line
                   would be an advert for a plan we did not pick. */
                PLAN_AUTOMATED_LEGS[rec.recommended].includes("edit")
                ? t("flow.jump.editedNone", { plan })
                : null
          }
        />
      </div>

      {/* ═══ GRAPHIC (b) — VIDEOS A DAY ═════════════════════════════════════
          Today against all three plans on one axis, so the recommendation is
          a LENGTH before it is a word. This is also what replaced the "what
          each plan saves you" boxes on the plan beat. */}
      <div className="mt-10 border-t border-[var(--loud-hairline)] pt-6">
        <GraphicHeading>{t("flow.jump.videosHeading")}</GraphicHeading>
        <VideosADay t={t} columns={columns} />
        <p className="nums mt-5 text-body text-[var(--loud-text)]">
          {t("flow.jump.hoursBack", {
            hours: formatHours(day.hoursSavedPerMonth),
          })}
        </p>
        {/* ⚠️ THE IMPOSSIBLE DAY. `INPUT_LIMITS` legally permits 50 videos a
            day at 45 minutes each, a 37.5-HOUR day. The owner ruled the cap is
            POSTING and not an 8-hour day, so the arithmetic stands and every
            figure is still shown; what must not happen is the page asserting
            that day as a fact about them. */}
        {impossibleDay ? (
          <p className="nums mt-2 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
            {t("flow.reveal.impossibleDay")}
          </p>
        ) : null}
      </div>

      {/* ═══ GRAPHIC (c) — UGC DEALS YOU COULD RUN ═════════════════════════
          Owner, 2026-09-04, on the deals question: *"whats this info used for,
          the monthly amount of vids is divided across these deals, do you
          meanion how many more ugc deals a person can onboard ... Say a ugc
          deal makes them post 3 vids a day, thats the basline you should do
          calculations from"*. The baseline is THEIR rate, not three: their
          videos a day divided by their own deal count.

          ⛔ AND WITHOUT A DEAL COUNT THERE IS NO STORY, ONLY A DIVISION BY
          ZERO. A visitor who told us none gets one line asking for the answer,
          never four columns of zeroes drawn as if they were a result. */}
      <div className="mt-10 border-t border-[var(--loud-hairline)] pt-6">
        <GraphicHeading>{t("flow.jump.dealsHeading")}</GraphicHeading>
        {rec.needs.deals > 0 && rec.perDealRate > 0 ? (
          <>
            <DealsPossible
              t={t}
              columns={dealColumns}
              today={rec.needs.deals}
            />
            <p className="nums mt-5 text-body text-[var(--loud-text)]">
              {moreDeals > 0
                ? t("flow.jump.dealsMore", { count: moreDeals, plan })
                : t("flow.jump.dealsSame", { plan })}
            </p>
          </>
        ) : (
          <p className="mt-3 max-w-[52ch] text-body text-[var(--loud-text)]">
            {t("flow.jump.dealsNone")}
          </p>
        )}
      </div>

      {/* ⬅️ THE "WHAT THAT PAYS" SECTION STOOD HERE AND IS DELETED (2026-09-05).
          Owner: *"also remove this section beucase it'll be stated up top how
          much potential money you could make with ripple"*.

          It was `MoneyPair` under `flow.jump.moneyHeading` — the same two
          figures, with the same two labels, that are now the HERO at the top
          of this beat. Once the hero stopped selling a video count (*"this
          should be talking about money not videos"*) this became the second,
          smaller printing of one number on one screen, which is exactly the
          reiteration the whole chapter keeps being rebuilt to remove.

          ⛔ THE ORDER MATTERS IF THIS IS EVER REVISITED: the hero must carry
          the money BEFORE this goes, or the beat loses the figure entirely.
          The count-up moved with it and is on the before-figure, as it was. */}
    </>
  );
}

/**
 * BEAT TWO — THE PLAN, EXPLAINED THE WAY YOU WOULD EXPLAIN IT TO A FRIEND.
 *
 * Owner, 2026-09-04, on the sentence that used to close this block ("Boosted
 * deals are worked out from the share of your videos you want boosted, and
 * each boosted post is priced across 3 platforms"): *"This doesn't make sense
 * and doesn't mean anything to a UGC creator. You have to explain stuff like
 * boosted campaigns: what they mean, how many credits it costs per video, how
 * many videos they could get out with the amount of credits, etc."*
 *
 * The first answer to that was six bullet lines. Reading them back he ruled
 * again, on the same day: *"all this is too wordy it needs to be expressed
 * with graphics and ui better"* and *"and more"*. So both explainers are now
 * pictures that carry their own numbers (components/pricing/flow/graphics.tsx)
 * and the copy above each is ONE line at most.
 *
 * ⬅️ WHAT WENT, AND WHY:
 *   • the six boosted lines           → `BoostedDiagram`
 *   • the two "what credits pay for"  → `CreditSpend`: two price tiles and one
 *     lines + the top-up sentence       bar of THEIR month, with the top-up as
 *                                       a pill on the end of it
 *   • the "what each plan saves you"  → beat one's `VideosADay`, which shows
 *     boxes (Pro and Max, hours and     all three plans against today on one
 *     money)                            axis instead of two prose tiles
 *   • the answer chips and the tier   → BEAT THREE, directly above the cards,
 *     comparison table                  which is where a comparison belongs
 *
 * ⛔ EVERY NUMBER IS DERIVED. `recommendPlan` reads the caps and the rates from
 * the modules the ledger and the publisher read, `creditBreakdown` prices
 * through the same table the DEBIT goes through, and the price comes from
 * `PRICING`. Nothing on this beat is typed.
 */
function PlanBeat({
  t,
  answers,
  rec,
}: {
  t: Translator<"landing">;
  answers: EarningsFlowInput;
  rec: Recommendation;
}) {
  const pick = rec.tiers.find((row) => row.tier === rec.recommended);
  /** PRO's own row — the credits half of `maxReason` is quoted from it. */
  const proRow = rec.tiers.find((row) => row.tier === "pro");
  // Nothing to recommend from: they asked for no posting, no editing, no
  // boosting and no deals. Saying "we recommend Pro" to that is noise.
  if (!pick || (rec.needs.posted === 0 && rec.needs.deals === 0)) return null;

  const plan = TIER_NAME[rec.recommended];
  const price = PRICING[rec.recommended];
  // ⛔ Never LITE — `RECOMMENDABLE_TIERS` excludes it, and LITE is outside the
  // credit system entirely, so this is the recommender's guarantee rather than
  // an assumption about the tier order.
  const credits = creditBreakdown(rec.recommended === "max" ? "MAX" : "PRO");

  /**
   * THEIR MONTH, SPLIT ACROSS THE ALLOTMENT. Edits and boosted posts are the
   * only two things credits pay for, so the third segment is simply what is
   * left — said in what it could still buy, because "31 credits left" means
   * nothing to somebody who has never spent one.
   *
   * ⚠️ `Math.max(0, …)`: a month bigger than the plan overspends, and a
   * negative segment would draw backwards. When that happens `rec.topUp` is
   * non-null and the pack pill on the end of the bar is the honest answer.
   */
  /**
   * ⛳ EVERY FIGURE HERE IS `pick`'s OWN, AND THAT IS THE POINT (2026-09-04).
   *
   * The bar used to re-derive its segments from `creditBreakdown` and the
   * visitor's raw answers, which is a SECOND arithmetic for a month the
   * recommender had already priced. Two consequences, both shipped: the extra
   * boosted DEALS were never drawn at all, so a month with a 4th boosted deal
   * on PRO drew a bar quietly shorter than the credits figure the next beat
   * printed; and "left over" was measured against a spend that did not include
   * them. `TierFit` carries the split now, it sums to `creditsNeeded` by
   * construction, and both beats read that one number.
   */
  const extraBoostedDeals = Math.max(0, rec.boostedDeals - pick.boostedIncluded);
  const leftCredits = pick.creditsLeft;
  const segments: CreditSegment[] = [
    {
      key: "edits",
      credits: pick.creditsForEdits,
      label: t("flow.plan.bar.edits", { count: rec.needs.edited }),
    },
    {
      key: "boosted",
      credits: pick.creditsForBoosted,
      label: t("flow.plan.bar.boosted", { count: rec.needs.boosted }),
    },
    {
      key: "deals",
      credits: pick.creditsForDeals,
      label: t("flow.plan.bar.deals", { count: extraBoostedDeals }),
    },
    {
      key: "left",
      credits: leftCredits,
      label: t("flow.plan.bar.left", {
        edits: Math.floor(leftCredits / credits.perEdit),
        boosted: Math.floor(leftCredits / credits.perBoostedVideo),
      }),
    },
  ];
  /**
   * ⛳ AND THE MONTH THAT SPENDS NOTHING GETS ONE LINE INSTEAD OF A BAR.
   *
   * Somebody who asked for no editing and no boosting buys neither, so the bar
   * drew a single full segment of LEFTOVERS labelled with edits they never
   * asked for: a picture of a budget in use, for a month that uses none.
   * Owner, 2026-09-04: *"dont overwhelm them, it should be easy to understand
   * and intuitive"*. ⚠️ THE TEST IS `creditsNeeded`, NOT two answer fields: a
   * boosted DEAL past the tier's included count also spends, and a condition
   * written on `edited === 0 && boosted === 0` would have missed it.
   */
  const usesNoCredits = pick.creditsNeeded === 0;

  /**
   * ⛳ HOW PRO AND MAX ACTUALLY DIFFER FOR THIS VISITOR, IN ONE LINE.
   *
   * Owner, 2026-09-04, on a build where both read the same day: *"I swear pro
   * and max are different, max has more features than pro that reduce time
   * more doesnt it?"* They are, and the difference is CREDITS: MAX's bigger
   * allotment edits more videos a month, and editing is the leg with the
   * minutes in it. So the line says which of three true things is true here,
   * and never more than one of them.
   */
  const budget = planEditingBudget(rec.needs, rec.recommended);
  const day = computePlanVideoDay(answers, rec.recommended, budget);
  const proDay = computePlanVideoDay(answers, "pro", planEditingBudget(rec.needs, "pro"));
  const maxDay = computePlanVideoDay(answers, "max", planEditingBudget(rec.needs, "max"));
  /** Videos a month MAX edits for them that PRO's credits cannot reach. */
  const extraEdits = maxDay.editedPerMonth - proDay.editedPerMonth;
  /**
   * ⛳ THE ONE THING BOTH TIE SENTENCES REST ON: the two tiers really do model
   * to the same day, unrounded.
   *
   * ⚠️ ADDED 2026-09-05, AND IT IS WHAT THE IDEATION RULING COSTS. Owner:
   * *"instead of, let's say, 10 minutes finding an idea, they could probably
   * only spend 5 minutes. For max bring that number down to 2.5 minutes"*.
   * `IDEATION_COVERED_SHARE` is 0.5 on Pro against 0.75 on Max, so a find-ideas
   * leg with any minutes in it separates the two tiers on its own, with no
   * editing bought on either. `noEditing` alone therefore stopped proving a
   * tie: at the default answers the screen said *"you asked for no editing, so
   * Pro and Max give you back the same time"* over a strip printing 7 a day on
   * Pro and 8 on Max.
   *
   * ⛔ SO BOTH TIE LINES ARE GATED ON THE MODEL AGREEING, not on the ask.
   * When ideation parts them the slot stays EMPTY and `flow.plan.whyMaxEdits`
   * one line above has already named the difference in the two days — which is
   * the fact, said once, where the reader is already looking.
   */
  const sameDay = proDay.videosPerDayExact === maxDay.videosPerDayExact;
  /**
   * ⚠️ THE HONEST TIE, AND IT IS NOT AN EDGE CASE. Someone who asked for no
   * editing buys no edit minutes back on either tier, so the two plans give
   * them the identical day — as long as nothing ELSE parts them, which is
   * `sameDay` above.
   */
  const noEditing = rec.needs.edited === 0 && sameDay;
  /**
   * ⛔ THE TIE IS AN EXACT TIE, AND `videosPerDay` ALONE DOES NOT PROVE ONE.
   *
   * It shipped as `proDay.videosPerDay === maxDay.videosPerDay` and that is a
   * comparison of two ROUNDED figures: 9.44 on PRO and 9.94 on MAX both print
   * "9", so a month where MAX genuinely edits 25 more videos read as a tie and
   * was handed `flow.reveal.savingsTie` — a sentence that then told the
   * visitor the two tiers are equal until they post past PRO's cap, in a model
   * where they are not equal and the cap is nowhere near binding. A false
   * general claim on the one screen whose whole job is to say how the tiers
   * differ.
   *
   * A tie is therefore: MAX buys no extra editing AND the unrounded days are
   * the same number. Under that, and only under that, the remaining difference
   * really is posting capacity and `savingsTie` is true.
   */
  const tied = extraEdits === 0 && sameDay;

  /**
   * WHAT A TOP-UP PACK WOULD ACTUALLY BUY, run through the same model rather
   * than multiplied out. The pack's credits go into the editing budget and the
   * day is recomputed; if the posting cap eats the difference the answer is
   * legitimately zero and the pill says nothing about days.
   */
  const packDay =
    rec.topUp && credits.perEdit > 0
      ? computePlanVideoDay(answers, rec.recommended, {
          editedShare: budget.editedShare,
          maxEditedPerMonth:
            budget.maxEditedPerMonth +
            Math.floor(rec.topUp.credits / credits.perEdit),
        })
      : null;
  const topUpVideosPerDay = packDay
    ? Math.max(0, packDay.videosPerDay - day.videosPerDay)
    : 0;

  return (
    /* ⚠️ ONE ELEMENT, AND IT KEEPS THE `data-flow-recommendation` NAME, which
       is the hook this beat has carried since it shipped. */
    <div data-flow-recommendation="">
      <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]">
        {t("flow.result.plan")}
      </p>
      <p
        data-flow-pick=""
        className="mt-4 font-display font-bold leading-[0.9] tracking-[-0.02em] text-[clamp(2.25rem,5vw,4rem)] text-[var(--loud-text)]"
      >
        {t("flow.plan.pick", { plan })}
      </p>

      {/* ⛳ THE PRICE, FIRST, AND ON THIS BEAT ONLY. The rule that no price
          appears before the reveal is unchanged and still tested; what changed
          is that the recommendation now has to stand on its own — owner:
          *"the pricing cards are right under the thing"* was an argument about
          REDUNDANCY, not about hiding the number. A plan named without its cost
          is a recommendation the reader cannot act on. */}
      <p className="mt-5 flex items-baseline gap-1.5" dir="ltr">
        <span
          data-flow-price=""
          className="nums text-[clamp(2.5rem,6vw,4.5rem)] font-[700] leading-none tracking-[-0.02em] text-[var(--loud-text)]"
        >
          {`$${formatPrice(price.monthly)}`}
        </span>
        <span className="text-body-lg font-semibold text-[var(--loud-muted)]">
          {t("pricing.perMonthUnit")}
        </span>
      </p>
      <p className="nums mt-2 text-body-sm text-[var(--loud-muted)]">
        {t("pricing.yearlyBilling", {
          monthly: formatPrice(price.yearlyMonthly),
          total: price.yearlyTotal.toLocaleString("en-US"),
          percent: price.annualDiscountPercent,
        })}
      </p>

      {/* ONE SENTENCE OF WHY. ⚠️ TWO SHAPES, because the reason genuinely
          differs: a tier that COVERS the day their answers imply says so, and
          MAX is picked precisely because PRO does not. Both read the caps,
          never a literal. */}
      <p
        data-flow-why=""
        className="nums mt-5 max-w-[52ch] text-body-lg text-[var(--loud-text)]"
        dir="ltr"
      >
        {rec.recommended === "max"
          ? /* ⛳ THREE SHAPES, NOT ONE (2026-09-04). Owner: *"why is pro and
               max the same"* / *"is there a piece of information you dont have
               thats making max and pro posting the same"*. The line always
               claimed the POSTING cap, which is only one of the three ceilings
               PRO can run into; `rec.maxReason` says which one actually did,
               and every figure in each shape is read from the same limits
               tables the checkout enforces. */
            rec.maxReason === "deals"
            ? t("flow.plan.whyMaxDeals", {
                deals: rec.needs.deals,
                proDeals: PLAN_LIMITS.pro.campaigns,
              })
            : rec.maxReason === "boosted"
              ? t("flow.plan.whyMaxBoosted", {
                  deals: rec.boostedDeals,
                  maxIncluded: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
                  proIncluded: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
                  credits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
                })
              : /* ⛳ THE TWO SHAPES THAT WERE A FALSE SENTENCE (2026-09-05).
                   `maxReason` used to be three reasons and a `null`, and this
                   slot printed the POSTING cap for the `null` — so a month
                   that reached MAX on credits, or on the uplift, was told "you
                   would be posting more than the 60 a day Pro allows" directly
                   under a figure strip showing Pro and Max on the SAME videos
                   a day. Both new shapes read PRO'S OWN ROW and the two
                   modelled days, so neither can claim a cap nobody hit. */
                rec.maxReason === "credits" && proRow
                ? t("flow.plan.whyMaxCredits", {
                    needed: proRow.creditsNeeded,
                    proIncluded: proRow.creditsIncluded,
                  })
                : rec.maxReason === "edits"
                  ? t("flow.plan.whyMaxEdits", {
                      maxVideos: maxDay.videosPerDay,
                      proVideos: proDay.videosPerDay,
                    })
                  : t("flow.plan.whyMax", {
                      proPosts: PLAN_LIMITS.pro.postsPerDay,
                    })
          : t("flow.plan.why", {
              plan,
              posts: Number.isFinite(pick.postCap)
                ? String(pick.postCap)
                : t("flow.plan.unlimited"),
              videos: rec.uncappedVideosPerDay[rec.recommended],
            })}
      </p>
      {/* ⛔ EXACTLY ONE OF THESE, EVER, and the middle one only under MAX.
          Read back on a PRO recommendation it said "Max edits 25 more videos a
          month for you than Pro" directly under "Pro is the one." — an advert
          for the tier we did not pick, in the sentence slot that is supposed
          to justify the one we did. Owner's ruling names the placement:
          *"under Max, {extraEdits} more edited for you a month"*. */}
      {noEditing ? (
        <p className="nums mt-3 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.plan.noEditingTie")}
        </p>
      ) : rec.recommended === "max" && extraEdits > 0 ? (
        <p className="nums mt-3 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.plan.maxEdits", { edits: extraEdits })}
        </p>
      ) : extraEdits > 0 ? (
        /* ⛳ THE FOURTH SHAPE, AND THE SLOT WAS EMPTY WITHOUT IT. PRO is the
           pick and MAX really does reach further: the old chain fell to `tied`,
           found the two rounded days equal, and printed the capacity sentence —
           or, once the tie was made exact, printed nothing at all in the one
           case the chapter most needs a line. This says the difference and
           still concludes for the tier we picked, which is the owner's ruling
           on this slot: not an advert for MAX under "Pro is the one". */
        <p className="nums mt-3 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.plan.proEnough", {
            edits: extraEdits,
            videos: maxDay.videosPerDay,
          })}
        </p>
      ) : tied ? (
        <p className="nums mt-3 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.reveal.savingsTie", { posts: PLAN_LIMITS.pro.postsPerDay })}
        </p>
      ) : null}

      {/* ═══ GRAPHIC (a) — WHAT A BOOSTED DEAL IS, IF IT IS IN THEIR MONTH ══
          One line, then the diagram: your video, Ripple's phones, every
          platform, the per-platform price under each mark and the per-video
          total at the end. `BoostedTip` stays on the heading either way.

          ⛳ AND IT COLLAPSES TO THAT ONE LINE WHEN THEY ASKED FOR NONE
          (2026-09-04). A visitor who answered "no boosted deals" was still
          shown six nodes, four brand marks, four credit badges and a total
          pill — a detailed explanation of a thing that is not in their month,
          on the beat the owner had just told us not to crowd: *"dont overwhelm
          them, it should be easy to understand and intuitive"*. The line still
          says what it is and what it costs, and the `i` still holds the rest
          for the reader who wants it. ⛔ The diagram is not merely hidden: it
          is not rendered, so it costs nothing to a month that never uses it. */}
      <div
        data-flow-boosted=""
        className="mt-9 border-t border-[var(--loud-hairline)] pt-6"
      >
        <GraphicHeading>
          {t("flow.plan.boostedHeading")}
          <BoostedTip t={t} />
        </GraphicHeading>
        {rec.needs.boosted === 0 ? (
          <p className="nums mt-3 max-w-[62ch] text-body text-[var(--loud-text)]">
            {t("flow.plan.boosted.notYours", {
              platforms: rec.platforms,
              credits: formatCredits(credits.perBoostedVideo),
            })}
          </p>
        ) : (
          <>
            <p className="mt-3 max-w-[52ch] text-body text-[var(--loud-text)]">
              {t("flow.plan.boosted.what", { platforms: rec.platforms })}
            </p>
            <BoostedDiagram
              t={t}
              perPlatform={formatCredits(credits.perBoostedPlatform)}
              perVideo={formatCredits(credits.perBoostedVideo)}
            />
            {/* ⛳ THEIR OWN NUMBER, ON THE DIAGRAM THAT JUST PRICED ONE. The
                diagram says what a boosted video costs; this says what THEIR
                month of them costs, in the same pill idiom the per-video total
                already wears. Both figures derived: the count is their answer
                and the credits are `recommendPlan(...).boostedCredits`. */}
            <p
              data-flow-boosted-yours=""
              className="nums mt-5 inline-flex items-center rounded-full px-3 py-1.5 text-body-sm font-semibold text-[var(--loud-text)]"
              style={{ border: `1px solid var(--loud-border)` }}
              dir="ltr"
            >
              {t("flow.plan.boosted.yours", {
                boosted: rec.needs.boosted,
                credits: formatCredits(rec.boostedCredits),
              })}
            </p>
          </>
        )}
      </div>

      {/* ═══ GRAPHIC (b) — WHAT CREDITS BUY ════════════════════════════════
          The two unit prices as tiles, then one bar of the plan's month split
          by what THEIR answers spend. The pack ladder keeps its sentence —
          owner asked for it (*"also mention how you can buy more credits at a
          discount"*) and it has no number to draw. */}
      <div
        className="mt-9 border-t border-[var(--loud-hairline)] pt-6"
        /* ⛳ ONE NUMBER FOR "WHAT YOUR MONTH USES", AND THIS IS WHERE THE TWO
           BEATS ARE PINNED TOGETHER. The cards beat carries the same attribute
           with the same value, and a test asserts they match — the bar and the
           figure strip cannot drift into quoting two different months. */
        data-credits-used={pick.creditsNeeded}
      >
        <GraphicHeading>
          {t("flow.plan.creditsHeading")}
          <CreditsTip t={t} plan={rec.recommended === "max" ? "MAX" : "PRO"} />
        </GraphicHeading>
        <CreditSpend
          t={t}
          tiles={[
            {
              key: "edit",
              name: t("flow.plan.tile.edit"),
              cost: t("flow.plan.tile.editCost", {
                credits: formatCredits(credits.perEdit),
              }),
            },
            {
              key: "boost",
              name: t("flow.plan.tile.boost"),
              cost: t("flow.plan.tile.boostCost", {
                credits: formatCredits(credits.perBoostedPlatform),
              }),
            },
          ]}
          segments={usesNoCredits ? [] : segments}
          allotment={pick.creditsIncluded}
          topUp={
            rec.shortfall > 0 && rec.topUp
              ? `+${rec.topUp.credits}`
              : null
          }
          topUpVideosPerDay={topUpVideosPerDay}
        />
        {usesNoCredits ? (
          <p className="mt-5 max-w-[52ch] text-body text-[var(--loud-text)]">
            {t("flow.plan.credits.nothing")}
          </p>
        ) : null}
        {/* ⛳ WHAT THE ALLOTMENT ACTUALLY EDITS, IN THEIR OWN MONTH.
            ✅ SETTLED 2026-09-05 — owner: *"For the typeform credits just
            assume included credits."* The INCLUDED credits are the number, and
            `planEditingBudget` (which every figure on both beats is computed
            through) has never read a pack. The pack stays a separate clause
            beside it — in figures, not as a promise. ⛔ `day.editedPerMonth`
            is the same figure beat one's bar is drawn from. */}
        {day.editsRequestedPerMonth > 0 ? (
          <p className="nums mt-4 max-w-[62ch] text-body text-[var(--loud-text)]">
            {rec.topUp
              ? t("flow.plan.credits.editsPack", {
                  covered: day.editedPerMonth,
                  plan,
                  credits: formatCredits(rec.topUp.credits),
                })
              : t("flow.plan.credits.edits", {
                  covered: day.editedPerMonth,
                  plan,
                })}
          </p>
        ) : null}
        <p className="mt-4 max-w-[52ch] text-body-sm text-[var(--loud-muted)]">
          {t("flow.plan.credits.packs")}
        </p>
      </div>

      {/* ═══ AND THE ONE THING THAT COSTS NOTHING ═══════════════════════════
          Owner: *"how you can post normally to all platforms without warmup
          and editing for free up to posting limit"*, *"and it doesn't cost any
          credits"*. One line with a check, and no more (the brief's own
          instruction for this element). */}
      {/* ⚠️ THE RULE IS ON THE BLOCK, NOT ON THE LINE. `border-t` on an
          `inline-flex` paragraph draws a rule only as wide as the sentence,
          which reads as an underline rather than as the section break every
          other block on this beat carries. */}
      <div className="mt-9 border-t border-[var(--loud-hairline)] pt-6">
        <p className="nums inline-flex items-center gap-2.5 text-body text-[var(--loud-text)]">
          {/* ⛔ NOT --color-success: #136c33 measures 2.92:1 on --loud in Day,
              under the 3:1 floor for a glyph. --loud-link is this plate's
              audited accent. */}
          <Check
            className="h-4 w-4 shrink-0 text-[var(--loud-link)]"
            aria-hidden="true"
          />
          {t("flow.plan.freePosting", { posts: credits.freePostsPerDay })}
        </p>
      </div>

      {/* ═══ VA vs Ripple — last fact on this beat (2026-09-18) ═══════════
          Owner: compare the subscription to hiring a VA ($2 / post /
          platform vs $2 all 4), and that it is safer than VA / API posting
          because a VPN drop shadowbans. A table with checks, not a paragraph.
          Decide ends on this beat, so the compare lives HERE, not on cards. */}
      <div
        data-flow-va=""
        className="mt-9 border-t border-[var(--loud-hairline)] pt-6"
      >
        <GraphicHeading>{t("flow.plan.vaHeading")}</GraphicHeading>
        <VaCompare
          otherLabel={t("flow.plan.va.other")}
          rippleLabel={t("flow.plan.va.ripple")}
          otherHero={formatMoney(
            vaWarmPostMonthUsd(
              answers.videosPerDay,
              WARMUP_PLATFORMS_PER_ACCOUNT_SET,
            ),
          )}
          rippleHero={formatMoney(price.monthly)}
          rows={[
            {
              key: "post",
              label: t("flow.plan.va.row.post"),
              other: t("flow.plan.va.other.post", {
                rate: formatMoney(VA_WARM_POST_USD_PER_POST_PER_PLATFORM),
              }),
              ripple: t("flow.plan.va.ripple.post", {
                rate: formatMoney(RIPPLE_WARM_POST_USD_PER_POST),
                platforms: WARMUP_PLATFORMS_PER_ACCOUNT_SET,
              }),
            },
            {
              key: "month",
              label: t("flow.plan.va.row.month"),
              other: formatMoney(
                vaWarmPostMonthUsd(
                  answers.videosPerDay,
                  WARMUP_PLATFORMS_PER_ACCOUNT_SET,
                ),
              ),
              ripple: formatMoney(price.monthly),
            },
            {
              key: "vpn",
              label: t("flow.plan.va.row.vpn"),
              other: t("flow.plan.va.other.vpn"),
              ripple: t("flow.plan.va.ripple.vpn"),
            },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * The info icon beside every "boosted" mention. Owner, 2026-09-03: *"for
 * boosted deals you can say that but there should be an informational icon
 * next to it that, when you hover over it, explains what a boosted deal is."*
 * The wording is the model in lib/plan/boosted-campaigns.ts — the partner
 * warms the accounts up and posts by hand — said plainly; editing is named
 * with the plans that actually include it, so the tip never promises Lite
 * something it does not have.
 */
export function BoostedTip({
  t,
  className = "text-[var(--loud-link)]",
}: {
  t: Translator<"landing">;
  /** The icon's colour: the loud plate's link by default, the page blue on a card. */
  className?: string;
}) {
  return (
    <InfoTip
      label={t("flow.plan.boostedTipLabel")}
      testId="boosted-tip"
      className={className}
    >
      {t("flow.plan.boostedTip")}
    </InfoTip>
  );
}

/**
 * BEAT THREE — THE CARDS, AND THE WORKING THAT BELONGS BESIDE THEM.
 *
 * The eyebrow and one line of lead, then the month the visitor described as
 * chips, then every tier against those same facts. The three plan CARDS
 * themselves render after this form, in the landing's own column.
 *
 * ⛳ THE CHIPS AND THE COMPARISON MOVED HERE FROM BEAT TWO (2026-09-04). They
 * are the WORKING — a bare "we recommend Pro" is an assertion the reader has
 * to take on faith on a page that is asking for their card — but a comparison
 * of all three tiers sitting on the beat that argues for ONE of them made that
 * beat an argument and a table at once. Owner, on beat two: *"all this is too
 * wordy"*. Here they are the introduction to the three cards directly below,
 * which is what they were always describing.
 *
 * ⛔ FIVE CHIPS, NEVER SIX. They are a restatement of the five plan questions;
 * a sixth would be a fact the visitor never gave us.
 */
function CardsBeat({ t, rec }: { t: Translator<"landing">; rec: Recommendation }) {
  const pick = rec.tiers.find((row) => row.tier === rec.recommended);
  const cap = (value: number) =>
    Number.isFinite(value) ? String(value) : t("flow.plan.unlimited");
  return (
    <>
      {/* The third chapter mark. ⚠️ `pricing.costEyebrow` ("And what it costs")
          is unchanged and still the cards' own label on the landing page; this
          beat says the same thing in the three eyebrows' one voice. */}
      <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]">
        {t("flow.result.cards")}
      </p>
      <p className="mt-4 max-w-[46ch] text-body-lg text-[var(--loud-text)]">
        {t("flow.cards.lead", { plan: TIER_NAME[rec.recommended] })}
      </p>

      {pick ? (
        /* ⛳ `data-credits-used` IS THE PIN BETWEEN THIS BEAT AND THE LAST.
           The plan beat's credit block carries the same attribute with the
           same value; a test asserts they are equal, so the bar of their month
           and the figure that names it cannot describe two different months. */
        <div className="mt-1" data-credits-used={pick.creditsNeeded}>
          {/* ⛳ FIVE FIGURES, NOT FIVE SENTENCES (2026-09-04). They were five
              bordered chips, each a whole sentence with its own parenthesis;
              at 390 that is a wall of paragraphs above the thing the reader
              came for. Owner: *"everything should be understandable to the
              creator ... dont overwhelm them"*. The explanations live on the
              beat before this one, which they have just read.
              ⛔ EVERY VALUE IS THE VISITOR'S OWN ANSWER, echoed back — except
              the credits, which is the recommended tier's `creditsNeeded`,
              through the same formatter as every other figure on the chapter. */}
          {/* ⚠️ THE COUNTS ARE GROUPED, and it took a capture to notice: read
              back at 390 the strip printed "1500" beside "3,120", because the
              credits went through `formatCredits` and the four answers went
              through `String`. Five figures in one row have to be one number
              format. ⛔ `en-US` IS PINNED for the same reason `formatCredits`
              pins it — these sit beside figures that already come from
              `toLocaleString("en-US")` two elements away. */}
          <AnswerFigures
            figures={[
              {
                key: "posts",
                value: rec.needs.posted.toLocaleString("en-US"),
                label: t("flow.plan.fig.posts"),
              },
              {
                key: "edited",
                value: rec.needs.edited.toLocaleString("en-US"),
                label: t("flow.plan.fig.edited"),
              },
              {
                key: "boosted",
                value: rec.needs.boosted.toLocaleString("en-US"),
                label: t("flow.plan.fig.boosted"),
              },
              {
                key: "deals",
                value: rec.needs.deals.toLocaleString("en-US"),
                label: t("flow.plan.fig.deals"),
              },
              {
                key: "credits",
                value: formatCredits(pick.creditsNeeded),
                label: t("flow.plan.fig.credits"),
              },
            ]}
          />

          <div className="mt-7 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {rec.tiers.map((row) => (
              <TierColumn
                key={row.tier}
                t={t}
                row={row}
                cap={cap}
                asked={rec.needs.edited}
                /* ⛳ THE DEALS ROW COMPARES TWO THINGS NOW (2026-09-04): the
                   tier's cap, and how many deals of THEIR OWN size that tier's
                   day could actually carry. Owner: *"do you meanion how many
                   more ugc deals a person can onboard"*. */
                dealsPossible={rec.dealsPossible[row.tier]}
                dealsToday={rec.needs.deals}
                recommended={row.tier === rec.recommended}
              />
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * The three things a fit cell can say. ⛔ NOT `boolean | null`: it was, and
 * "false" meant a cross, which is how the recommended column came to carry
 * one. A named union makes the third state ("offered, does not reach, and
 * that is not a failure") a case the reader has to handle rather than a
 * falsy value.
 */
type Glyph = "fits" | "absent" | null;

/** One tier, printed against the month the visitor described. */
function TierColumn({
  t,
  row,
  cap,
  asked,
  dealsPossible,
  dealsToday,
  recommended,
}: {
  t: Translator<"landing">;
  row: TierFit;
  cap: (value: number) => string;
  /** Videos a month they asked to have edited. The denominator of the credits row. */
  asked: number;
  /** Deals of their own size this tier's day carries. `recommendPlan`'s. */
  dealsPossible: number;
  /** Deals they run right now. The comparison the note makes. */
  dealsToday: number;
  recommended: boolean;
}) {
  /*
   * ⚠️ THE FOURTH SLOT IS A NAMED TIP, NOT A BOOLEAN, since 2026-09-04. It was
   * `true`/absent and meant "boosted"; the credits row now wants its own `i`
   * (owner: *"next to the credits have an i that breaks down how many videos
   * those credits will get you"*), and a second bare boolean would have made
   * which tooltip renders a question about column ORDER.
   */
  /*
   * ⛔ A ROW THE TIER DOES NOT OFFER GETS NO GLYPH, AND `null` IS HOW IT SAYS
   * SO. The tick means "covers your month", so LITE's boosted row — value
   * "Not on this plan", and `boostedFit` true because they asked for none —
   * drew a TICK beside the words "Not on this plan". Read as a column, that is
   * "you have this", directly under a heading that says you do not; and it sat
   * one line above LITE's editing row, which prints the same words with a
   * CROSS. The words already carry the fact. `null` means print nothing.
   */
  /**
   * ⛳ THE CROSS IS RESERVED FOR "NOT ON THIS PLAN" (2026-09-04), AND THAT IS
   * WHAT MAKES THE RECOMMENDED COLUMN COHERENT.
   *
   * It read "Credits a month 90 ✗" under a badge saying RECOMMENDED, one beat
   * after a strip saying their month wants 300 credits — so the screen's own
   * answer to "which plan covers me" was a plan marked as not covering them.
   *
   * Three glyph states now, and only the last is a cross:
   *   "fits"    the tier offers it AND it covers their month.
   *   null      the tier offers it and their month is bigger than it. The
   *             NUMBER already says that, and the row beside it says what to
   *             do about it; a failure glyph on a plan we are recommending is
   *             an argument against our own pick.
   *   "absent"  the tier does not offer the thing at all AND they asked for
   *             it. The value reads "Not on this plan" and the cross is the
   *             same fact in a glyph.
   *
   * ⛔ AND IT IS A STRUCTURAL GUARANTEE, NOT A HOPE. Only LITE can print "Not
   * on this plan" — `RECOMMENDABLE_TIERS` is PRO and MAX, both of which route
   * to the editors, both of which hold credits and both of which may boost —
   * so the recommended column cannot carry a cross whatever the answers are.
   * `EarningsFlow.test.tsx` pins that across a spread of answer sets.
   *
   * ⚠️ THE "does the tier offer it" FLAG IS THE PLAN FACT, never the fit.
   * Owner, 2026-09-03: *"Editing is also not included in the Lite plan."*
   */
  const glyph = (offered: boolean, fits: boolean): Glyph =>
    offered ? (fits ? "fits" : null) : fits ? null : "absent";
  /**
   * ⛳ AND THE CREDITS ROW TELLS THE STORY THE REST OF THE CHAPTER TOLD.
   * Beat one already computed that this tier's credits edit `editedPerMonth`
   * of the videos they asked for; the row says so instead of crossing itself
   * out, and a gap is `recommendPack`'s answer rather than a failure.
   * ⛔ Absent when they asked for no editing: "edits 0 of your 0" is
   * arithmetic, not a fact about their month.
   */
  const creditsNote =
    row.creditsIncluded > 0 && asked > 0
      ? row.topUp
        ? t("flow.plan.creditsEditsPack", {
            edits: row.editedPerMonth,
            asked,
            credits: row.topUp.credits,
          })
        : t("flow.plan.creditsEdits", { edits: row.editedPerMonth, asked })
      : null;
  const rows: {
    label: string;
    value: string;
    mark: Glyph;
    tip?: "boosted" | "credits";
    note?: string | null;
    /**
     * ⚠️ WHICH ROW A NOTE BELONGS TO, AS ITS OWN ATTRIBUTE. Two rows carry one
     * since 2026-09-04 (deals and credits), and a single `data-credits-note`
     * hook on both makes "does LITE have a credits note?" a question about
     * document order.
     */
    noteId?: "deals" | "credits";
  }[] = [
    {
      label: t("flow.plan.col.deals"),
      value: cap(row.dealCap),
      mark: glyph(true, row.dealsFit),
      /* ⛔ Absent when they told us no deals: there is no per-deal rate to
         divide by, so "room for 0" would be a division talking, not a fact. */
      note:
        dealsToday > 0
          ? t("flow.plan.dealsRoom", {
              possible: dealsPossible,
              asked: dealsToday,
            })
          : null,
      noteId: "deals",
    },
    {
      label: t("flow.plan.col.posts"),
      value: cap(row.postCap),
      mark: glyph(true, row.postsFit),
    },
    {
      label: t("flow.plan.col.boosted"),
      value:
        row.boostedCeiling > 0 ? cap(row.boostedCeiling) : t("flow.plan.none"),
      mark: glyph(row.boostedCeiling > 0, row.boostedFit),
      tip: "boosted",
    },
    {
      label: t("flow.plan.col.editing"),
      value: row.editingIncluded ? t("flow.plan.yes") : t("flow.plan.none"),
      mark: glyph(row.editingIncluded, row.editingFit),
    },
    /*
     * ⛔ THE `i` IS GATED ON THE TIER HOLDING CREDITS AT ALL, not on the row
     * existing. LITE is OUTSIDE the credit system (lib/credits/plans.ts) — it
     * is not a zero balance — so an icon here would open a breakdown of a
     * budget that tier can never hold. ⛳ AND FOR THE SAME REASON THE VALUE IS
     * NO LONGER "0": a bare zero in a column of real numbers reads as an
     * allowance that ran out rather than as a tier that never had one.
     */
    {
      label: t("flow.plan.col.credits"),
      value:
        row.creditsIncluded > 0
          ? String(row.creditsIncluded)
          : t("flow.plan.none"),
      mark: glyph(row.creditsIncluded > 0, row.creditsFit),
      tip: row.creditsIncluded > 0 ? "credits" : undefined,
      note: creditsNote,
      noteId: "credits",
    },
  ];
  return (
    <div
      data-tier-fit={row.tier}
      data-recommended={recommended ? "true" : "false"}
      /* The recommended column is marked with the ONE accent this plate has.
         ⛔ Not a second colour, and not a fill: --loud-border is the audited
         edge for this surface (5.96:1 on --loud) and the plate stays --loud. */
      className={`border px-4 py-4 ${
        recommended
          ? "border-[var(--loud-border)]"
          : "border-[var(--loud-hairline)]"
      }`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-body font-bold text-[var(--loud-text)]">
          {TIER_NAME[row.tier]}
        </p>
        {recommended ? (
          <span className="font-mono text-micro uppercase tracking-[0.18em] text-[var(--loud-link)]">
            {t("flow.plan.recommended")}
          </span>
        ) : null}
      </div>
      <dl className="mt-3 space-y-2">
        {rows.map(({ label, value, mark, tip, note, noteId }) => (
          /* ⚠️ THE NOTE IS ITS OWN FULL-WIDTH LINE, NOT A SECOND LINE INSIDE
             THE VALUE CELL. Read back at 1440 it squeezed the cell so hard
             that "Credits a month" wrapped to two lines and the note itself
             broke after "from a". A `dl > div` group with a second `dd` is the
             HTML for exactly this, and it gives the sentence the card's whole
             width. */
          <div key={label}>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="inline-flex items-center gap-1.5 text-body-sm text-[var(--loud-muted)]">
                {label}
                {tip === "boosted" ? <BoostedTip t={t} /> : null}
                {tip === "credits" && row.tier !== "lite" ? (
                  <CreditsTip t={t} plan={row.tier === "max" ? "MAX" : "PRO"} />
                ) : null}
              </dt>
              <dd
                className="nums flex items-center gap-1.5 text-body-sm text-[var(--loud-text)]"
                dir="ltr"
              >
                {value}
                {/* ⚠️ NEVER COLOUR ALONE. The glyph differs (a tick or a cross)
                    and both carry a text alternative, so the pass/fail survives
                    monochrome, forced-colors and colour blindness. */}
                {mark === "fits" ? (
                  <Check
                    className="h-3.5 w-3.5 shrink-0 text-[var(--loud-link)]"
                    aria-label={t("flow.plan.fits")}
                  />
                ) : mark === "absent" ? (
                  <X
                    className="h-3.5 w-3.5 shrink-0 text-[var(--loud-muted)]"
                    aria-label={t("flow.plan.doesNotFit")}
                  />
                ) : null}
              </dd>
            </div>
            {note ? (
              /* ⛔ NO `dir="ltr"` HERE. The value above is a bare figure and
                 needs it; this is a translated sentence and would be laid out
                 backwards in Urdu. */
              <dd
                data-credits-note={noteId === "credits" ? "" : undefined}
                data-deals-note={noteId === "deals" ? "" : undefined}
                className="nums mt-1 text-micro leading-tight text-[var(--loud-muted)]"
              >
                {note}
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * One-shot count-up to the reveal's headline. 600ms, never a loop.
 *
 * ⚠️ REDUCED MOTION NEEDS A JS BRANCH HERE, not just a zeroed token: the
 * requirement is to render the FINAL value immediately rather than animate
 * through it at 0ms, and a CSS duration cannot express "do not count". Read
 * directly from `matchMedia` rather than pulling framer-motion into
 * `/pricing/decide`, which does not otherwise load it.
 */
function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 600);
      setShown(Math.round(value * progress));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span dir="ltr">{formatMoney(shown)}</span>;
}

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
  AUTOMATED_CAPABILITIES,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  WARMUP_MINUTES_PER_ACCOUNT,
  computeEarningsFlow,
  computePersonalizedPlanProjection,
  exceedsPhysicalDay,
  formatHours,
  formatMoney,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
// Type-only: `TIER_NAME` is keyed by the sold tiers so a fourth tier is a
// compile error here. ⛔ Not a value import — see the cycle note in
// lib/landing/earnings-flow.ts.
import type { SoldTier } from "@/lib/pricing-display";
import type { Translator } from "@/lib/i18n/catalogue";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  FLOW_ANSWER_DEFAULTS,
  FLOW_SCREENS,
  REVEAL_STEP,
  TOTAL_SCREENS,
  readField,
  writeField,
  type FlowAnswers,
} from "./flow/screens";
import { writeAnswers } from "./flow/storage";
import { recommendPlan, type PlanNeeds, type TierFit } from "./flow/recommend";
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

  const isReveal = step === REVEAL_STEP;
  const result = useMemo(() => computeEarningsFlow(answers), [answers]);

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

  const advance = useCallback(() => {
    if (step >= REVEAL_STEP) return;
    const next = step + 1;
    goTo(next);
    if (next === REVEAL_STEP) {
      // ⚠️ localStorage IS the store for this feature (owner ruling — see
      // components/pricing/flow/storage.ts). Completion is the only moment it
      // is written, and it is stamped with the time the visitor said it.
      writeAnswers(all.earnings, all.needs);
      onComplete?.(all.earnings, all.needs);
    }
  }, [all, goTo, onComplete, step]);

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

  /**
   * ONE shared handler for BOTH in-page anchors — the X and "See what each
   * plan gets you". They used to differ, which is how a component could claim
   * "nothing touches the scroll position" while one of them called
   * `scrollIntoView`. The honest statement is narrower and is the one that
   * matters: nothing listens to `wheel`, `touchmove` or `scroll`, and nothing
   * moves the page except a click the visitor made on a link.
   *
   * `replaceState`, not a push: leaving the questions is not a history entry,
   * so Back still means "leave this page", which is what Back on a landing
   * page means.
   *
   * With JS off both fall back to plain fragment navigation, which DOES create
   * history entries. That is correct no-JS behaviour and is not a defect.
   */
  const goToPlans = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (onExit) {
        event.preventDefault();
        onExit();
        return;
      }
      const target = document.querySelector(plansHref);
      if (!target) return; // let the browser do the ordinary thing
      event.preventDefault();
      history.replaceState(null, "", plansHref);
      target.scrollIntoView({ block: "start" });
    },
    [onExit, plansHref],
  );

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
  const legLabel = (leg: VideoLeg) => t(`flow.leg.${leg}`);
  const capabilityLabel = (leg: VideoLeg | null) =>
    leg === null
      ? t("flow.capability.warmup")
      : leg === "film"
        ? legLabel(leg)
        : t(`flow.capability.${leg}`);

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
          advance();
        }}
        onKeyDown={onKeyDown}
        /* `relative z-10` puts the questions ABOVE the water canvas, which is
           `absolute inset-0 z-0`. Without it an absolutely-positioned sibling
           paints over static content whatever the DOM order, and the one thing
           this transition must never do is sit on top of the question. */
        className="relative z-10 mx-auto flex w-full max-w-[1200px] flex-col px-5 md:px-10"
        style={{
          minHeight: `calc(100svh - ${NAV_HEIGHT_PX}px - var(--kb-inset, 0px))`,
        }}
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
            {String(Math.min(step + 1, TOTAL_SCREENS)).padStart(2, "0")}
            {" / "}
            {String(TOTAL_SCREENS).padStart(2, "0")}
          </p>
          <div className="flex flex-1 gap-1" aria-hidden="true">
            {Array.from({ length: TOTAL_SCREENS }, (_, i) => (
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
            way out. `goToPlans` survives because the reveal's own
            "See what each plan gets you" is the intended exit.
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
                      total: TOTAL_SCREENS,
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

                      Selecting a chip does NOT auto-advance. Auto-advance on
                      selection is a screen-reader trap and steals the
                      visitor's chance to change their mind.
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
                                setOthersOpen((o) => ({ ...o, [s.id]: false }));
                                setAll((a) => writeField(a, s.field, chip));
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
                            // Enter COMMITS and moves to Next. It does not skip
                            // a screen from inside the field.
                            if (e.key !== "Enter") return;
                            e.preventDefault();
                            e.stopPropagation();
                            nextRef.current?.focus();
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

              {isReveal ? (
                <Reveal
                  t={t}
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
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={startOver} className={GHOST_BUTTON}>
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t("flow.startOver")}
              </button>
              <a
                href={plansHref}
                onClick={goToPlans}
                className={PRIMARY_BUTTON}
              >
                {t("flow.reveal.seePlans")}
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
              </a>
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
      {isReveal ? plans ?? null : null}
    </section>
  );

}

/**
 * THE REVEAL — screen 7.
 *
 * Every headline figure here is a PLAN-FREE FACT about the visitor's own
 * answers: what they earn, the hours it costs them, what Ripple lifts off. Those
 * need no cap and get none.
 *
 * The ONE plan-shaped number is the push line, and it is explicitly labelled
 * with the plan that delivers it. ⚠️ THAT PLAN IS COMPUTED, NEVER HARD-CODED.
 * Three drafts of the plan for this feature printed a different wrong crossover
 * threshold in copy ("above 60", "once you pass 33"), and the real figure moves
 * the moment any leg's minutes change — which the visitor controls. It is also
 * decided NET OF THE SUBSCRIPTION PRICE: PRO and MAX automate the identical
 * legs, MAX buys posting capacity alone for $200/month more, and a gross
 * comparison hands the visitor MAX for a $13/month gain.
 *
 * Naming a plan is not naming a PRICE. There is still no subscription cost on
 * this screen and a test asserts it.
 *
 * ⚠️ HOISTED OUT OF `EarningsFlow` DELIBERATELY. Declared inside it, this is a
 * new component type on every parent render, so React would unmount and
 * remount the whole subtree — restarting the count-up and dropping the focus
 * the advance handler had just placed on it.
 */
function Reveal({
  t,
  answers,
  needs,
  result,
  revealRef,
}: {
  t: Translator<"landing">;
  answers: EarningsFlowInput;
  needs: PlanNeeds;
  result: ReturnType<typeof computeEarningsFlow>;
  revealRef: React.RefObject<HTMLDivElement | null>;
}) {
  /**
   * PRO and MAX, in that order — the two tiers the owner asked to list, and
   * the cheaper one first so a tie reads as "Pro is enough".
   *
   * ⚠️ `pickBestPlanNetOfPrice` IS NO LONGER CALLED HERE and that is the
   * point: the screen no longer picks one winner to name, it shows both and
   * lets the visitor read the difference (or the absence of one). The function
   * survives for the plan cards, which still need a recommendation.
   */
  const planRows = (["pro", "max"] as const).map((plan) => ({
    plan,
    projection: computePersonalizedPlanProjection(answers, plan),
  }));
  /**
   * ═══ THE HERO IS THE WITH-RIPPLE FIGURE, AND IT NAMES ITS PLAN ═══════════
   * Owner, 2026-09-01: *"the big number should be what they make with ripple
   * then theres a comparison number number thats next to it for wihtout
   * ripple"*. Until then the largest thing on the page was `monthlyBasePay` —
   * what the reader already earns WITHOUT this product — which stated the
   * argument backwards.
   *
   * ⚠️ THE SCREEN RENDERS BEFORE A PLAN IS CHOSEN, so "with Ripple" has no
   * single value and the number MUST carry the plan it belongs to. PRO is the
   * basis: it is the middle tier, `PLAN_AUTOMATED_LEGS` gives it the identical
   * legs to MAX so it EQUALS the best case at any volume under PRO's posting
   * cap, and it is the smaller of the two everywhere else. So it is the
   * honest majority case and never the best case dressed as everyone's.
   * ⛔ Do not drop the `{plan}` token from `flow.reveal.withEyebrow`: an
   * unqualified figure beside the before-figure promises every visitor a
   * number that only PRO delivers.
   *
   * ⛔ NO ARITHMETIC HERE. `totalMonthlyEarnings` is `monthlyBasePay +
   * extraMonthlyEarnings`, already derived and already tested; this reads the
   * fields and formats them.
   */
  const proProjection = planRows[0].projection;
  /**
   * The delta, i.e. the whole argument, made visible instead of left as
   * subtraction for the reader. Zero ONLY in the degenerate answer where
   * editing, posting and ideating are all stated as 0 minutes — a legal input
   * (`INPUT_LIMITS.minutesPerLeg.min` is 0). Then the two figures are equal,
   * which is true, and "+$0 more every month" is just noise, so the line goes.
   */
  const proUplift = proProjection.extraMonthlyEarnings;
  /**
   * True when the two tiers really do earn the same at these answers. Compared
   * on the COMPUTED figures, never assumed from the plan names: past PRO's
   * posting cap they diverge, and then the tie sentence must not appear.
   */
  const tied =
    planRows[0].projection.extraMonthlyEarnings ===
    planRows[1].projection.extraMonthlyEarnings;
  const impossibleDay = exceedsPhysicalDay(answers);

  const capabilityLabel = (leg: VideoLeg | null) =>
    leg === null
      ? t("flow.capability.warmup")
      : leg === "film"
        ? t(`flow.leg.${leg}`)
        : t(`flow.capability.${leg}`);

  return (
    <div
      ref={revealRef}
      tabIndex={-1}
      aria-label={t("flow.progressResult")}
      data-flow-screen="reveal"
      data-active="true"
      className="outline-none"
    >
      {/*
        ═══ AFTER, THEN BEFORE — one row, and it WRAPS ═══════════════════════
        Two numbers side by side is a desktop composition. `flex-wrap` is the
        whole mobile answer: at 375px the row becomes two stacked blocks in
        reading order — the with-Ripple figure, then the before-figure with the
        derivation still attached to it. Nothing is hidden at any width and
        there is no second layout to keep in step.

        ⚠️ THE DERIVATION LIVES WITH THE FIGURE IT DERIVES. "That is money you
        already make, and it costs you 112.5 hours" is what makes the
        before-figure credible, and it says "that" — so it sits under the
        before-figure and not under the hero, where it would now be describing
        the wrong number.
      */}
      <div className="flex flex-wrap items-start gap-x-10 gap-y-6">
        <div>
          <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
            {t("flow.reveal.withEyebrow", { plan: TIER_NAME.pro })}
          </p>
          {/*
            The one big type move. Fluid from 48px to 112px, line-height 0.85
            and display tracking. ⚠️ WEIGHT STAYS AT 700, NOT 900: 700 is the
            ceiling this codebase enforces (tailwind.config.ts clamps every
            weight utility at 590 so that 700 can exist ONLY at display sizes,
            in the three `.text-display` / `.text-hero` / `.text-heading-1`
            classes). This is a display size, so 700 is legal here; 900 would
            be the first thing in the product past a documented cap.
          */}
          {/*
            ═══ THE HERO, AT /overdrive SCALE ═══════════════════════════════
            `clamp(3rem, 12vw, 14rem)` — 173px at 1440, 48px at 375. It is the
            recipe's own display ramp, and it is legal HERE and not on the
            question legends for one measurable reason: this is six characters
            of money on one line, and a question is a sentence that would
            become five lines of 147px leading and push Continue off-screen.

            WEIGHT STAYS 700. tailwind.config.ts clamps weight utilities at 590
            and allows 700 only at display sizes. 900 would be past a
            documented cap.

            `data-reveal-hero` + `data-blur-text` are the hook for direction
            B's blur-stack (app/globals.css). In the other two directions the
            attributes are inert, which is the point: one DOM, three skins.
          */}
          <p
            data-reveal-hero=""
            data-blur-text={formatMoney(proProjection.totalMonthlyEarnings)}
            className="nums relative mt-3 text-[clamp(3rem,12vw,14rem)] font-[700] leading-[0.85] tracking-[-0.02em] text-[var(--loud-text)]"
          >
            <CountUp value={proProjection.totalMonthlyEarnings} />
          </p>
          {/* The delta, in the ONE accent this plate has. ⛔ Not
              --color-success: it is #136c33 in Day and measures 2.92:1 on
              --loud, which fails AA on a plate that does not flip with the
              theme. --loud-link is the audited accent for this surface at
              6.95:1. */}
          {proUplift > 0 ? (
            <p
              className="nums mt-3 text-body-lg text-[var(--loud-link)]"
              dir="ltr"
            >
              {t("flow.reveal.delta", { amount: `+${formatMoney(proUplift)}` })}
            </p>
          ) : null}
        </div>

        <div className="max-w-sm" data-reveal-before="">
          {/* Owner, 2026-09-04: "why is this text so small make it bigger
              it's important" — a real label in the sans, not a mono
              micro-eyebrow (DESIGN.md: mono is for technical readouts only). */}
          <p className="font-sans text-[clamp(1.05rem,1.4vw,1.3rem)] font-semibold leading-snug text-[var(--loud-text)]">
            {t("flow.reveal.eyebrow")}
          </p>
          {/* ⚠️ STATIC, NOT COUNTED UP. Exactly one number on this screen
              moves, and it is the hero; a comparison figure that is still
              mid-animation while the hero is being read turns the contrast
              into ambiguity. Quieter and smaller than the hero, and still
              --loud-muted at 9.88:1, which is AA at any size. */}
          <p className="nums mt-3 text-heading-2 text-[var(--loud-muted)]" dir="ltr">
            {formatMoney(result.monthlyBasePay)}
          </p>

          {/*
            ⚠️ THE IMPOSSIBLE DAY. `INPUT_LIMITS` legally permits 50 videos a
            day at 45 minutes each, which is a 37.5-HOUR day, and every leg at
            480 gives a 1,600-hour one. The owner ruled the cap is POSTING and
            not an 8-hour day, so the ARITHMETIC stands and the money is still
            computed and shown. What must not happen is the page asserting that
            day as a fact about them, so above 1,440 minutes the hours CLAIM is
            withheld and the visitor is asked to check their minutes. Nothing is
            silently rewritten and their answers are left exactly as given.
          */}
          <p className="nums mt-3 text-body-sm text-[var(--loud-muted)]">
            {impossibleDay
              ? t("flow.reveal.impossibleDay")
              : t("flow.reveal.hoursLine", {
                  hours: formatHours(result.hoursPerMonthToday),
                })}{" "}
            {t("flow.reveal.videosLine", {
              videos: result.videosPerMonth,
              days: DAYS_PER_MONTH,
              minutes: result.minutesPerVideoToday,
            })}
          </p>
        </div>
      </div>

      <p className="nums mt-6 border-t border-[var(--loud-hairline)] pt-6 text-body text-[var(--loud-text)]">
        {t("flow.reveal.takes", {
          saved: result.minutesSavedPerVideo,
          total: result.minutesPerVideoToday,
        })}
      </p>
      <ul className="mt-4 flex flex-wrap gap-2">
        {AUTOMATED_CAPABILITIES.map((cap) => (
          <li
            key={cap.label}
            className="inline-flex items-center gap-1.5 border border-[var(--loud-hairline)] px-2.5 py-1.5 text-body-sm text-[var(--loud-muted)]"
          >
            <Check
              /* ⛔ NOT --color-success. #136c33 (Day) on --loud is 2.92:1,
                 under WCAG 1.4.11's 3:1 floor for a glyph, and --loud does NOT
                 flip with the theme so the Night hue never rescues it. One
                 accent on this plate: --loud-link, 6.95:1. */
              className="h-3.5 w-3.5 shrink-0 text-[var(--loud-link)]"
              aria-hidden="true"
            />
            {capabilityLabel(cap.leg)}
            {/* ⚠️ `leg: null` IS AUTO-WARM-UP AND ITS UNIT IS AN ACCOUNT, not
                a video — the other three chips are per video. It used to read
                a bare "included", which the owner replaced with a real figure
                (2026-09-01: *"warmup is like 10 mins per account that itd
                usually take"*). The number is `WARMUP_MINUTES_PER_ACCOUNT`,
                never a literal, so the arithmetic follows the input. */}
            <span className="nums" dir="ltr">
              {cap.leg
                ? t("flow.capability.saved", {
                    minutes: result.input.minutesPerLeg[cap.leg],
                  })
                : t("flow.capability.warmupSaved", {
                    minutes: WARMUP_MINUTES_PER_ACCOUNT,
                  })}
            </span>
          </li>
        ))}
      </ul>
      <p className="nums mt-3 text-body-sm text-[var(--loud-muted)]">
        {t("flow.filming", {
          minutes: result.minutesPerVideoWithRipple,
          warmup: WARMUP_MINUTES_PER_ACCOUNT,
        })}
      </p>

      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="border border-[var(--loud-hairline)] px-4 py-4">
          <p className="nums text-heading-2 leading-none text-[var(--loud-text)]">
            {formatHours(result.hoursSavedPerMonth)}
          </p>
          <p className="mt-1.5 text-body-sm text-[var(--loud-muted)]">
            {t("flow.stat.hoursBack")}
          </p>
        </div>
        <div className="border border-[var(--loud-hairline)] px-4 py-4">
          <p className="nums text-heading-2 leading-none text-[var(--loud-text)]">
            {result.extraVideosPerMonth}
          </p>
          {/* Labelled as CAPACITY, not income: whether they can post them is
              the plan's business, and that is the block below. */}
          <p className="mt-1.5 text-body-sm text-[var(--loud-muted)]">
            {t("flow.stat.moreVideos")}
          </p>
        </div>
      </div>

      {/*
        ═══ WHAT PRO AND MAX SAVE, SIDE BY SIDE ══════════════════════════════
        Owner, 2026-09-01, two instructions on one line: *"list pro and max"*
        and *"savings"*. What stood here named ONE computed plan and framed its
        figure as a loss ("you're leaving on the table"). Both tiers are listed
        now and the frame is what the plan SAVES.

        ⛔ NO NUMBER MOVED. `hoursSavedPerMonth` and `extraMonthlyEarnings` are
        the same fields the old line read; only the sentence around them, and
        the number of plans shown, changed.

        ⚠️ AND THE TIE IS STATED, NOT HIDDEN. Owner, same day: *"also how is pro
        and max the same earnings"*. They ARE the same for most visitors, and it
        is not a bug: `PLAN_AUTOMATED_LEGS` gives PRO and MAX the identical
        legs, so the only thing MAX buys is posting capacity, which cannot bind
        until the visitor posts more than PRO's cap a day. Inventing a
        difference on a pricing page would be worse than the tie, so the page
        says WHY they tie and where they stop tying. The threshold is read from
        `PLAN_LIMITS`, so the sentence cannot go stale.

        ⚠️ STILL NO PRICE ON THIS SCREEN. Naming a tier is not naming its cost,
        and a test asserts the reveal is price-free.
      */}
      {planRows.some((row) => row.projection.extraMonthlyEarnings > 0) ? (
        <div className="mt-6 border-t border-[var(--loud-hairline)] pt-6">
          <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
            {t("flow.reveal.savingsHeading")}
          </p>
          <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {planRows.map(({ plan, projection: p }) => (
              <div
                key={plan}
                data-savings-plan={plan}
                className="border border-[var(--loud-hairline)] px-4 py-4"
              >
                <dt className="text-body font-bold text-[var(--loud-text)]">
                  {TIER_NAME[plan]}
                </dt>
                {/* ⛔ NOT --color-success, for two reasons that agree: it
                    measures 2.92:1 on --loud in Day (fails AA), and
                    app/globals.css states the rule outright — "--color-success
                    must never be used to say money". This is money. */}
                <dd className="nums mt-1.5 text-body text-[var(--loud-link)]">
                  {t("flow.reveal.savingsRow", {
                    hours: formatHours(p.hoursSavedPerMonth),
                    amount: formatMoney(p.extraMonthlyEarnings),
                  })}
                </dd>
                {p.warmupAccounts > 0 ? (
                  <dd className="nums mt-1.5 text-body-sm text-[var(--loud-muted)]">
                    {t("flow.reveal.savingsWarmup", {
                      minutes: p.warmupMinutesSaved,
                    })}
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>
          {tied ? (
            <p className="nums mt-3 text-body-sm text-[var(--loud-muted)]">
              {t("flow.reveal.savingsTie", {
                posts: PLAN_LIMITS.pro.postsPerDay,
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* THE RECOMMENDATION, AFTER THE BREAKDOWN. Owner, 2026-09-04, holding
          a capture of the block above (minutes saved, the chips, the hours
          back, what each plan saves): *"Put this information above the
          pricing cards."* So the reveal reads: the two figures, then what
          Ripple takes off each video and what that is worth on each plan,
          then which plan fits, then the cards. The with-Ripple figure still
          leads the screen, as ruled earlier. */}
      <PlanRecommendation t={t} needs={needs} />

    </div>
  );
}

/**
 * ═══ THE PLAN RECOMMENDER, ON SCREEN ═══════════════════════════════════════
 *
 * Owner: *"based on all this information on the form, obviously choose,
 * suggest, recommend a plan for them. They saw how many credits they need, how
 * many campaigns they need, how many videos they need to get done."*
 *
 * ⚠️ IT SHOWS THE WORKING, NOT A VERDICT. A bare "we recommend Pro" is an
 * assertion the reader has to take on faith on a page that is asking for their
 * card. So the month they described is restated as four facts, and each tier is
 * printed against those same four facts with a tick or a cross. A reader can
 * see WHY it is Pro and not Lite without being told.
 *
 * ⛔ EVERY NUMBER COMES FROM `recommendPlan`. No arithmetic in this JSX and no
 * rate or limit typed here — `recommend.ts` reads them all from the modules the
 * ledger and the publisher read, and a guard test asserts it has no literals.
 *
 * ⛔ STILL NO PRICE ON THIS SCREEN, and the top-up is named by its SIZE.
 * `CreditPack` deliberately carries no amount (lib/credits/packs.ts: the money
 * lives in Stripe, and a second copy would drift from what the customer is
 * actually charged), so a dollar figure is not available here at all — and the
 * reveal being price-free is a test in this file's suite, not a preference.
 */
function PlanRecommendation({
  t,
  needs,
}: {
  t: Translator<"landing">;
  needs: PlanNeeds;
}) {
  const rec = useMemo(() => recommendPlan(needs), [needs]);
  const pick = rec.tiers.find((row) => row.tier === rec.recommended);
  // Nothing to recommend from: they asked for no posting, no editing, no
  // boosting and no deals. Saying "we recommend Lite" to that is noise.
  if (!pick || (needs.posted === 0 && needs.deals === 0)) return null;

  const cap = (value: number) =>
    Number.isFinite(value) ? String(value) : t("flow.plan.unlimited");

  return (
    <section
      data-flow-recommendation=""
      className="mt-8 border-t border-[var(--loud-hairline)] pt-8"
      aria-label={t("flow.plan.heading")}
    >
      <p className="font-mono text-micro font-semibold uppercase tracking-[0.18em] text-[var(--loud-muted)]">
        {t("flow.plan.heading")}
      </p>
      <p
        data-flow-pick=""
        className="mt-3 font-bold leading-[0.9] tracking-[-0.02em] text-[clamp(2.25rem,5vw,4rem)] text-[var(--loud-text)]"
      >
        {t("flow.plan.pick", { plan: TIER_NAME[rec.recommended] })}
      </p>

      {/* ⛳ WHY THAT TIER, IN ONE SENTENCE. Owner, 2026-09-04: *"How this app
          works is that it scales UGC creators. Let's say they're making 5
          videos a day, Ripple will help them make 10 videos, 20 videos a day,
          so it should never recommend the light plan."* The plan is sized for
          the month Ripple gets them to, so the screen says so out loud rather
          than leaving the reader to wonder why a five-a-day answer is not a
          five-a-day plan. Every number comes from `recommendPlan`.
          ⚠️ HIDDEN AT ZERO. "Ripple gets you to 0 to 0" is the arithmetic
          talking, not English — the same reason the chips have zero keys. */}
      {rec.postsPerDay > 0 ? (
        <p
          data-flow-scale=""
          className="nums mt-3 max-w-[52ch] text-body text-[var(--loud-muted)]"
          dir="ltr"
        >
          {t("flow.plan.scale", {
            perDay: rec.postsPerDay,
            low: rec.growthFloorPerDay,
            high: rec.growthCeilingPerDay,
            plan: TIER_NAME[rec.recommended],
          })}
        </p>
      ) : null}

      {/* THE MONTH THEY DESCRIBED, restated so the verdict is checkable.
          ⚠️ IN SENTENCES A FIRST-TIMER GETS. Owner, 2026-09-03: *"Make this
          breakdown easier to understand for someone who doesn't even know
          what a boosted deal is."* The numbers are unchanged; the words
          around them say what each one is, and the boosted line carries the
          info icon he asked for (`BoostedTip`). */}
      <ul className="nums mt-5 flex flex-wrap gap-2" dir="ltr">
        {[
          {
            key: "posts",
            line: t("flow.plan.needPosts", {
              posts: rec.needs.posted,
              perDay: rec.postsPerDay,
            }),
          },
          // ⚠️ ZERO IS A SENTENCE, NOT A COUNT. "0 of them edited for you" and
          // "About 0 credits a month" were the chips the owner could not read
          // (2026-09-04, on this screen: *"0 boosted, on 0 of your deals"*).
          // Each zero case has its own key; there is no plural engine here.
          {
            key: "edits",
            line:
              rec.needs.edited === 0
                ? t("flow.plan.needEditsNone")
                : t("flow.plan.needEdits", { edits: rec.needs.edited }),
          },
          {
            key: "boosted",
            line:
              rec.needs.boosted === 0
                ? t("flow.plan.needBoostedNone")
                : t("flow.plan.needBoosted", {
                    boosted: rec.needs.boosted,
                    deals: rec.boostedDeals,
                  }),
            tip: true,
          },
          {
            key: "deals",
            line: t("flow.plan.needDeals", { deals: rec.needs.deals }),
          },
          {
            key: "credits",
            line:
              pick.creditsNeeded === 0
                ? t("flow.plan.needCreditsNone")
                : t("flow.plan.needCredits", { credits: pick.creditsNeeded }),
          },
        ].map(({ key, line, tip }) => (
          <li
            key={key}
            className="inline-flex items-center gap-1.5 border border-[var(--loud-hairline)] px-2.5 py-1.5 text-body-sm text-[var(--loud-muted)]"
          >
            {line}
            {tip ? <BoostedTip t={t} /> : null}
          </li>
        ))}
      </ul>

      {/* EACH TIER AGAINST THOSE SAME FACTS. This is the WORKING — does each
          plan cover the month just described — and it stays on the landing
          too; the plan cards (`plans`, rendered at the END of the reveal) are
          the OFFER: prices, what you get, what you don't, a button. */}
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {rec.tiers.map((row) => (
          <TierColumn
            key={row.tier}
            t={t}
            row={row}
            cap={cap}
            recommended={row.tier === rec.recommended}
          />
        ))}
      </div>

      {rec.shortfall > 0 && rec.topUp ? (
        <p className="nums mt-4 text-body text-[var(--loud-link)]" dir="ltr">
          {t("flow.plan.topUp", {
            pack: rec.topUp.name,
            credits: rec.topUp.credits,
            short: rec.shortfall,
          })}
        </p>
      ) : null}

      <p className="nums mt-3 max-w-[62ch] text-body-sm text-[var(--loud-muted)]">
        {t("flow.plan.assumption", { platforms: rec.platforms })}
      </p>
    </section>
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

/** One tier, printed against the month the visitor described. */
function TierColumn({
  t,
  row,
  cap,
  recommended,
}: {
  t: Translator<"landing">;
  row: TierFit;
  cap: (value: number) => string;
  recommended: boolean;
}) {
  /*
   * ⚠️ THE FOURTH SLOT IS A NAMED TIP, NOT A BOOLEAN, since 2026-09-04. It was
   * `true`/absent and meant "boosted"; the credits row now wants its own `i`
   * (owner: *"next to the credits have an i that breaks down how many videos
   * those credits will get you"*), and a second bare boolean would have made
   * which tooltip renders a question about column ORDER.
   */
  const rows: [string, string, boolean, ("boosted" | "credits")?][] = [
    [t("flow.plan.col.deals"), cap(row.dealCap), row.dealsFit],
    [t("flow.plan.col.posts"), cap(row.postCap), row.postsFit],
    [
      t("flow.plan.col.boosted"),
      row.boostedCeiling > 0 ? cap(row.boostedCeiling) : t("flow.plan.none"),
      row.boostedFit,
      "boosted",
    ],
    // ⚠️ THE VALUE IS THE PLAN FACT, THE TICK IS THE FIT. This cell used to
    // print `editingFit`, which is true for a Lite month that needs no edits
    // — so Lite read "Editing: Included". Owner, 2026-09-03: *"Editing is
    // also not included in the Lite plan. Editing is only included in the Pro
    // and Max plans."* `editingIncluded` is the tier's own truth.
    [
      t("flow.plan.col.editing"),
      row.editingIncluded ? t("flow.plan.yes") : t("flow.plan.none"),
      row.editingFit,
    ],
    /*
     * ⛔ THE `i` IS GATED ON THE TIER HOLDING CREDITS AT ALL, not on the row
     * existing. LITE is OUTSIDE the credit system (lib/credits/plans.ts) — it
     * is not a zero balance — so an icon here would open a breakdown of a
     * budget that tier can never hold. `creditsIncluded` is 0 for exactly that
     * tier, which is why the gate reads as it does.
     */
    [
      t("flow.plan.col.credits"),
      String(row.creditsIncluded),
      row.creditsFit,
      row.creditsIncluded > 0 ? "credits" : undefined,
    ],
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
      <dl className="mt-3 space-y-1.5">
        {rows.map(([label, value, ok, tip]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="inline-flex items-center gap-1.5 text-body-sm text-[var(--loud-muted)]">
              {label}
              {tip === "boosted" ? <BoostedTip t={t} /> : null}
              {tip === "credits" && row.tier !== "lite" ? (
                <CreditsTip t={t} plan={row.tier === "max" ? "MAX" : "PRO"} />
              ) : null}
            </dt>
            <dd className="nums flex items-center gap-1.5 text-body-sm text-[var(--loud-text)]" dir="ltr">
              {value}
              {/* ⚠️ NEVER COLOUR ALONE. The glyph differs (a tick or a cross)
                  and both carry a text alternative, so the pass/fail survives
                  monochrome, forced-colors and colour blindness. */}
              {ok ? (
                <Check
                  className="h-3.5 w-3.5 shrink-0 text-[var(--loud-link)]"
                  aria-label={t("flow.plan.fits")}
                />
              ) : (
                <X
                  className="h-3.5 w-3.5 shrink-0 text-[var(--loud-muted)]"
                  aria-label={t("flow.plan.doesNotFit")}
                />
              )}
            </dd>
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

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
} from "react";
import { ArrowLeft, ArrowRight, Check, RotateCcw, X } from "lucide-react";

import {
  AUTOMATED_CAPABILITIES,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  computeEarningsFlow,
  computePersonalizedPlanProjection,
  exceedsPhysicalDay,
  formatHours,
  formatMoney,
  pickBestPlanNetOfPrice,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { MONTHLY_LIST_PRICE, SOLD_TIERS } from "@/lib/pricing-display";
import type { Translator } from "@/lib/i18n/catalogue";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  FLOW_SCREENS,
  REVEAL_STEP,
  ScreenGraphic,
  TOTAL_SCREENS,
  readField,
  writeField,
} from "./flow/screens";
import { writeAnswers } from "./flow/storage";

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
const TIER_NAME: Record<(typeof SOLD_TIERS)[number], string> = {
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

export interface EarningsFlowProps {
  /**
   * Fires when the visitor reaches the reveal, with their completed answers.
   * The parent holds `completed` + the answers and hands the projection down
   * to the cards — the cards never reach into this component's state.
   */
  onComplete?: (answers: EarningsFlowInput) => void;
  /** Fires on Start over, so the parent can revert the cards' badges. */
  onReset?: () => void;
  /** Pre-fill, for a redo of stale answers. Defaults to `FLOW_DEFAULTS`. */
  initialAnswers?: EarningsFlowInput;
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
}

export function EarningsFlow({
  onComplete,
  onReset,
  initialAnswers,
  startOnReveal = false,
  prefilledNote = null,
  plansHref = "#plans",
  onExit,
}: EarningsFlowProps = {}) {
  const t = useEditorT("landing");
  const uid = useId();
  const [answers, setAnswers] = useState<EarningsFlowInput>(
    initialAnswers ?? FLOW_DEFAULTS,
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

  /* ── Focus follows the screen, and lands on the GROUP ──────────────────── */
  useEffect(() => {
    if (!navigated.current) return;
    const target = isReveal ? revealRef.current : fieldsetRefs.current[step];
    // `preventScroll` matters: without it the browser scrolls the element into
    // view, which would be this component moving the page.
    // ⚠️ WebKit does not reliably honour it, so the stage is laid out such
    // that the destination is where the screen already was. Nothing breaks if
    // Safari scrolls anyway.
    target?.focus({ preventScroll: true });
  }, [step, isReveal]);

  const goTo = useCallback((next: number) => {
    navigated.current = true;
    setStep(next);
  }, []);

  const advance = useCallback(() => {
    if (step >= REVEAL_STEP) return;
    const next = step + 1;
    goTo(next);
    if (next === REVEAL_STEP) {
      // ⚠️ localStorage IS the store for this feature (owner ruling — see
      // components/pricing/flow/storage.ts). Completion is the only moment it
      // is written, and it is stamped with the time the visitor said it.
      writeAnswers(answers);
      onComplete?.(answers);
    }
  }, [answers, goTo, onComplete, step]);

  const startOver = useCallback(() => {
    setAnswers(FLOW_DEFAULTS);
    setOthersOpen({});
    setOtherText({});
    goTo(0);
    onReset?.();
  }, [goTo, onReset]);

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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          advance();
        }}
        onKeyDown={onKeyDown}
        className="mx-auto flex w-full max-w-[1200px] flex-col px-5 md:px-10"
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
                className="h-0.5 flex-1 transition-colors duration-state ease-state"
                style={{
                  background:
                    i <= step ? "var(--loud-link)" : "var(--loud-hairline)",
                }}
              />
            ))}
          </div>
          {/*
            The exit is a REAL anchor and it is the FIRST focusable thing in
            the stage, so a keyboard visitor meets the way out before the
            questions. It unmounts nothing: scroll back up and the answers are
            where they were left.
          */}
          <a
            href={plansHref}
            onClick={goToPlans}
            aria-label={t("flow.skipAria")}
            className="inline-flex shrink-0 items-center gap-1.5 px-2 py-2 text-control text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-[var(--loud-text)]"
          >
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{t("flow.skip")}</span>
          </a>
        </div>

        {/* ── The body ──────────────────────────────────────────────────── */}
        <div className="flex flex-1 items-center py-8">
          <div className="grid w-full grid-cols-1 items-center gap-10 md:grid-cols-12">
            <div className={isReveal ? "md:col-span-12" : "md:col-span-7"}>
              {prefilledNote && !isReveal ? (
                <p className="nums mb-5 font-mono text-micro uppercase text-[var(--loud-muted)]">
                  {prefilledNote}
                </p>
              ) : null}

              {FLOW_SCREENS.map((s, i) => {
                const active = !isReveal && i === step;
                const value = readField(answers, s.field);
                const otherOpen = othersOpen[s.id] ?? !s.chips.includes(value);
                const question = t(s.questionKey);
                return (
                  <fieldset
                    key={s.id}
                    ref={(el) => {
                      fieldsetRefs.current[i] = el;
                    }}
                    hidden={!active}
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
                    data-active={active ? "true" : "false"}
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
                    <legend className="text-3xl font-bold leading-tight tracking-tight text-[var(--loud-text)] [text-wrap:balance] md:text-5xl">
                      {s.inTimeChapter ? (
                        <span className="mb-3 block font-mono text-micro font-normal uppercase tracking-normal text-[var(--loud-muted)]">
                          {t("flow.question.time")}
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
                                setAnswers((a) => writeField(a, s.field, chip));
                              }}
                            />
                            <span className="nums" dir="ltr">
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

                    {otherOpen ? (
                      <div className="mt-5 flex max-w-[16rem] items-center gap-2">
                        <label
                          htmlFor={`${uid}-${s.id}-other`}
                          className="text-control text-[var(--loud-muted)]"
                        >
                          {/* i18n-exempt: a bare `$` is the same glyph in every
                              language this page ships, and the field it marks
                              holds the visitor's OWN number. */}
                          {s.prefix ?? t("flow.otherLabel")}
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
                              setAnswers((a) => writeField(a, s.field, parsed));
                            }
                          }}
                          onBlur={() => {
                            // Echo the CLAMPED value, so the visitor sees what
                            // was actually used. A pasted `1e9` cannot produce
                            // a headline.
                            const clamped = readField(
                              computeEarningsFlow(answers).input,
                              s.field,
                            );
                            setAnswers((a) => writeField(a, s.field, clamped));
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
                  result={result}
                  revealRef={revealRef}
                />
              ) : null}
            </div>

            {/*
              The graphic. Decoration, never the only carrier of information,
              and gone the moment the on-screen keyboard is up — `--kb-inset`
              is the real signal for that, not a `min-height` media query,
              which never fires with a keyboard open.
            */}
            {!isReveal && keyboardInset === 0 ? (
              <div className="hidden md:col-span-5 md:flex md:justify-center">
                <ScreenGraphic
                  screen={screen}
                  value={readField(answers, screen.field)}
                  payLabel={formatMoney(answers.basePayPerVideo)}
                  filmLabel={t("flow.graphic.filmStays")}
                />
              </div>
            ) : null}
          </div>
        </div>

        {/* ── Back / Next. STICKY, not fixed: fixed elements and the iOS
            keyboard are a known fight. ─────────────────────────────────── */}
        <div
          className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--loud-hairline)] bg-[var(--loud)] py-4"
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
        >
          {/* ⚠️ `type="button"`. A bare <button> in a <form> defaults to
              `type="submit"`, so Enter on BACK would advance the flow. */}
          <button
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
  result,
  revealRef,
}: {
  t: Translator<"landing">;
  answers: EarningsFlowInput;
  result: ReturnType<typeof computeEarningsFlow>;
  revealRef: React.RefObject<HTMLDivElement | null>;
}) {
  const best = pickBestPlanNetOfPrice(answers, SOLD_TIERS, MONTHLY_LIST_PRICE);
  const projection = computePersonalizedPlanProjection(answers, best.plan);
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
      <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
        {t("flow.reveal.eyebrow")}
      </p>
      <p className="nums mt-3 text-5xl font-extrabold leading-none tracking-tight text-[var(--loud-text)] md:text-6xl">
        <CountUp value={result.monthlyBasePay} />
      </p>

      {/*
        ⚠️ THE IMPOSSIBLE DAY. `INPUT_LIMITS` legally permits 50 videos a day at
        45 minutes each, which is a 37.5-HOUR day, and every leg at 480 gives a
        1,600-hour one. The owner ruled the cap is POSTING and not an 8-hour
        day, so the ARITHMETIC stands and the money is still computed and shown.
        What must not happen is the page asserting that day as a fact about
        them, so above 1,440 minutes the hours CLAIM is withheld and the visitor
        is asked to check their minutes. Nothing is silently rewritten and their
        answers are left exactly as given.
      */}
      <p className="nums mt-3 text-body text-[var(--loud-muted)]">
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
              className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
              aria-hidden="true"
            />
            {capabilityLabel(cap.leg)}
            <span className="nums" dir="ltr">
              {cap.leg
                ? t("flow.capability.saved", {
                    minutes: result.input.minutesPerLeg[cap.leg],
                  })
                : t("flow.capability.included")}
            </span>
          </li>
        ))}
      </ul>
      <p className="nums mt-3 text-body-sm text-[var(--loud-muted)]">
        {t("flow.filming", { minutes: result.minutesPerVideoWithRipple })}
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

      {projection.extraMonthlyEarnings > 0 ? (
        <p className="nums mt-6 text-body text-[var(--color-success)]">
          {t("flow.reveal.push", {
            plan: TIER_NAME[best.plan],
            amount: formatMoney(projection.extraMonthlyEarnings),
          })}
        </p>
      ) : null}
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

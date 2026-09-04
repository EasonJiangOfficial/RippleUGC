"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
// (removed: the "How we stack up" competitor comparison section — owner
// request 2026-07-24, LANDING PAGE ONLY. components/CompetitorComparisonTable
// stays in the tree and is still imported/rendered by app/pricing/page.tsx;
// do not delete it.)
import { HeroRivers } from "@/components/landing/HeroRivers";
import { StatementWaves } from "@/components/landing/StatementWaves";
import { WordStack } from "@/components/landing/WordStack";
import BrandRibbon from "@/components/landing/BrandRibbon";
import dynamic from "next/dynamic";
// ⚠️ `SECTION_OVERLAP` IS IMPORTED, NOT RETYPED. It is the one frame height
// every pinned hand-off on this page is built on, and the FeatureCards mount
// below reads the same constant so the checker's exit and the cards' entrance
// cannot drift apart — see the long note at that mount.
import CheckerFlip from "@/components/landing/CheckerFlip";
import FeatureCards from "@/components/landing/FeatureCards";
import HallOfFame from "@/components/landing/HallOfFame";
import { SmoothScroll } from "@/components/landing/SmoothScroll";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, Zap, Rocket, Check, X, ArrowUp, Star } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { PRICING, computePlanEarnings, vidsForPrice, formatPrice, ANNUAL_DISCOUNT_PERCENT_MAX } from "@/lib/pricing-display";
// The plan prose moved into the `landing` namespace (the `plan.*` / `trial.*`
// fragment). These helpers read it through the SAME `t`, so there is still one
// shared source per tier and no per-card literal can come back.
import { planTagline, planIncludedDelta, planInheritLine, planNotIncluded, TRIAL_VARS } from "@/lib/i18n/en/landing/pricing";
import { BoostedTip, EarningsFlow, NAV_HEIGHT_PX } from "@/components/pricing/EarningsFlow";
import { recommendPlan, type PlanNeeds } from "@/components/pricing/flow/recommend";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import {
  computePersonalizedPlanProjection,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { isStale, readAnswers } from "@/components/pricing/flow/storage";
import {
  EditorDirection,
  EditorLocaleProvider,
  useEditorT,
} from "@/lib/i18n/useEditorLocale";

// three.js touches `window` on import paths; keep it out of the server bundle.
const Phone3D = dynamic(() => import("@/components/landing/Phone3D"), { ssr: false });

/* ─── Animation helpers ─────────────────────────────────────────── */
const fadeUp = {
  hidden: { opacity: 0, y: 30 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.25, 0.4, 0.25, 1] as [number, number, number, number] } },
} as const;
const stagger = {
  visible: { transition: { staggerChildren: 0.12 } },
};

/* ─── The hero lives in components/landing/HeroRivers.tsx now ──────
 * Owner, 2026-09-03: *"get rid of this entirely it's ass redo the hero
 * section to my description"*. What used to sit here — the status pill,
 * the morphing accent word, the two-line headline, the glow-follow CTA,
 * the 70-particle social-icon field and the never-mounted 3D tilt
 * `HeroImage` — is deleted, not commented out. Its `hero.*` catalogue
 * keys went with it (see lib/i18n/en/landing/page.ts).
 */

/* ─── The page-scaffolding helpers went with the sections that used them ──
 * Deleted 2026-09-03 alongside the sections below (see the ledger inside
 * `LandingPageBody`): `AnimatedCounter`, `MagneticButton`, `ScrollDrawLine`,
 * `ParallaxLayer`, `TIMELINE_STEPS` / `TIMELINE_STEP_KEYS` / `ScrollTimeline`,
 * `FeatureCarousel`, `ScrollRevealChart`, `brandLogos`, `ImgPlaceholder` and
 * `FeatureImg`. Every one was private to this file and had no caller left;
 * each was grepped across app/, components/, lib/ and __tests__/ first.
 *
 * ⚠️ `components/landing/InteractiveDemo.tsx` is NOT part of this removal.
 * It was already unmounted before today — the reference below is a stale
 * comment, not a call site — so it is a pre-existing orphan, and deleting it
 * (plus its `demo.*` catalogue fragment in five locales) is its own decision,
 * not a side effect of this one.
 */

/* ════════════════════════════════════════════════════════════════════
   LANDING PAGE
   ════════════════════════════════════════════════════════════════════ */
/**
 * THE LANDING PAGE, IN THE READER'S LANGUAGE.
 *
 * Owner, 2026-08-31: *"also have it on the landing page nav bar too to
 * translate the landing page"*. This is the SAME mechanism the editor
 * workspace uses — one provider, one catalogue, one `useEditorT` — mounted a
 * third time. Nothing about a second i18n system exists.
 *
 * ⚠️ THE SELECTOR IS GONE FROM THIS PAGE; THE PROVIDER IS NOT, AND THAT IS
 * NOT AN OVERSIGHT. Owner, 2026-09-01: *"I wante the language selector more on
 * the editing page not on the main landing page"*, then *"move it over"*. The
 * CONTROL moved to `/editing`. What stays is this provider, because:
 *
 *   · `LandingPageBody` and the two components it mounts (`EarningsFlow`,
 *     `PlanEarningsBadge`) both call `useEditorT`. Without the
 *     provider every one of them silently falls back to English, and the four
 *     landing catalogues that were written on 2026-08-31 become dead files.
 *   · `EditorDirection` is what makes an Urdu reader's landing page read right
 *     to left, and it is the ONLY direction mechanism.
 *   · The store is `localStorage["ripple.editor.locale"]`, shared with
 *     `/editing` and `/become-editor`. So somebody who picks Urdu on the
 *     editing page still lands on an Urdu marketing page. Removing the
 *     provider would have thrown that away to delete four lines.
 *
 * ⚠️ `persist={false}` IS MANDATORY HERE, AND IT IS NOT A PREFERENCE.
 * A visitor to the marketing site has no account, and `/api/editor/locale`
 * sits behind the editor gate in middleware.ts: a GET would 403 and a PATCH
 * would 403-then-ROLL-BACK, so the selector would visibly snap back to English
 * the moment anyone used it. With the flag off, `localStorage` under
 * `ripple.editor.locale` IS the store — the SAME key `/become-editor` writes,
 * so somebody who picks Urdu on this page is still reading Urdu when they open
 * the application form, and still in Urdu on their first workspace load (until
 * the database, which then has a row, wins).
 *
 * `EditorDirection` puts `dir`, `lang` and the `locale-ur` Nastaliq class on
 * `<html>` while this page is mounted, and restores them on unmount. It is the
 * ONE direction mechanism; do not add a second.
 */
export default function LandingPage() {
  return (
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <LandingPageBody />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}

/**
 * ═══ THE NAV IS ONE PLATE, ALL THE WAY DOWN ═════════════════════════════════
 *
 * Owner, 2026-09-03: *"the nav bar should be remaining one color throughout
 * the whole scroll not change different colors"*.
 *
 * ⬅️ WHAT THIS REPLACED, TWICE OVER. The nav has had two switching schemes and
 * both are deleted:
 *
 *   1. `window.scrollY > 20` → `bg-white/80 backdrop-blur-xl`. Past 20px it
 *      became an 80% white blur and stayed that way for the rest of the page,
 *      which over International Klein Blue composites to PERIWINKLE — a third
 *      ground, forbidden by DESIGN.md § Colour, across half the page's scroll
 *      length, with grey links on it at 3.25:1.
 *   2. A `SECTION_GROUNDS` table plus a scroll handler that measured each
 *      section's paint boundary and swapped the nav between transparent-with-
 *      white-ink over blue and opaque-white-with-dark-ink over white. It fixed
 *      the periwinkle and the contrast, and it was still a nav that changed
 *      colour as you scrolled.
 *
 * The owner's answer removes the question rather than answering it better, and
 * it is the right call: a nav that repaints is a nav the eye keeps re-reading.
 * One solid WHITE plate with dark ink and the black logo, from the first pixel
 * to the last — no scroll listener, no measurement, no state, and nothing to
 * get wrong at a boundary. Over the hero's dark water and over the blue
 * sections the white bar simply sits on top; that is the ruling, and it is
 * also the only one of the two constants that is readable over BOTH grounds
 * without changing (an opaque plate owes nothing to what is behind it).
 *
 * ⚠️ SO THERE IS NO NAV STATE IN THIS COMPONENT AT ALL, and that is the
 * property worth keeping: `app/__tests__/landing-nav-one-plate.test.ts` fails
 * if a scroll listener, a ground table or a conditional plate class comes
 * back. Contrast is fixed and measured on the one plate it now has:
 * `--landing-ink-muted` links at 5.55:1, the logo and the filled CTA at
 * 15.1:1 — every state, at every scroll position, because there is only one.
 */

function LandingPageBody() {
  const t = useEditorT("landing");
  // Prevent scroll-in animations from firing during initial hydration
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    setMounted(true);
    setIsMobile(window.innerWidth < 768);
  }, []);
  // The nav is transparent over the hero and a white plate everywhere else
  // (owner, 2026-09-03: "at the top it should be transparent nav bar", after
  // "the nav bar should be remaining one color throughout the whole scroll").
  // Two states, decided by whether the hero is still under the bar — an
  // IntersectionObserver on the hero, written straight onto the element as
  // `data-at-top`, so there is no React state, no scroll listener and no
  // conditional className. CSS owns every visual consequence.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const hero = document.querySelector("[data-landing-hero]");
    if (!nav || !hero) return;
    const io = new IntersectionObserver(
      ([e]) => nav.setAttribute("data-at-top", e.isIntersecting ? "true" : "false"),
      { rootMargin: "-12px 0px 0px 0px", threshold: 0 }, // the pill's top edge
    );
    io.observe(hero);
    return () => io.disconnect();
  }, []);
  const [yearly, setYearly] = useState(true);
  /**
   * THE VISITOR'S OWN ANSWERS, once they finish the typeform — `null` until
   * then, and `null` again after Start over.
   *
   * ⚠️ THE STATE LIVES HERE, NOT INSIDE `<EarningsFlow />`. The cards are in
   * this file and the flow is a component; without a contract between them the
   * cards would have to reach into the flow's internals. The flow exposes
   * `onComplete(answers)` / `onReset()` and this holds the result, which is the
   * whole of the coupling.
   *
   * Restored from `localStorage` after mount, never during the first client
   * render — reading storage during render is a hydration mismatch. The
   * visible consequence is one frame of the generic badges before the
   * personalised ones appear, which is accepted.
   */
  const [flowAnswers, setFlowAnswers] = useState<EarningsFlowInput | null>(null);
  /**
   * The plan half of the answers, kept beside the earnings half so the card
   * the recommender picks can wear "Recommended for you" — the reveal names
   * the tier in words, and the cards sit right under it now (owner,
   * 2026-09-03: *"combine it with the previous type form and screen section"*).
   */
  const [flowNeeds, setFlowNeeds] = useState<PlanNeeds | null>(null);
  const recommendedTier = flowNeeds ? recommendPlan(flowNeeds).recommended : null;
  /**
   * ═══ THE FORM AND THE CARDS ARE ONE SECTION, SO THEY BOOT TOGETHER ══════
   *
   * ⚠️ THIS IS THE DEFECT THE OWNER REPORTED A THIRD TIME (2026-09-03):
   * *"When I scroll down from the type form on the landing page, I see the
   * cards. I see the pricing cards. That should not be happening. I should
   * only see it after the form has been done."*
   *
   * The gate below (`flowAnswers ? cards : the locked band`) was never broken.
   * What was broken is that a RETURNING visitor with fresh saved answers had
   * `flowAnswers` restored from `localStorage` on mount — which correctly
   * unlocked the cards — while `<EarningsFlow />` was mounted with no props at
   * all and so opened on QUESTION ONE. So the screen showed an unanswered
   * form with a fully priced set of cards under it: the two halves of one
   * section disagreeing about whether the form was done.
   *
   * `undefined` here means "we have not read storage yet". The flow does not
   * mount until we have, because `initialAnswers` / `startOnReveal` are read
   * ONCE at its mount; setting them later would leave it on question one.
   * The section is far below the fold, so the one frame costs nothing visible.
   */
  const [flowBoot, setFlowBoot] = useState<
    | { answers: EarningsFlowInput; needs: PlanNeeds; startOnReveal: true }
    | { startOnReveal: false }
    | undefined
  >(undefined);
  useEffect(() => {
    const saved = readAnswers();
    // ⚠️ STALE ANSWERS ARE NOT SHOWN AS CURRENT. Over 90 days old and the
    // badges stay generic until the visitor re-runs the flow, rather than
    // presenting a projection from a job they may no longer have — so a stale
    // set boots the form at question one and keeps the cards locked, which is
    // the same state a first-time visitor gets.
    if (saved && !isStale(saved.answeredAt)) {
      setFlowAnswers(saved.answers);
      setFlowNeeds(saved.needs);
      // ⚠️ BOTH HALVES. Until 2026-09-04 only `answers` was handed back, so a
      // returning visitor's reveal recomputed the plan from NEED_DEFAULTS and
      // could name a different tier than the one they were shown — "Lite is
      // the one." over a month that had asked for editing.
      setFlowBoot({ answers: saved.answers, needs: saved.needs, startOnReveal: true });
      return;
    }
    setFlowBoot({ startOnReveal: false });
  }, []);
  const [showContact, setShowContact] = useState(false);
  // Earning-potential headline uses the Max plan (highest capacity).
  const maxEarnings = computePlanEarnings("max");
  const [contactForm, setContactForm] = useState({ name: "", email: "", company: "", message: "" });
  const [contactStatus, setContactStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");

  // ⛔ NO NAV SCROLL STATE. See the note above `LandingPageBody`: the plate is
  // one colour for the whole page, so there is nothing to listen to and
  // nothing to measure. What was here — a `SECTION_GROUNDS` table, an
  // `offsetTop` sweep that added back each pinned section's one-viewport
  // overlap, a rAF-throttled scroll handler and a `ResizeObserver` — is all
  // deleted, not disabled.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // JSON-LD structured data lives in app/layout.tsx (the SoftwareApplication
  // schema is site-wide, and it carries the CSP nonce there). Keeping a second
  // copy here would duplicate the entity and — with the strict CSP — would need
  // its own nonce, which a client component cannot read.

  return (
    /* ═══ THE LANDING IS LIGHT-ONLY, AND IT IS NOW LIGHT WITHOUT JAVASCRIPT ══
     *
     * ⬅️ THIS REPLACES A `localStorage` WRITE IN AN EFFECT. The old code read
     * the saved theme, called `setTheme("light")` after mount, and restored the
     * previous value on unmount — so a dark-mode visitor got a FLASH of the
     * dark landing page on every load (the window between first paint and the
     * effect), and the page mutated a global preference as a side effect of
     * being visited.
     *
     * The DECISION is unchanged — the landing is light-only, because its two
     * grounds are white and Klein blue and there is no dark counterpart to
     * either. Only the mechanism changed. `.light` is the full light token
     * block in app/globals.css (`:root, .light { … }`), and custom properties
     * inherit, so re-declaring it here re-grounds this subtree no matter what
     * `<html>` carries. It also sets `color-scheme: light`, which is what
     * tells the browser's OWN chrome — scrollbars, form-control internals,
     * the default focus ring — which theme it belongs to.
     *
     * ⚠️ NOTHING OUTSIDE THIS TREE IS TOUCHED, which is the other half of the
     * fix: a visitor who keeps the app in dark mode still has it in dark mode
     * after visiting the marketing page. */
    <div className="light min-h-screen bg-white text-[var(--landing-ink)]">
      {/* ── Ease scrolling, for the whole page ─────────────────────
          Owner, 2026-09-03: *"Also implement ease scrolling on the site"*.
          Renders nothing; mounts Lenis and tears it down on unmount. Skipped
          entirely under `prefers-reduced-motion`. Read the docblock in
          SmoothScroll.tsx before touching the page's scroll-snap rule: the
          two are deliberately arranged to take turns rather than overlap. */}
      <SmoothScroll />

      {/* ── SECTION 1: Nav (scroll-aware) ────────────────────────── */}
      {/* ⛔ NO BORDER AND NO SHADOW, IN EITHER STATE (E2). The old nav wore a
          `border-b border-gray-200 shadow-sm` the moment it plated. Over the
          artwork a hairline draws a line ACROSS the picture, and a drop shadow
          under a marketing nav is the SaaS-header default this page is
          deliberately not. The white plate is opaque, so what separates it
          from the content is the same thing that separates every other pair of
          bands on this page: the colour change.

          The plate and the ink both live in `[data-nav-ground]` in
          app/globals.css — see the long note there. Nothing about the nav's
          appearance is decided in this file except WHICH ground it is over. */}
      {/* ⬅️ A PILL SINCE 2026-09-03. Owner: *"make the NAVBAR actually like a glass
          morphism translucent thing that's like a round-ish shape, like a big
          round glass morphism pill"*. That reverses the one-plate / no-blur
          rulings above: the bar is now a floating, centred, fully rounded
          glass pill 12px off the top edge, the page's content width at most,
          `--nav-height` (56px) tall so every pinned section's maths is
          untouched. What it is made of — the frost, the hairline, the shadow,
          the two tints — lives in `.landing-nav` in app/globals.css. */}
      <nav ref={navRef} data-at-top="true" className="landing-nav fixed top-3 inset-x-0 z-50 mx-auto flex h-14 w-[calc(100%-2*var(--landing-gutter))] max-w-[var(--landing-max)] items-center justify-between gap-4 rounded-full ps-5 pe-3 md:ps-6 md:pe-3">
        {/* Both logos are in the DOM; `.landing-nav[data-at-top]` in
            app/globals.css shows the white one over the hero and the black
            one on the plate. No conditional markup. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {/* i18n-exempt: brand name — the product's own name is its alt text. */}
        <img src="/logo-black.webp" alt="RippleUGC logo" className="landing-nav-logo-dark h-7 w-auto" width={1353} height={341} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-white.webp" alt="" aria-hidden="true" className="landing-nav-logo-light h-7 w-auto" width={1353} height={341} />

        <div className="flex items-center gap-1">
          {/* ⬅️ "Pricing" USED TO BE ALONE, ABSOLUTELY CENTRED (E1). A
              `left-1/2 -translate-x-1/2` group is the idiom for a RUN of
              section links — Features / How It Works / Pricing, as this once
              was. Two of the three came out with the sections they pointed at,
              and what was left was one word marooned in the middle of the bar
              with a third of the nav's width of nothing on either side of it,
              reading as a mistake rather than as a centred group.

              It joins the right-hand run, which is where the rest of the
              page's navigation already is, and the absolutely-positioned
              wrapper is deleted rather than left holding one child. */}
          <div className="hidden items-center gap-1 md:flex">
            {/* Features / How It Works came out with the sections they pointed
                at (2026-09-03). A nav link to a dead `#` anchor is worse than no
                link: it scrolls nowhere and reports success. */}
            <a href="#pricing" className="landing-nav-link px-3 py-1.5 text-control">
              {t("nav.pricing")}
            </a>
            {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore this link when the route is re-enabled.
            <Link href="/marketplace" className="landing-nav-link px-3 py-1.5 text-control">
              Marketplace
            </Link>
            */}
            {/* ⛔ NO LANGUAGE SELECTOR IN THIS NAV. Owner, 2026-09-01: *"I
                wante the language selector more on the editing page not on the
                main landing page"*, then *"move it over"*. It shipped here on
                2026-08-31 and lasted a day.

                ⚠️ THE SLOT IS NOT EMPTY — READ THE `/editors` LINK BELOW
                BEFORE ADDING ANYTHING BACK HERE.

                The reason it reads wrong here: the five locales (en/hi/tl/ur/id)
                were written for EDITORS, who are in Pakistan, India, the
                Philippines and Indonesia. A visitor reading the marketing page
                is not that audience. The control now sits on `/editing`, where
                the translated work actually happens — see the header of
                `components/creator-editing/EditingQueueView.tsx`.

                ⚠️ THE PROVIDER STAYS (see `LandingPage` below). This page and
                the three components it mounts all call `useEditorT`, and the
                language somebody chose on `/editing` or `/become-editor` is in
                the SAME `localStorage` key, so the landing still renders in
                their language. Only the CONTROL moved. */}
            {/* ═══ THE EDITORS' DOOR ═══════════════════════════════════════
                Owner, 2026-09-01: *"add an editors item in the nav bar on the
                landing page to get to the editors landing page"*.

                ⚠️ `/editors`, THE PITCH — NOT `/become-editor`, THE FORM. The
                plural path is the public front door (see the docblock in
                `app/editors/page.tsx`); the application is the step it leads
                to. Pointing the nav at the form skips the pitch, which is the
                only thing that would make somebody fill the form in. And it
                cannot be `/editor` at all: middleware confines that surface to
                accounts that already hold a seat, which no prospect does.

                ⚠️ WHY IT SITS HERE AND NOT IN THE CENTRE GROUP. Features / How
                It Works / Pricing is ONE funnel for ONE audience — the creator
                or brand who will pay. A video editor is a different person
                arriving for a different reason, and dropping their link into
                the middle of that run makes the primary path read as four
                choices instead of three. This right-hand group is already the
                "who are you and what now" group (Sign In, Get Started), so an
                audience switch belongs at its head. It is also the exact slot
                the language selector just vacated, so the nav width is known
                to hold it at every breakpoint. */}
            <Link href="/editors" className="landing-nav-link px-3 py-1.5 text-control">
              {t("nav.forEditors")}
            </Link>
            <Link href="/login" className="landing-nav-link px-3 py-1.5 text-control">
              {t("nav.signIn")}
            </Link>
            {/* ⚠️ THIS IS THE ONLY CALL TO ACTION IN THE FIRST VIEWPORT — the
                hero's own was removed by owner ruling — so it may never be the
                thing that dims. It INVERTS with the ground instead of tinting
                with it: white-on-blue over the artwork, ink-on-white over the
                white sections. Both are filled buttons, both clear 10:1, and
                neither is ever the mid-grey a colour transition would pass
                through. See `.landing-nav-cta` in app/globals.css. */}
            <Link
              href="/register"
              className="landing-nav-cta ms-2 rounded-xl px-4 py-1.5 text-control font-semibold"
            >
              {t("nav.getStarted")}
            </Link>
          </div>
          <button
            type="button"
            className="landing-nav-link p-2 md:hidden"
            onClick={() => setMobileNavOpen(prev => !prev)}
            aria-label={t("nav.toggleMenu")}
            aria-expanded={mobileNavOpen}
          >
            {mobileNavOpen ? (
              <X className="w-5 h-5" />
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24"><path d="M3 12h18M3 6h18M3 18h18" /></svg>
            )}
          </button>
        </div>
      </nav>

      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
            /* ⚠️ THE SHEET IS THE SAME GLASS AS THE PILL (2026-09-03: "a big
               round glass morphism pill"), one class, so the two cannot drift:
               `.landing-nav` gives it the frost, the hairline and the ink;
               `.landing-nav-sheet` only rounds it as a panel rather than a
               pill and sits it under the bar. It never carries `data-at-top`,
               so it is always the light glass with dark ink. */
            className="landing-nav landing-nav-sheet fixed top-[76px] inset-x-[var(--landing-gutter)] z-40 rounded-3xl md:hidden"
          >
            <div className="flex flex-col gap-1 px-[var(--landing-gutter)] py-4">
              <a href="#pricing" onClick={() => setMobileNavOpen(false)} className="landing-nav-link py-2 text-sm">{t("nav.pricing")}</a>
              {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
              <Link href="/marketplace" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Marketplace</Link>
              */}
              {/* The divider stays. It used to separate the section links
                  from the language selector; it now separates them from the
                  two account actions, which is the grouping it was always
                  really drawing. No language selector here — see the note in
                  the desktop nav above. */}
              <div className="my-2 border-t border-[var(--hairline)]" />
              {/* Same audience switch as the desktop nav, in the same place
                  relative to the account actions: below the divider, at the
                  head of the "who are you" group. See the long note there. */}
              <Link href="/editors" onClick={() => setMobileNavOpen(false)} className="landing-nav-link py-2 text-sm">{t("nav.forEditors")}</Link>
              <Link href="/login" onClick={() => setMobileNavOpen(false)} className="landing-nav-link py-2 text-sm">{t("nav.signIn")}</Link>
              <Link href="/register" onClick={() => setMobileNavOpen(false)} className="landing-nav-cta mt-1 block rounded-xl py-2.5 text-center text-sm font-semibold">{t("nav.getStarted")}</Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── SECTION 2: Hero ───────────────────────────── */}
      {/* Rivers of scraped reel thumbnails under a blue film of water, copy
          bottom-left. Everything it needs lives in the component; the landing
          page just mounts it. */}
      <HeroRivers />

      {/* ── The statement: "you handle the filming, we handle the…" ──
          Owner, 2026-09-03: *"Put a new section in between the hero and the
          second section. The background should be completely white. with
          textured waves in the background, And large text on screen"*. Plain
          flow, white ground; everything it needs lives in the component. */}
      <StatementWaves />

      {/* ── SECTION 3: the word stack ──────────────────────────────
          Owner, 2026-09-03: *"the second section on ripple after the hero, I
          want you to do this cool scrolling effect where, as you scroll, big
          words should come down and kind of stack on top of each other ... the
          words should be editing, warmup, posting, inspo, and have cool
          graphics with animations too"*, and: *"Have the words on the right
          side of the screen and then on the left should be like a Cool
          animated graphic of the thing."*

          A 400svh scroll track with one pinned stage inside it. Everything it
          needs lives in the component; the page just mounts it. It adds NO
          `scroll-snap-align`, so it never competes with the typeform stage
          below for the page's `y proximity` snap. */}
      <WordStack />

      {/* ── SECTION 4: the brand ribbon ────────────────────────────
          A white band winding across a full page of the SAME Klein blue the
          word stack floods to.

          ⛔ IT MOUNTS IMMEDIATELY AFTER `<WordStack />`, WITH NOTHING BETWEEN
          THEM, AND THAT ADJACENCY IS THE FEATURE. Owner: *"when you reach the
          bottom of the second section the blue from the right section should
          flood and cover the screen like water and thats the transition to the
          3rd section"*. The flood ends on a full-bleed `var(--landing-blue)`
          frame and this section opens on the same token, so there is no seam
          to see — no wrapper, no margin, no padding and no second blue. Put a
          section between the two, or give either one a background of its own,
          and the transition the flood exists for is gone. */}
      <BrandRibbon />
      {/* The one real 3D phone: a fixed canvas above every section, driven by
          scrollY. See components/landing/Phone3D.tsx. */}
      <Phone3D />
      {/* Blue → white: the checkerboard flip (owner, 2026-09-03). Pins on the
          pixel the ribbon unpins and ends on flat white for the pricing section. */}
      <CheckerFlip />
      {/* "Optimize Everything UGC": the minor features as glass cards that
          settle in like waves on the white frame the checkerboard leaves
          (owner, 2026-09-03).

          ⬅️ THE NEGATIVE-MARGIN WRAPPER THAT USED TO BE HERE IS GONE. It only
          ever lived in this file because `components/landing/FeatureCards.tsx`
          belonged to another agent for a round; the overlap is that section's
          own business — it decides how far up onto the checkerboard's frozen
          frame it starts, and it bounds that against the checker's exported
          track length rather than against a number retyped here. Mounting it
          is all this line does now. */}
      <FeatureCards />
      {/* The Hall of Fame: white, the creators as a particle field on the
          start side, "Made for UGC creators by a UGC creator" on the end
          side (owner, 2026-09-03). Normal flow after the cards. */}
      <HallOfFame />

      {/* ═══ EVERYTHING BETWEEN THE HERO AND PRICING WAS DELETED ═══════════
          Owner, 2026-09-03, walking down his own landing page a screenshot at
          a time: *"get rid of this section"* (the workflow strip, "You create.
          We handle the rest."), *"get rid of this too"* (Scheduling, "Schedule
          once, publish everywhere"), *"get rid of this"* (Earnings, "Track
          every dollar you earn"), *"and this"* (Dashboard, "Your command
          center at a glance"), *"and this get rid of it"* (Auto-schedule,
          "Drop videos in Drive, we handle the rest") — and then, for the rest
          of it: *"lowkey get rid of everything ... except for the new sections
          im telling you to make"*.

          WHAT THE LANDING PAGE IS NOW, in order, and nothing else:
            nav → HeroRivers → WordStack → #pricing (typeform + plans) → footer.

          Deleted here: the "Now posting" logo strip, the workflow automation
          timeline, the four solo feature sections under `#features`, the
          `#how-it-works` section, the already-commented `#ai-feedback` block,
          and (below) the final CTA. `#features` and `#how-it-works` no longer
          exist as anchors, so their nav and footer links went with them.

          ⚠️ NOT a "hidden for now" — the copy for these lives in the i18n
          catalogue's history, not in a commented-out JSX island. Restoring a
          section means restoring it from git, deliberately, not uncommenting
          six hundred lines that have silently rotted against the current
          tokens. `app/pricing/page.tsx` is a DIFFERENT page and keeps its own
          sections; this removal is landing-page-only. */}

      {/* ── Pricing ────────────────────────────────────────────────── */}
      {/* ⚠️ THE SECTION NO LONGER CARRIES THE 1200px COLUMN, AND THAT IS THE
          POINT. The typeform stage is FULL BLEED (owner: the question stage
          goes out of the column), and "full viewport" was already false
          HORIZONTALLY while the stage sat inside `w-[90vw] max-w-[1200px]`.
          The clamp moved DOWN onto the two children that still want it — the
          heading and the plans block — rather than being defeated with a
          `100vw` breakout, which would have added a horizontal scrollbar's
          width of overflow on every desktop that shows one. */}
      {/* ═══ ONE SECTION. THE FORM **IS** THE PRICING SECTION ═══════════════
          Owner, 2026-09-03, on finding two of them: *"I told you the pricing
          section and quiz section should be combined, where is there a
          separate section for pricing?"* — and on what decides which face it
          wears: *"depending on if the person has filled out the form they
          either see the form or they see the results and pricing cards"*.

          ⬅️ WHAT WAS HERE. Three stacked blocks pretending to be one section:
          a centred intro heading ("What are you actually making?") with a
          sub-line, then the typeform stage, then a SEPARATE `#plans` block
          that showed the cards if the visitor had finished and a full-width
          "And what it costs / Finish the four questions to see it / Take me to
          the questions" band if they had not. So somebody who had not answered
          scrolled past a question stage and then past a second section whose
          entire content was a button pointing back up at the first one.

          ⛔ THAT BAND IS DELETED, NOT HIDDEN, AND IT SUPERSEDES AUDIT ITEM D5.
          D5 asked for the gate to be recomposed; the owner's answer is that
          the gate should not exist, because a form that has not been filled in
          IS the "not yet" state. One slot, one predicate, two faces.

          ⚠️ THE GATE'S GUARANTEE IS UNCHANGED AND IS STILL THE POINT. Owner,
          three times, most recently on a screenshot of priced cards above an
          unanswered form: *"I already told you I shouldnt be able to see this
          unless I finish the typeform"*. `flowAnswers` is still `null` until
          `onComplete` fires, the cards are still a CONDITIONAL RENDER rather
          than `hidden`/`opacity-0` (a visually hidden card is still read
          aloud, still tab-stopped and still in the served HTML), and there is
          now no second path past the flow at all — because there is no second
          block to scroll to. What changed is that the "not finished" state is
          the form itself instead of a band advertising the form.

          ⚠️ ONE ANCHOR, AND THE NAV'S "Pricing" LINK POINTS AT IT. `#plans`
          and `#plan-questions` were two ids on two halves of one idea;
          `#pricing` is the section and is what `#plan-questions` used to be
          for, so the flow's own "see plans" affordance and the nav agree.
          `EarningsFlow`'s internal `goToPlans` moves between its OWN screens
          and is untouched.

          ⚠️ THE STAGE IS FULL BLEED and carries no column: the question screen
          goes out of the page's gutter by ruling. The cards' branch below puts
          `.landing-container` back on, because a three-up comparison wants the
          page's own axis. */}
      <section id="pricing" data-landing-anchor>
        {/* ⬅️ THE INTRO HEADING AND SUB-LINE ARE GONE. Owner, pointing at
            them: *"remove this"*. They were "What are you actually making?"
            over "Four questions about your videos, your pay and your hours. No
            sign-up, nothing to read first." — a heading announcing a form that
            is directly beneath it and announces itself, plus a sub-line
            describing the four questions to somebody about to be asked them.
            The stage starts straight on question one.

            ⚠️ THE ELEMENTS WENT, NOT ONLY THEIR TEXT — and so did the
            `.landing-container text-center` wrapper and the `stagger`/`fadeUp`
            entrance that carried them, which would otherwise have left a
            centred empty box with a margin above the stage. Their keys
            (`pricing.headingLead`, `pricing.headingAccent`,
            `pricing.flowSubhead`) are deleted from all five catalogues. */}
        {/* ⛔ NOT MOUNTED UNTIL STORAGE HAS BEEN READ. See `flowBoot`: the
            flow reads `initialAnswers` / `startOnReveal` ONCE, at mount, so a
            returning visitor whose saved answers unlock the cards must not
            first be shown question one. `undefined` means "storage not read
            yet"; the section is far below the fold, so the frame it costs is
            never seen.

            ⚠️ THIS IS THE ONE MOUNT, IN BOTH STATES. It is the form for a
            visitor who has not finished and its own reveal — the two figures,
            the delta, and "Start over" — for one who has. The cards below are
            an addition to that reveal, not a replacement for it, which is what
            *"they either see the form or they see the results and pricing
            cards"* asks for: results AND cards. */}
        {/* ⚠️ `.landing-quiz` RE-GROUNDS THE FLOW TO KLEIN BLUE (C3), and it is
            a wrapper rather than a change to `--loud` because the SAME
            component is mounted on `/pricing/decide` and in the review
            harness, where the navy plate is correct. Custom properties
            inherit, so one class re-grounds the stage, its canvas ambience and
            every label on it. It also lifts `--loud-link`, which measures
            3.90:1 on Klein blue against 6.95:1 on the navy — see the rule in
            app/globals.css. */}
        {/* ══ …AND ONLY NOW, WHAT IT COSTS — BEHIND THE FLOW, NOT MERELY
            BELOW IT (2026-09-02) ══════════════════════════════════════════

            Owner, on a screenshot of Lite/Pro/Max fully priced without having
            answered anything: *"I already told you I shouldnt be able to see
            this unless I finish the typeform"*. TWICE — the first time
            (*"what happened to doing the form first before showing cards"*)
            was answered by deleting a "Skip to pricing" button, which closed
            ONE way past the flow. SCROLLING was the other, and scrolling is
            what he found.

            ⚠️ WHY NOTHING WENT RED. The pre-reveal guard
            (components/pricing/__tests__/EarningsFlow.test.tsx, "NO PRICE,
            PLAN NAME OR PLAN COST BEFORE THE REVEAL") renders `<EarningsFlow />`
            ALONE and asserts on ITS six screens; these cards are a sibling in
            this file and were never in the tree it inspected. The page-level
            guard only compared SOURCE ORDER — flow index < cost index < card
            index — which stayed true the whole time, because the cards were
            below the flow and simply always rendered. Nothing defaulted to
            true: `flowAnswers` starts `null` and always did. It was a gap in
            what was asserted, not a broken condition.

            ⚠️ IT IS A CONDITIONAL RENDER, NOT `hidden` OR `opacity-0`. A
            visually hidden card is still read aloud, still tab-stopped and
            still in the served HTML, which would have satisfied the
            screenshot and none of the instruction.

            ⛔ THE SPACE IS NOT LEFT BLANK. The `else` branch is a full-width
            statement band naming the way in, with a real `<a href>` to the
            stage above — so keyboard and screen-reader visitors reach the
            questions and, once `onComplete` fires, the cards mount into the
            accessibility tree like any other content. Nothing here is
            `aria-hidden`.

            ⚠️ CRAWLER COST, ACCEPTED KNOWINGLY. This page is client-rendered
            and the gated branch means LANDING-PAGE HTML NO LONGER CONTAINS A
            PRICE. `/pricing` and `/pricing/decide` are separate routes that
            render their own cards and are UNTOUCHED, so prices remain
            crawlable there — but link previews of `/` lose them. Flagged, not
            traded away silently.

            ⛔ SCOPE: the landing typeform only. Do not carry this gate to
            `/pricing`. ────────────────────────────────────────────────── */}
        {/* ⚠️ NO `#plans` WRAPPER ANY MORE, AND NO SECOND ANCHOR. The cards
            were their own addressable block with their own id, their own
            `.landing-container` and their own snap point — the structure that
            made this read as a second section (*"where is there a separate
            section for pricing?"*). They are the completed state of the
            section they sit in, so they carry no identity of their own; the
            section's `#pricing` is the one anchor and the nav points at it.

            ⚠️ `scroll-snap-align` GOES WITH IT. The page is a `y proximity`
            snap container for the TYPEFORM STAGE; a second opt-in here made
            the cards compete with the stage for the same gesture, which is
            exactly the fight the word stack's docblock declines to join. */}
        <div className="landing-quiz">
        {flowBoot ? (
          <EarningsFlow
            initialAnswers={
              flowBoot.startOnReveal ? flowBoot.answers : undefined
            }
            initialNeeds={flowBoot.startOnReveal ? flowBoot.needs : undefined}
            startOnReveal={flowBoot.startOnReveal}
            /* The reveal's "See what each plan gets you" used to point at the
               deleted `#plans` block. The cards are inside the reveal now, so
               it scrolls to the first of them — the section keeps its one
               anchor (`#pricing`); the cards' own ids are what the clip lines
               already target. */
            plansHref="#plan-lite"
            onComplete={(answers, needs) => {
              setFlowAnswers(answers);
              setFlowNeeds(needs);
            }}
            onReset={() => {
              setFlowAnswers(null);
              setFlowNeeds(null);
            }}
            /* ⚠️ THE CARDS RENDER INSIDE THE REVEAL. Owner, 2026-09-03: *"Why
               does this pricing section still exist? I just want you to
               combine it with the previous type form and screen section."*
               The gate is unchanged — `flowAnswers` is null until the flow
               completes, so the cards, their prices and their names still
               appear only after the last question — but the completed state
               is now one screen: the reveal, the recommendation, and under it
               the three plans with prices and buttons. There is no second
               block below the stage any more. */
            plans={flowAnswers ? (
          /* ⚠️ THE CARDS' BRANCH CARRIES THE PAGE COLUMN, THE STAGE ABOVE IT
             DOES NOT. The typeform screen is full bleed by ruling (*"the
             question stage goes out of the column"*); a three-up plan
             comparison is ordinary page content and belongs on the page's own
             axis, which is `.landing-container` — the same gutter and
             max-width the footer and every other landing section read (D4).

             It replaces the deleted `#plans` wrapper's own column, so nothing
             about where these cards sit horizontally changed; what went is the
             second ANCHOR and the second SNAP POINT that made them read as a
             section of their own. */
          <div className="landing-container pb-[6vh] md:pb-[10vh]">
        <div className="mt-16 text-center">
          {/* ⬅️ `font-mono text-micro` (B1, C6). JetBrains Mono at 10px on
              `--text-dim` measured 3.03:1 on white — below the 4.5:1 floor for
              body text at any size, and mono was wearing a costume for
              "technical" on a line of pure marketing copy, which DESIGN.md
              § Type reserves for readouts and the craft floor bans outright.
              `.landing-eyebrow` is Inter caps at 11px (see the class — the
              pixel face was tried here and rejected at this size), and
              `--landing-ink-muted` measures 5.55:1 on the same ground. */}
          {/* ⚠️ ON THE LOUD PLATE NOW. The cards render inside the reveal
              (`plans`), i.e. on Klein blue, so the page's ink tokens
              (`--landing-ink-muted`, `text-themed-dim`) that were right on
              white are unreadable here. `--loud-*` are the audited tokens for
              this surface (see .landing-quiz in app/globals.css). */}
          <p className="landing-eyebrow text-[var(--loud-muted)]">
            {t("pricing.costEyebrow")}
          </p>
          {/* THE TWO RAILS — the same sentence /pricing and /pricing/decide
              show, sourced from lib/plan-features.ts. The cards below list
              credit allotments, and a credit number with no explanation reads
              as a posting budget. It is not one: API posting is free on every
              plan and has no credit price at all. Its docblock requires it on
              every pricing surface, and this is one. */}
          <p className="mx-auto mt-3 max-w-2xl text-sm md:text-base text-[var(--loud-muted)]">
            {t("plan.railsSummary")}
          </p>
          {/* ⬅️ THE BRIDGE LINE WAS HERE AND IS GONE (2026-09-01). It read
              "You'd post {n} a day. Here's what each plan actually gets you."
              Owner, pointing at this band: *"get rid of this sectoin since the
              teypform is covering it"*. It restated an answer the visitor had
              just given four questions above it.

              ⚠️ IT WAS NOT THE PREMISE OF THE NUMBERS, which is the only
              reason it was safe to delete. Every per-card figure is computed
              from `flowAnswers` in `computePersonalizedPlanProjection`, and
              each card DISCLOSES its own assumption inside `PlanEarningsBadge`
              (`badge.assumption` and the mandatory `badge.cap.*` sentence,
              which has no "omit" branch). So the volume is still stated
              wherever a figure rests on it — per card, next to the number,
              rather than once in a band above all three.

              ⛔ THE BILLING TOGGLE ABOVE STAYS. It is a functional control
              that rewrites every price on the page, and the typeform does not
              ask about billing period — its four questions are volume, base
              pay and minutes per leg. "The typeform is covering it" is true of
              the volume line and cannot be true of monthly/yearly. */}
        </div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mt-6 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-[var(--loud-text)]" : "text-[var(--loud-muted)]"}`}>
            {t("pricing.monthly")}
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel={t("pricing.toggleAria")}
            tone="blue"
          />
          <span className={`text-sm font-medium ${yearly ? "text-[var(--loud-text)]" : "text-[var(--loud-muted)]"}`}>
            {t("pricing.yearly")}
            {/* ⛔ NOT --color-success on the plate: 2.92:1 on --loud (see the
                reveal's own note). --loud-link is the one audited accent. */}
            <span className="ms-1.5 text-xs text-[var(--loud-link)] font-semibold">{t("pricing.saveUpTo", { percent: ANNUAL_DISCOUNT_PERCENT_MAX })}</span>
          </span>
        </div>

        {/* ⬅️ ══ THE FREE-TRIAL CARD WAS HERE AND IS GONE (2026-09-01) ═════
            Owner: *"get rid of this card and change button on max to 7 day
            free trial of max"*.

            It was a bordered START HERE block above the three cards, carrying
            the heading "Your first 5 videos, free", four numbered steps (sign
            up with no card, book a call with our partner Benson, he connects
            your accounts, he posts five videos and warms them up) and a
            "Claim your 5 free videos" button. Its keys went with it:
            `pricing.startHere`, `pricing.trialHeading`, `pricing.trialBody`,
            `pricing.trialStep1`–`4` and `pricing.trialCta`, in all five
            locales.

            ═══ ⚠️ WHAT MOVED, AND WHY NOTHING BROKE ═══════════════════════
            THE TRIAL ENTRY POINT IS NOW THE MAX BUTTON, and that is a relabel
            rather than a rewire, which is the one thing worth checking before
            trusting this comment. Both buttons already pointed at the SAME
            place: the deleted CTA was a bare `/register` and the cards are
            `/register?plan=${card.key}`. Neither is a Stripe checkout.
            `app/api/auth/register/route.ts` stamps EVERY new account
            `plan: "MAX"` + `trialEndsAt` (see `registrationDefaults`, and its
            own note that `plan` stays MAX even when the visitor clicked
            "Choose Lite"); `?plan=` is routing metadata for where to send them
            AFTER verification, never a tier grant. So "7 day free trial of
            Max" on the Max card is the literal truth about the button that was
            already there, and no card form stands between the click and the
            trial.

            ⚠️ THE BOUND IS THE CLOCK. `TRIAL_FREE_POSTS` is documented in
            lib/trial-gate.ts as a DESCRIPTION of what the credit grant buys and
            explicitly NOT a bound — publishing can never end a trial. The old
            card's heading and CTA both counted videos; the new button promises
            DAYS, which is the only thing `needsTrialDecision` enforces. That is
            why the count is absent from the new copy rather than shortened
            into it.

            ⚠️ "NO CARD REQUIRED" WAS THE CARD'S MOST LOAD-BEARING FACT and it
            did not survive by accident — it is the fine print under the Max
            button now (`pricing.trialFinePrint`, reused verbatim, plus
            `pricing.trialNoCard`). It is a promise, not a decoration: the
            register route takes no payment method.

            ⛔ WHAT DID NOT SURVIVE, AND SHOULD NOT BE RE-ADDED HERE. The
            partner-call concierge steps (Benson connecting accounts) are still
            TRUE and still enforced — `lib/creator/partner-call.ts` forces the
            booking gate before a PRO/MAX creator can publish — but they are a
            four-step story and a button is not the place for one. If they need
            a home again, that is a section, not this block returning. */}

        {/* THREE cards. LITE IS BACK (owner, 2026-08-10: *"where is the light
            plan? Light plan should be a card as well. I already told you all
            this before."*), reversing the 2026-08-04 instruction to pull it
            from acquisition. Nothing about the tier changed — it was never
            removed from lib/pricing-display.ts, lib/plan-features.ts, /pricing
            or /pricing/decide; only this page had stopped rendering it. Every
            card below is driven by the same records, so a tier cannot be
            advertised with numbers no other surface agrees with. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl mx-auto items-stretch">
          {([
            // i18n-exempt: `name` is the tier's PRODUCT NAME, the same word on
            // every surface and in every language. The badge beside it is copy,
            // so it is a catalogue key.
            { key: "lite", name: "Lite", Icon: Zap, badgeKey: null, featured: false },
            { key: "pro", name: "Pro", Icon: Sparkles, badgeKey: "pricing.badgeMostPopular", featured: true },
            { key: "max", name: "Max", Icon: Rocket, badgeKey: "pricing.badgePowerCreator", featured: false },
          ] as const).map((card) => (
            <motion.div
              key={card.key}
              initial={mounted && !isMobile ? "hidden" : false}
              whileInView="visible"
              viewport={{ once: true, amount: 0.2 }}
              variants={fadeUp}
              id={`plan-${card.key}`}
              data-landing-anchor
              className={`relative bg-[var(--surface)] p-8 flex flex-col ${card.featured ? "z-10 border-2 border-[var(--landing-blue)]" : "border border-[var(--hairline)] md:mt-6"}`}
            >
              {card.key === recommendedTier ? (
                /* The tier the reveal just named, marked on its own card so a
                   visitor reading "Lite is the one." finds Lite without
                   re-reading three columns. It replaces the static badge on
                   that card only; the other two keep theirs. */
                <div
                  data-testid="plan-recommended"
                  className="landing-eyebrow absolute -top-3.5 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap bg-[var(--landing-blue)] px-4 py-1.5 text-white" /* rtl-physical-ok: left-1/2 + -translate-x-1/2 is horizontal centring, direction-independent */
                >
                  <Star className="w-3 h-3" />
                  {t("plan.recommendedForYou")}
                </div>
              ) : card.badgeKey ? (
                <div className="landing-eyebrow absolute -top-3.5 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap bg-[var(--landing-blue)] px-4 py-1.5 text-white" /* rtl-physical-ok: left-1/2 + -translate-x-1/2 is horizontal centring, direction-independent */>
                  <card.Icon className="w-3 h-3" />
                  {t(card.badgeKey)}
                </div>
              ) : null}
              <h3 className="text-heading-2 text-themed">{card.name}</h3>
              <p className="text-sm text-themed-dim mt-2 mb-6">{planTagline(t, card.key)}</p>
              <div className="flex items-baseline">
                <span className="nums text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                  {vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly)}
                </span>
                <span className="ms-2 text-xl font-bold text-themed">
                  {t("pricing.ugcVideos")}<span className="text-sm font-medium text-themed-dim"> {t("pricing.perMonthUnit")}</span>
                </span>
              </div>
              {/* ⚠️ THAT HEADLINE IS A PRICE IN VIDEO-UNITS, NOT A CAPACITY.
                  `vidsForPrice` divides the MONTHLY PRICE by UGC_VIDEO_RATE
                  ($25) — "Pro costs about what 6 videos pay you". It is not,
                  and has never been, a cap on videos per month; the real
                  posting ceiling is `PLAN_LIMITS[tier].postsPerDay`, which the
                  bullets below print. Reading it as a cap is what makes "6 UGC
                  videos /mo" look like it contradicts 5 videos a DAY. It
                  doesn't — they are different quantities, so this line says
                  which one it is. */}
              <p className="text-sm mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                {/* The `$` is INSIDE the catalogue value next to the token, so
                    translate()'s bidi isolate keeps it before the figure in Urdu. */}
                <span className="text-themed-muted">{t("pricing.perMonth", { price: formatPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly) })}</span>
                <span className="text-themed-dim" aria-hidden="true">&middot;</span>
                {yearly ? (
                  <span className="text-[var(--color-success)]">{t("pricing.yearlyBilling", { total: PRICING[card.key].yearlyTotal.toLocaleString("en-US"), percent: PRICING[card.key].annualDiscountPercent })}</span>
                ) : (
                  <span className="text-themed-dim">{t("pricing.billedMonthly")}</span>
                )}
              </p>
              <p className="landing-eyebrow mt-1 text-[var(--landing-ink-muted)]">
                {t("pricing.priceExplainer", { count: vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly) })}
              </p>
              {/* Generic ceiling before the flow, THIS visitor's capped
                  projection after it — under a different label, so one number
                  is never silently swapped for another under the same words. */}
              <PlanEarningsBadge
                plan={card.key}
                className="mt-3"
                projection={
                  flowAnswers
                    ? computePersonalizedPlanProjection(flowAnswers, card.key)
                    : undefined
                }
              />

              {/* Both lists come from lib/pricing-display.ts. The Max card used
                  to carry a HAND-WRITTEN array beside a Pro card reading from
                  the shared record, and that asymmetry is exactly how the two
                  drifted.

                  ⚠️ THE DISABLED-FEATURE ROWS THAT LITERAL CARRIED ARE
                  PRESERVED HERE VERBATIM, because
                  app/__tests__/landing-no-ai-feedback.test.ts requires this
                  file's raw source to still contain them — that is what makes
                  re-enabling those features a revert rather than an
                  archaeology exercise. They are ABSENT from
                  `PLAN_LANDING_INCLUDED.max`, which is what renders:

                    "25 auto-warmups per day",                      (auto-warmup UI disabled)
                    "AI Video Feedback — brain-response scoring",   (AI Video Feedback UI disabled, pending re-enable)
                    "Free creator portfolio website",              (portfolio generation UI disabled, pending re-enable)
              */}
              {/* ⛳ PRO AND MAX NO LONGER RESTATE WHAT THEY INHERIT
                  (2026-09-03). Owner: *"There are too many items for Pro and
                  Max. Instead of restating everything that the previous plans
                  have, they should just say 'everything in Lite' or
                  'everything in Pro' and then whatever is different, obviously
                  list that."*

                  `planIncludedDelta` drops only the bullets the tier below
                  states WORD FOR WORD ("Google Drive batch import"). A bullet
                  whose NUMBER moved — 5 UGC Deals, 60 API posts, 3 refreshes —
                  is a difference and stays,
                  because "everything in Lite" would otherwise promise Lite's
                  numbers. The delta is computed on the ENGLISH source and
                  applied by index, so every locale drops the same bullets.

                  ⬅️ "Video inspiration scraper" USED TO BE IN THAT LIST OF
                  DROPPED BULLETS and is now the clearest example of the
                  opposite case (2026-09-03). The owner moved the library to Pro
                  — *"limit the inspiration page to pro and max plan no lite"* —
                  so Lite no longer states it, Pro still does, and the delta
                  PRINTS it under "Everything in Lite, plus:". Nothing here
                  changed to make that happen: one `false` in PLAN_FEATURES and
                  one deleted bullet in PLAN_LANDING_INCLUDED.lite did it. */}
              {planInheritLine(t, card.key) ? (
                <p
                  data-testid="plan-inherit-line"
                  className="mt-8 text-sm font-semibold text-themed"
                >
                  {planInheritLine(t, card.key)}
                </p>
              ) : (
                /* Lite has no tier below it to inherit from, so its list gets
                   the plain heading (owner, 2026-09-03: *"on the screen should
                   be where all the benefits and stuff are on each plan"*). */
                <p className="mt-8 text-sm font-semibold text-themed">
                  {t("plan.getHeading", { plan: card.name })}
                </p>
              )}
              <ul className="mt-4 flex flex-col gap-3 text-sm text-themed">
                {planIncludedDelta(t, card.key).map((item) => (
                  <li key={item} className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-[var(--landing-blue)]" />
                    <span className="inline-flex items-center gap-1.5">
                      {item}
                      {/* The info icon beside every "boosted" mention — see
                          `BoostedTip`. Matched on the word so a bullet that
                          gains or loses it follows without a flag. */}
                      {/boosted/i.test(item) ? (
                        <BoostedTip t={t} className="text-[var(--landing-blue)]" />
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>

              {/* Lite is the one tier with real absences, and saying so is the
                  honest option. ⬅️ 2026-08-15: the absences CHANGED. They used
                  to be four software features (view refreshes, Drive import,
                  the scraper, the research agent); LITE has all four now, and
                  `PLAN_LANDING_NOT_INCLUDED_LITE` lists the two that are real —
                  boosted campaigns and credits. The list is rendered from that
                  constant, so this card follows the ruling automatically. */}
              {planNotIncluded(t, card.key).length > 0 ? (
                /* "…and then what each plan does not include" (owner,
                   2026-09-03). Every tier prints its own absences from
                   lib/pricing-display.ts; Max has none and prints nothing. */
                <div className="mt-5 border-t border-[var(--hairline)] pt-5">
                  <p className="text-sm font-semibold text-themed-dim">
                    {t("plan.notHeading", { plan: card.name })}
                  </p>
                  <ul className="mt-3 flex flex-col gap-2 text-sm text-themed-dim">
                    {planNotIncluded(t, card.key).map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <X className="w-4 h-4 shrink-0" />
                        <span className="inline-flex items-center gap-1.5">
                          {item}
                          {/boosted/i.test(item) ? (
                            <BoostedTip t={t} className="text-[var(--landing-blue)]" />
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* ⚠️ THE MAX BUTTON IS THE TRIAL ENTRY POINT (owner,
                  2026-09-01: *"change button on max to 7 day free trial of
                  max"*), and it belongs on Max because the trial IS full Max
                  access — `registrationDefaults` in
                  app/api/auth/register/route.ts stamps `plan: "MAX"` on every
                  registration regardless of `?plan=`.

                  ⛔ THE HREF IS UNCHANGED AND MUST STAY UNCHANGED. It is the
                  same `/register?plan=${card.key}` every card uses, which is
                  registration and NOT a Stripe checkout — a button reading
                  "free trial" that opened a card form would be the worst
                  possible outcome on this page. The tier still rides in the
                  query so the label and the destination cannot disagree.

                  It also gets the emphasis treatment even though Pro is the
                  `featured` card: `featured` decides the MOST POPULAR badge
                  and the border, and this decides which button is the primary
                  action. Two cards with a filled button is the intended state
                  now that one of them is the free way in. */}
              <div className="mt-auto pt-6">
                <Link
                  href={`/register?plan=${card.key}`}
                  className={`block py-3.5 text-center text-sm font-semibold transition-colors duration-state ease-state ${card.featured || card.key === "max" ? "bg-[var(--landing-blue)] text-white hover:bg-[var(--landing-blue-hover)]" : "border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]"}`}
                >
                  {card.key === "max"
                    ? t("pricing.trialCtaMax", TRIAL_VARS)
                    : t("pricing.choose", { plan: card.name })}
                </Link>
                {/* The two facts the deleted card carried that the button
                    cannot. "No card" is conversion-critical AND a promise the
                    register route keeps; the fine print is the same key the
                    old card used, unedited. */}
                {card.key === "max" ? (
                  <p className="mt-3 text-center text-xs text-themed-dim">
                    {t("pricing.trialNoCard")}{" "}
                    {t("pricing.trialFinePrint", TRIAL_VARS)}
                  </p>
                ) : null}
              </div>
            </motion.div>
          ))}
          </div>
          </div>
        ) : null}
          />
        ) : null}
        </div>
      </section>

      {/* (removed: "How we stack up" competitor comparison — landing-page-only
          removal, owner request 2026-07-24. See the import-site note above;
          app/pricing/page.tsx still renders CompetitorComparisonTable.) */}

      {/* ── Footer ─────────────────────────────────────────────────── */}
      {/* ═══ THE LAST KLEIN-BLUE FRAME (E3) ═══════════════════════════════
          ⬅️ THIS WAS THE OLD SITE, VERBATIM: four grey columns on white,
          `text-gray-500` links, `border-gray-200` rules and a centred ©
          line under another hairline. Nothing about it had been touched by
          the redesign above it, so a page that spends fifteen viewports
          establishing two grounds and a Klein-blue statement colour ended on
          a generic SaaS footer — the last thing a visitor sees, in the voice
          of the site this one replaced.

          DESIGN.md § Colour: "Landing sections are either white or Klein
          blue." The footer is the closing statement, so it takes the blue.
          That also gives the page a symmetry it did not have: it OPENS on
          blue (the hero's film of water) and now CLOSES on it.

          Contrast on the blue, measured: white labels 10.69:1, the tagline
          and © line on `--landing-on-blue-muted` 7.30:1. Both clear 4.5:1,
          where the old `text-gray-500` on white sat at 4.6:1 and the `©` line
          shared it — so nothing lost legibility in the move. */}
      <footer className="bg-[var(--landing-blue)] pb-14 pt-20 md:pb-16 md:pt-28">
        <div className="landing-container">
          {/* ⚠️ THE BRAND BLOCK IS ITS OWN ROW, WHICH IS WHAT FIXES THE
              ORPHAN AT 375. The old grid was `grid-cols-2 md:grid-cols-4`
              with the brand spanning both mobile columns, so the three link
              groups laid out 2 + 1 and "Legal" sat alone in a half-width cell
              beside nothing. Three short groups fit across 375 comfortably —
              one, one and two links — so they get their own three-column row
              at every width and there is no cell left over to strand. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* i18n-exempt: brand name — the product's own name is its alt text. */}
          <img src="/logo-white.webp" alt="RippleUGC logo" className="mb-5 h-8 w-auto" width={1353} height={341} />
          <p className="max-w-[38ch] text-sm text-[var(--landing-on-blue-muted)]">
            {t("footer.tagline")}
          </p>
          {/* CC BY 4.0 attribution for the 3D phone — see DESIGN.md "The 3D
              phone" and components/landing/Phone3D.tsx. */}
          <p className="mt-3 max-w-[48ch] text-xs text-[var(--landing-on-blue-muted)]">
            <a
              href="https://sketchfab.com/3d-models/iphone-air-66dd43c1660d430593a31652bd265531"
              rel="noopener noreferrer license"
              target="_blank"
              className="underline-offset-2 hover:underline"
            >
              {t("footer.modelCredit")}
            </a>
          </p>

          <div className="mt-14 grid grid-cols-3 gap-6 md:mt-20 md:gap-12">
            <div>
              {/* B4: these three headings were Inter at 10px, uppercased, with
                  +0.08em tracking — the micro-caps label that DESIGN.md § Type
                  assigns to `font-pixel`, set in the sans instead. Mondwest at
                  12px carries the label voice in its own caps, so the
                  `uppercase` and the tracking come off with the face change. */}
              <h4 className="landing-eyebrow mb-4 text-white">
                {t("footer.product")}
              </h4>
              <ul className="flex flex-col gap-2.5 text-sm">
                <li><a href="#pricing" className="text-[var(--landing-on-blue-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.pricing")}</a></li>
                {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
                <li><Link href="/marketplace" className="text-[var(--landing-on-blue-muted)] hover:text-white">Marketplace</Link></li>
                */}
              </ul>
            </div>
            <div>
              <h4 className="landing-eyebrow mb-4 text-white">
                {t("footer.company")}
              </h4>
              <ul className="flex flex-col gap-2.5 text-sm">
                {/* COMING SOON */}
                {/* <li><a href="/about" className="text-[var(--landing-on-blue-muted)] hover:text-white">About</a></li> */}
                {/* <li><a href="/blog" className="text-[var(--landing-on-blue-muted)] hover:text-white">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="cursor-pointer text-start text-[var(--landing-on-blue-muted)] transition-colors duration-state ease-state hover:text-white">
                    {t("footer.contact")}
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="landing-eyebrow mb-4 text-white">
                {t("footer.legal")}
              </h4>
              <ul className="flex flex-col gap-2.5 text-sm">
                <li><a href="/privacy" className="text-[var(--landing-on-blue-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.privacy")}</a></li>
                <li><a href="/terms" className="text-[var(--landing-on-blue-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.terms")}</a></li>
              </ul>
            </div>
          </div>

          {/* ⛔ NO HAIRLINE ABOVE THE © LINE, AND IT IS NOT CENTRED ANY MORE.
              A rule inside a single-colour band separates nothing — it just
              draws a line. Space does the separating, and the line sits on the
              page's own axis with everything else rather than on a second one
              of its own. */}
          <p className="mt-16 text-sm text-[var(--landing-on-blue-muted)] md:mt-20">
            {t("footer.copyright", { year: new Date().getFullYear() })}
          </p>
        </div>
      </footer>

      {/* ── Contact Sales Modal ────────────────────────────────────── */}
      {showContact && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => { setShowContact(false); setContactStatus("idle"); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-gray-900">{t("contact.title")}</h3>
              <button onClick={() => { setShowContact(false); setContactStatus("idle"); }} aria-label={t("contact.close")} className="text-gray-500 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>

            {contactStatus === "sent" ? (
              <div className="text-center py-8">
                <div className="text-4xl mb-4">&#10003;</div>
                <p className="text-lg font-semibold text-gray-900 mb-2">{t("contact.sent")}</p>
                <p className="text-sm text-gray-500">{t("contact.sentBody")}</p>
                <button
                  onClick={() => { setShowContact(false); setContactStatus("idle"); setContactForm({ name: "", email: "", company: "", message: "" }); }}
                  className="mt-6 px-6 py-2 text-sm font-semibold rounded-xl text-white"
                  style={{ backgroundColor: "var(--landing-blue)" }}
                >
                  {t("contact.close")}
                </button>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setContactStatus("sending");
                  try {
                    const res = await fetch("/api/contact", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(contactForm),
                    });
                    if (!res.ok) throw new Error("Failed");
                    setContactStatus("sent");
                  } catch {
                    setContactStatus("error");
                  }
                }}
                className="flex flex-col gap-4"
              >
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.name")} *</label>
                  <input required value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.namePlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.email")} *</label>
                  <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.emailPlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.company")}</label>
                  <input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.companyPlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.message")} *</label>
                  <textarea required rows={3} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none" placeholder={t("contact.messagePlaceholder")} />
                </div>
                {contactStatus === "error" && (
                  <p className="text-sm text-red-600">{t("contact.error")}</p>
                )}
                <button type="submit" disabled={contactStatus === "sending"} className="py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity disabled:opacity-50" style={{ backgroundColor: "var(--landing-blue)" }}>
                  {contactStatus === "sending" ? t("contact.sending") : t("contact.send")}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

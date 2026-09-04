"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
// (removed: the "How we stack up" competitor comparison section — owner
// request 2026-07-24, LANDING PAGE ONLY. components/CompetitorComparisonTable
// stays in the tree and is still imported/rendered by app/pricing/page.tsx;
// do not delete it.)
import { HeroRivers } from "@/components/landing/HeroRivers";
import { WordStack } from "@/components/landing/WordStack";
import BrandRibbon from "@/components/landing/BrandRibbon";
// ⚠️ `SECTION_OVERLAP` IS IMPORTED, NOT RETYPED. It is the one frame height
// every pinned hand-off on this page is built on, and the FeatureCards mount
// below reads the same constant so the checker's exit and the cards' entrance
// cannot drift apart — see the long note at that mount.
import CheckerFlip, { SECTION_OVERLAP as CHECKER_SECTION_OVERLAP } from "@/components/landing/CheckerFlip";
import FeatureCards from "@/components/landing/FeatureCards";
import { SmoothScroll } from "@/components/landing/SmoothScroll";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, Zap, Rocket, Check, X, ArrowUp } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { PRICING, computePlanEarnings, vidsForPrice, formatPrice, ANNUAL_DISCOUNT_PERCENT_MAX } from "@/lib/pricing-display";
// The plan prose moved into the `landing` namespace (the `plan.*` / `trial.*`
// fragment). These helpers read it through the SAME `t`, so there is still one
// shared source per tier and no per-card literal can come back.
import { planTagline, planIncludedDelta, planInheritLine, planNotIncludedLite, TRIAL_VARS } from "@/lib/i18n/en/landing/pricing";
import { EarningsFlow, NAV_HEIGHT_PX } from "@/components/pricing/EarningsFlow";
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
 * ═══ THE GROUND UNDER THE NAV, SECTION BY SECTION ═══════════════════════════
 *
 * DESIGN.md § Colour: "Landing sections are either white or Klein blue."
 * This is that ruling as data, in mount order, and it is the ONLY thing that
 * decides how the nav paints (see `.landing-nav-*` in app/globals.css).
 *
 * ⚠️ `pinned` IS NOT DECORATION. Every pinned section carries
 * `marginTop: calc(var(--nav-height) - 100svh)` so its TRACK begins one
 * viewport before it starts painting — that overlap is the seamless hand-off
 * (see the docblocks in BrandRibbon.tsx and CheckerFlip.tsx). Reading
 * `offsetTop` alone therefore reports every pinned section as arriving one
 * whole viewport early, which would have flipped the nav to its white plate
 * while the ribbon was still solid blue. `paintTop` adds the overlap back.
 *
 * ⚠️ THE CHECKERBOARD IS "white", NOT "blue", AND THAT IS DELIBERATE. It is
 * half blue squares for most of its life, so neither ink survives a
 * TRANSPARENT plate over it. The white plate is OPAQUE, so it is readable
 * over anything — which is why the whole scheme is safe-by-default in that
 * direction and never in the other.
 */
const SECTION_GROUNDS = [
  { ground: "blue", pinned: false }, // HeroRivers — near-black thumbnails under a blue film
  { ground: "blue", pinned: false }, // WordStack — Klein blue panel, floods to full bleed
  { ground: "blue", pinned: true }, // BrandRibbon — a full page of Klein blue
  { ground: "white", pinned: true }, // CheckerFlip — blue AND white squares; needs the opaque plate
  { ground: "white", pinned: false }, // FeatureCards — white
  { ground: "white", pinned: false }, // #pricing — white (the quiz stage inside it declares its own)
] as const;

function LandingPageBody() {
  const t = useEditorT("landing");
  // Prevent scroll-in animations from firing during initial hydration
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    setMounted(true);
    setIsMobile(window.innerWidth < 768);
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
    { answers: EarningsFlowInput; startOnReveal: true } | { startOnReveal: false } | undefined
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
      setFlowBoot({ answers: saved.answers, startOnReveal: true });
      return;
    }
    setFlowBoot({ startOnReveal: false });
  }, []);
  const [showContact, setShowContact] = useState(false);
  // Earning-potential headline uses the Max plan (highest capacity).
  const maxEarnings = computePlanEarnings("max");
  const [contactForm, setContactForm] = useState({ name: "", email: "", company: "", message: "" });
  const [contactStatus, setContactStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");

  /* ═══ THE NAV READS THE GROUND IT IS OVER ═════════════════════════════════
   *
   * ⬅️ THIS REPLACES `window.scrollY > 20`, which was the page's worst single
   * defect. Past 20px the nav became `bg-white/80 backdrop-blur-xl` — an 80%
   * white blur — and it stayed that way for the rest of the page. Over
   * International Klein Blue that composites to PERIWINKLE (#8496d6): a third
   * ground, forbidden by DESIGN.md § Colour, painted across the top of roughly
   * half the page's scroll length, with grey links on it at 3.25:1.
   *
   * Scroll DISTANCE was never the question. The question is which of the
   * page's two grounds is under the 56px strip the nav occupies, and
   * `SECTION_GROUNDS` above answers it.
   *
   * ⚠️ NO IntersectionObserver, AND THAT IS THE CHEAPER CHOICE HERE, not the
   * lazier one. The pinned sections overlap each other by a full viewport, so
   * an observer watching section boxes reports the wrong section for one
   * viewport at every pinned boundary, and correcting that needs a different
   * `rootMargin` per section — i.e. one observer each. Measuring the paint
   * boundaries ONCE and comparing a number on scroll is both simpler and
   * strictly less work per frame: the scroll handler below touches no layout
   * at all, where `elementFromPoint` or a fresh `getBoundingClientRect` would
   * force a style flush on a page that is already running three canvas
   * simulations.
   */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [navGround, setNavGround] = useState<"blue" | "white">("blue");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    // The sections this page MOUNTS but does not own get their ground from the
    // table above, by mount order. Anything that declares `data-ground` itself
    // — the quiz stage, the footer — is already tagged and is left alone.
    // ⚠️ `[data-landing-mount]` IS IN THIS WALK ON PURPOSE. The FeatureCards
    // mount is wrapped in a div (see the note there — the overlap margin has
    // to live outside a component another agent owns), and this table is
    // POSITIONAL. Without the wrapper in the list, that section drops out of
    // the walk and every ground after it shifts up by one — the footer's blue
    // would land on the pricing section and the nav would invert in the wrong
    // place. Selector order in `querySelectorAll` does not matter; the result
    // is always in document order.
    const owned = Array.from(
      root.querySelectorAll<HTMLElement>(":scope > section, :scope > [data-landing-mount]"),
    );
    SECTION_GROUNDS.forEach((entry, i) => {
      const el = owned[i];
      if (!el || el.dataset.ground) return;
      el.dataset.ground = entry.ground;
      if (entry.pinned) el.dataset.groundPinned = "";
    });

    type Region = { top: number; ground: "blue" | "white" };
    let regions: Region[] = [];

    const measure = () => {
      const navH = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
      ) || 56;
      // A pinned section starts PAINTING one viewport after its track starts.
      const overlap = window.innerHeight - navH;
      regions = Array.from(document.querySelectorAll<HTMLElement>("[data-ground]"))
        .map((el) => {
          let top = 0;
          for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) {
            top += n.offsetTop;
          }
          if (el.dataset.groundPinned !== undefined) top += overlap;
          return { top, ground: el.dataset.ground === "blue" ? "blue" : "white" } as Region;
        })
        .sort((a, b) => a.top - b.top);
      apply();
    };

    const apply = () => {
      const navH = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
      ) || 56;
      // The nav sits on the strip [scrollY, scrollY + navH]. The region that
      // owns that strip is the last one whose paint top is at or above its
      // BOTTOM edge — so the incoming ground wins the moment it reaches the
      // nav rather than a nav-height later.
      const probe = window.scrollY + navH;
      let ground: "blue" | "white" = regions[0]?.ground ?? "blue";
      for (const r of regions) {
        if (r.top <= probe) ground = r.ground;
        else break;
      }
      setNavGround(ground);
    };

    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        apply();
      });
    };

    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", measure);
    // The pinned tracks are sized in `svh`, and the flow/plan gate below
    // changes the document height when the visitor finishes the typeform, so
    // the boundaries have to be re-read rather than measured once.
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, []);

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
    <div ref={rootRef} className="light min-h-screen bg-white text-[var(--landing-ink)]">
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
      <nav
        data-nav-ground={navGround}
        className="fixed top-0 inset-x-0 z-50 flex h-14 items-center justify-between gap-4 px-[var(--landing-gutter)]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {/* i18n-exempt: brand name — the product's own name is its alt text. */}
        <img src={navGround === "white" ? "/logo-black.webp" : "/logo-white.webp"} alt="RippleUGC logo" className="h-7 w-auto" width={1353} height={341} />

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
            /* ⚠️ THE SHEET IS ITS OWN GROUND, SO IT DECLARES ITS OWN INK. It
               is an OPAQUE white panel — not `bg-white/95 backdrop-blur-xl`,
               which was the same 5%-of-the-page-behind-it blur that turned the
               desktop nav periwinkle over blue, and which here would have let
               the checkerboard show through a menu. `data-nav-ground="white"`
               re-points `--nav-ink` for everything inside it, so the sheet's
               links and the desktop row's cannot drift apart. C2 asked for
               ≥4.5:1 in every state on BOTH; this is how they share one. */
            data-nav-ground="white"
            className="fixed top-14 inset-x-0 z-40 bg-[var(--surface)] md:hidden"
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
      {/* Blue → white: the checkerboard flip (owner, 2026-09-03). Pins on the
          pixel the ribbon unpins and ends on flat white for the pricing section. */}
      <CheckerFlip />
      {/* "Optimize Everything UGC": the minor features as glass cards that settle
          in like waves on the white frame the checkerboard leaves (owner, 2026-09-03).

          ═══ THE CARDS BEGIN **ON** THAT FRAME, NOT A VIEWPORT AFTER IT ═════
          Owner, 2026-09-03: *"after the checker effect transition theres just
          a blank white screen thats where the feature cards should show up"*.

          He was describing a real, measurable hole. Measured at 1440x900
          before this wrapper existed:
            · the checkerboard's flip finishes at scrollY ~9,672 (4 of 96
              sampled cells still blue; visually white)
            · its pinned frame unpins at ~9,652
            · the cards' section box did not start until 10,552
          — so ~900px, one whole viewport, in which the only thing on screen
          was the finished all-white board scrolling away with nothing on it.

          ⚠️ THE FIX IS THE PATTERN THIS PAGE ALREADY USES EVERYWHERE ELSE, and
          it is the same negative top margin `BrandRibbon` and `CheckerFlip`
          each carry: pull the incoming section up by exactly one frame height
          so it starts on the pixel the frame above lets go. The constant is
          IMPORTED from `CheckerFlip`, not retyped — the two must change
          together or the seam reopens, which is precisely how this gap could
          exist while both sections looked individually correct.

          ⛔ AND THE WRAPPER CARRIES NO `position` AND NO `z-index`, WHICH IS
          THE OTHER HALF AND IS EASY TO GET WRONG. The checker's frame is
          `position: sticky` — a POSITIONED element — so it paints above this
          wrapper's ordinary block background for the entire overlap. That is
          exactly the behaviour wanted: the cards are laid out underneath and
          are invisible until the frame unpins and slides off them. Give this
          wrapper `relative z-10` to "make sure it shows" and it does the
          opposite of the goal — it paints white over the last of the flip,
          killing the end of the animation to fix the gap after it.

          ⚠️ IT IS A WRAPPER RATHER THAN A MARGIN ON THE SECTION because
          `components/landing/FeatureCards.tsx` belongs to another agent this
          round. `data-landing-mount` is what keeps `SECTION_GROUNDS` above
          honest: that table is positional, and a wrapper would otherwise drop
          this section out of the `:scope > section` walk and shift every
          ground after it by one. It carries its own `data-ground` too, so the
          nav reads it directly.

          ⬅️ THE PROPER HOME FOR THIS IS THE SECTION ITSELF. When FeatureCards
          is next opened, move the margin onto its own `<section>` and delete
          this wrapper — the entrance animation (`whileInView`, currently
          `amount: 0.4` on the heading) should fire as the frame arrives, and
          that is a decision for the file that owns it. */}
      <div
        data-landing-mount
        data-ground="white"
        style={{ marginTop: CHECKER_SECTION_OVERLAP }}
      >
        <FeatureCards />
      </div>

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
      <section id="pricing" data-landing-anchor className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          /* ⬅️ `w-[90vw] max-w-[1200px]` WAS ONE OF FOUR COLUMNS ON THIS PAGE
             (D4). `.landing-container` is the only one now — see
             `--landing-gutter` / `--landing-max` in app/globals.css. The
             difference on the page is that this heading's left edge, the
             plans grid's, the quiz's and the footer's finally agree. */
          className="landing-container text-center"
        >
          {/* ⬅️ ══ THE EYEBROW PILL WAS HERE AND IS GONE (2026-09-02) ══════
              It read "✨ TRY MAX FREE, POSTED FOR YOU" in a hairline chip above
              the heading. Owner, pointing at it: *"remove this"*.

              ⚠️ THE ELEMENT WENT, NOT ONLY ITS TEXT. An empty flex row with
              `mb-4` would have left a 16px band of nothing between the section
              top and the heading, which is the failure mode this comment
              exists to make obvious. `pricing.trialPill` is deleted from all
              five catalogues.

              ⛔ THE HEADING AND SUBHEAD BELOW STAY. He framed the pill only.

              ⚠️ IT WAS THE LAST TRIAL MENTION ABOVE THE FLOW. See the
              tombstone in lib/i18n/en/landing/page.ts. */}
          {/* ⚠️ THE FLOW COMES FIRST AND THE PRICE COMES AFTER IT — owner,
              verbatim: *"I don't want you to reveal the price. The price should
              come after the flow. I told you to build out a flow where people
              answer questions … I told you to build a flow not to build another
              section that doesn't make sense."*

              This replaces the two-slider calculator of 17a9aeef, which priced
              a creator on VIEWS x CPM. Creators get a BASE PAY PER VIDEO; that
              model was simply wrong, and the widget shape was wrong too.

              Nothing between this heading and <EarningsFlow />'s final step may
              name a plan, a price or a credit. The flow's own component owns
              that rule for its steps; the source-order guard under
              app/__tests__ ("the flow comes first and the price comes after
              it") pins it here, so an edit that hoists the cards above the
              flow goes red rather than silently undoing the instruction. */}
          {/* ⬅️ `text-4xl md:text-6xl` WAS AN AD-HOC SIZE (B5). The page had
              five: the hero at 89.6px, the word stack at 151px, this at 60px,
              the CTA at 60px and the locked band's serif line at 60px — five
              numbers, no ladder, and two of them identical for no reason.
              `display-2` is the SECTION-HEADING rung of the scale that already
              exists in tailwind.config.ts (clamp(34px, 4.5vw, 48px)), which
              also carries its own weight and tracking, so the `font-bold
              tracking-tight` that used to be bolted on here is gone with it.

              ⛔ NO `text-shimmer` (A2). A 4s infinite timed animation on the
              second-biggest heading on the page, which `prefers-reduced-motion`
              did not stop, in the PRODUCT's blue rather than the landing's.
              The serif accent on the one word is the emphasis, exactly as
              DESIGN.md § Type prescribes; a moving gradient on top of it was a
              second emphasis arguing with the first. */}
          <motion.h2 variants={fadeUp} className="mb-4 text-display-2 text-[var(--landing-ink)]">
            {t("pricing.headingLead")} <span className="font-display font-normal italic">{t("pricing.headingAccent")}</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="mx-auto mb-8 max-w-[52ch] text-base text-[var(--landing-ink-muted)] md:text-lg">
            {t("pricing.flowSubhead")}
          </motion.p>
        </motion.div>

        {/* ── THE TYPEFORM STAGE. Everything about what RippleUGC costs is
            BELOW it, in #plans. Full bleed, one question per screen, a
            viewport tall — and NOTHING here touches the scroll position; see
            components/pricing/EarningsFlow.tsx. ────────────────────────── */}
        {/* ⚠️ `scroll-margin-top` MOVED TO CSS (E4). The inline
            `${NAV_HEIGHT_PX}px` was correct at desktop and unnecessary there —
            the page already sets `scroll-padding-top` on the scroll container
            — while at 375 NEITHER applied, because that rule sits inside
            `@media (min-width: 768px) and (min-height: 640px)`. So on a phone
            every `#anchor` jump on this page parked its target under the nav:
            this stage arrived with its heading sliced off. `[data-landing-anchor]`
            in app/globals.css is unconditional and reads the same
            `--nav-height` token the nav's own height does. */}
        <div id="plan-questions" data-landing-anchor className="mt-10">
          {/* ⛔ NOT MOUNTED UNTIL STORAGE HAS BEEN READ. See `flowBoot`: the
              flow reads `initialAnswers` / `startOnReveal` once, at mount, so
              a returning visitor whose answers unlocked the cards would
              otherwise be looking at question one above them. */}
          {flowBoot ? (
            <EarningsFlow
              initialAnswers={
                flowBoot.startOnReveal ? flowBoot.answers : undefined
              }
              startOnReveal={flowBoot.startOnReveal}
              onComplete={setFlowAnswers}
              onReset={() => setFlowAnswers(null)}
            />
          ) : null}
        </div>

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
        <div
          id="plans"
          data-landing-anchor
          className="landing-container"
          style={{ scrollSnapAlign: "start" }}
        >
        {flowAnswers ? (
          <>
        <div className="mt-16 text-center">
          {/* ⬅️ `font-mono text-micro` (B1, C6). JetBrains Mono at 10px on
              `--text-dim` measured 3.03:1 on white — below the 4.5:1 floor for
              body text at any size, and mono was wearing a costume for
              "technical" on a line of pure marketing copy, which DESIGN.md
              § Type reserves for readouts and the craft floor bans outright.
              `.landing-eyebrow` is PP Mondwest at 12px, and
              `--landing-ink-muted` measures 5.55:1 on the same ground. */}
          <p className="landing-eyebrow text-[var(--landing-ink-muted)]">
            {t("pricing.costEyebrow")}
          </p>
          {/* THE TWO RAILS — the same sentence /pricing and /pricing/decide
              show, sourced from lib/plan-features.ts. The cards below list
              credit allotments, and a credit number with no explanation reads
              as a posting budget. It is not one: API posting is free on every
              plan and has no credit price at all. Its docblock requires it on
              every pricing surface, and this is one. */}
          <p className="mx-auto mt-3 max-w-2xl text-sm md:text-base text-themed-dim">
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
          <span className={`text-sm font-medium ${!yearly ? "text-themed" : "text-themed-muted"}`}>
            {t("pricing.monthly")}
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel={t("pricing.toggleAria")}
            tone="blue"
          />
          <span className={`text-sm font-medium ${yearly ? "text-themed" : "text-themed-muted"}`}>
            {t("pricing.yearly")}
            <span className="ms-1.5 text-xs text-[var(--color-success)] font-semibold">{t("pricing.saveUpTo", { percent: ANNUAL_DISCOUNT_PERCENT_MAX })}</span>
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
              {card.badgeKey ? (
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
              ) : null}
              <ul
                className={`flex flex-col gap-3 text-sm text-themed ${planInheritLine(t, card.key) ? "mt-4" : "mt-8"}`}
              >
                {planIncludedDelta(t, card.key).map((item) => (
                  <li key={item} className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-[var(--landing-blue)]" />
                    {item}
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
              {card.key === "lite" ? (
                <ul className="flex flex-col gap-2 text-sm text-themed-dim mt-5 border-t border-[var(--hairline)] pt-5">
                  {planNotIncludedLite(t).map((item) => (
                    <li key={item} className="flex items-center gap-2.5">
                      <X className="w-4 h-4 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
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
          </>
        ) : (
          /* THE GATE'S OWN FACE. ⛔ It may name no plan, no price and no
             credit — the same rule the flow's question screens keep, for the
             same reason: it sits before the reveal. The link is a plain
             `<a href="#plan-questions">`, so it works with JavaScript busy,
             on a keyboard, and under a screen reader's virtual cursor. */
          /* ⬅️ ══ THIS WAS AN EMPTY 1200×400 HAIRLINE BOX (D5) ═══════════════
             A bordered plate, 12vh of padding top and bottom, and three things
             floating in the middle of it: a 10px eyebrow, one serif line and a
             button. It read as a component that had failed to load.

             ⚠️ THE ALTERNATIVE — show the plans and let the quiz personalise
             them — IS NOT AVAILABLE, and that is a ruling, not a preference.
             The owner has closed that door three times, most recently on a
             screenshot of exactly that: *"I already told you I shouldnt be
             able to see this unless I finish the typeform"*. So the gate stays
             a gate; what changes is that it stops being a box.

             What it is now: a composed band on the page's own axis, with the
             three-step hierarchy the box was hiding — pixel eyebrow, the
             sentence at the section-heading rung with the serif on its payoff
             word, then the way in. No border and no plate: the section around
             it is white and so is this, so a hairline was drawing a rectangle
             around empty space rather than separating anything. The vertical
             room is now spacing between real things instead of padding inside
             an empty one, which is also two thirds of the white gap D1 found
             above the quiz.

             ⛔ THE RULES IT STILL KEEPS: it may name no plan, no price and no
             credit — the same rule the flow's question screens keep, for the
             same reason: it sits before the reveal. The link is a plain
             `<a href="#plan-questions">`, so it works with JavaScript busy, on
             a keyboard, and under a screen reader's virtual cursor. */
          <div className="mx-auto mt-14 max-w-[46ch] py-[6vh] text-center md:py-[9vh]">
            <p className="landing-eyebrow text-[var(--landing-ink-muted)]">
              {t("pricing.costEyebrow")}
            </p>
            {/* B2: sans line, serif on ONE word. DESIGN.md § Type — "put the
                serif on one word, not the whole line; the sans around it is
                what makes the serif read". The whole sentence used to be
                `font-display italic`, and on top of that it was `text-shimmer`
                (A2), so the page's second-biggest line was a moving gradient
                on a serif nobody could tell was an accent because there was
                nothing for it to accent against. */}
            <p className="mt-5 text-balance text-display-2 text-[var(--landing-ink)]">
              {t("pricing.lockedHeadingLead")}{" "}
              <span className="font-display font-normal italic">
                {t("pricing.lockedHeadingAccent")}
              </span>
            </p>
            <a
              href="#plan-questions"
              className="mt-9 inline-flex items-center gap-2 bg-[var(--landing-blue)] px-6 py-3.5 text-sm font-semibold text-white transition-colors duration-state ease-state hover:bg-[var(--landing-blue-hover)]"
            >
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
              {t("pricing.lockedCta")}
            </a>
          </div>
        )}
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

          ⚠️ `data-ground="blue"` IS NOT DECORATION — it is what tells the nav
          to drop its white plate and invert its ink when the visitor reaches
          the bottom. See `SECTION_GROUNDS` above.

          Contrast on the blue, measured: white labels 10.69:1, the tagline
          and © line on `--landing-on-blue-muted` 7.30:1. Both clear 4.5:1,
          where the old `text-gray-500` on white sat at 4.6:1 and the `©` line
          shared it — so nothing lost legibility in the move. */}
      <footer data-ground="blue" className="bg-[var(--landing-blue)] pb-14 pt-20 md:pb-16 md:pt-28">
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

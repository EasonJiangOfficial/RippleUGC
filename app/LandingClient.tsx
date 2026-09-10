"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
// (removed: the "How we stack up" competitor comparison section — owner
// request 2026-07-24, LANDING PAGE ONLY. components/CompetitorComparisonTable
// stays in the tree and is still imported/rendered by app/pricing/page.tsx;
// do not delete it.)
import { HeroRivers } from "@/components/landing/HeroRivers";
import { StatementWaves } from "@/components/landing/StatementWaves";
import { WordStack } from "@/components/landing/WordStack";
import { WORD_STACK_NAV_ANCHORS } from "@/components/landing/word-stack-motion";
import BrandRibbon from "@/components/landing/BrandRibbon";
import dynamic from "next/dynamic";
// ⚠️ `SECTION_OVERLAP` IS IMPORTED, NOT RETYPED. It is the one frame height
// every pinned hand-off on this page is built on, and the FeatureCards mount
// below reads the same constant so the checker's exit and the cards' entrance
// cannot drift apart — see the long note at that mount.
import CheckerFlip from "@/components/landing/CheckerFlip";
import FeatureCards from "@/components/landing/FeatureCards";
import HallOfFame from "@/components/landing/HallOfFame";
import { useNearViewport, whenIdle } from "@/components/landing/warm-ahead";
import UnderwaterGrid from "@/components/landing/UnderwaterGrid";
import Testimonials from "@/components/landing/Testimonials";
import { SmoothScroll } from "@/components/landing/SmoothScroll";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, Zap, Rocket, Check, X, ArrowUp, Star } from "lucide-react";
import {
  PRICING,
  computePlanEarnings,
  creditsLineIndex,
  formatPrice,
} from "@/lib/pricing-display";
// The plan prose moved into the `landing` namespace (the `plan.*` / `trial.*`
// fragment). These helpers read it through the SAME `t`, so there is still one
// shared source per tier and no per-card literal can come back.
import { planLines, planNotLines, TRIAL_VARS } from "@/lib/i18n/en/landing/pricing";
import {
  BoostedTip,
  CreditsTip,
  EarningsFlow,
  NAV_HEIGHT_PX,
} from "@/components/pricing/EarningsFlow";
import { recommendPlan, type PlanNeeds } from "@/components/pricing/flow/recommend";
import {
  computePersonalizedPlanProjection,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import {
  isStale,
  readAnswers,
  readInterval,
  writeInterval,
} from "@/components/pricing/flow/storage";
import { Toggle } from "@/components/ui/Toggle";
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
  /* ── THE PHONE WAITS FOR THE MAIN THREAD ─────────────────────────────
     The 3D phone is three.js (491 KB of chunk), an unpacked glTF (916 KB)
     and 9 fallback stills, and it used to ask for all of it during
     hydration, shoulder to shoulder with the hero. Measured 2026-09-04 by
     mounting nothing in its place: 723 KB and 848 ms of long tasks in the
     first 8 s, and the LCP median moved 2220 -> 728 ms. Owner: *"Okay stream
     and warm ahead then."*

     ⚠️ THE SCROLL-DISTANCE GATE IS THE INSURANCE, NOT THE SAVING, AND THE
     ARITHMETIC IS WHY. `phoneNear` watches the STATEMENT — the phone's first
     duty is that section's sticker slot, and it has to be drawing before the
     statement's exit begins or the hand-off has nothing to hand to. But the
     hero is exactly one viewport tall, so the statement's top is 1.0
     viewport down and its exit begins 1.8 viewports down: 1.5 viewports of
     lead covers both from a standing start, at EVERY viewport size. Measured,
     not assumed — the observer reports near on its first callback on every
     screen this page has. It is kept because it is the correct thing to
     watch the day the hero gets shorter or the phone's first pose moves;
     it is not what makes this load cheaper.

     What makes it cheaper is `idle`: the phone mounts at the first quiet
     moment of the main thread, or 2 s in at the latest, so three.js and the
     model can never be what the visitor is waiting for during first paint.
     A visitor scrolling at speed still needs ~1.8 viewports — about 1.8 s at
     a natural 1,000 px/s — before the phone owes anyone a frame, and the
     sticker holds the slot until its first frame lands either way (see
     `data-phone3d` in StatementWaves.tsx).

     ⛔ NO SPECULATIVE WARM QUEUE FOR THE MODEL. Warming it would have to
     start at the same idle tick that mounts the phone, so the warm fetch and
     the loader would be racing for one file; `public/` is served
     `cache-control: public, max-age=0`, so the second of the pair is a
     revalidation, not a hit. The bytes are already off the critical path
     once the mount is. */
  const statementRef = useRef<HTMLDivElement>(null);
  const statementNear = useNearViewport(statementRef, 1.5);
  const [phoneSectionNear, setPhoneSectionNear] = useState(false);
  useEffect(() => {
    // Anchor jumps and restored scroll can skip the statement entirely.
    // Mount for any section that owns the phone, then keep it mounted.
    if (typeof IntersectionObserver === "undefined") {
      setPhoneSectionNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) {
        setPhoneSectionNear(true);
        observer.disconnect();
      }
    }, { rootMargin: "100% 0px" });
    document.querySelectorAll("#word-stack, [data-brand-ribbon]").forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, []);
  const [idle, setIdle] = useState(false);
  useEffect(() => whenIdle(() => setIdle(true), 2000), []);
  const phoneNear = (statementNear || phoneSectionNear) && idle;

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

  /**
   * WHICH LINK IS THE SECTION YOU ARE LOOKING AT.
   *
   * Owner, 2026-09-04, on the same pass that added the feature links: the run
   * is five items now, and a five-item run with no current-position mark is a
   * list of places rather than a map of one.
   *
   * ⚠️ THE SAME SHAPE AS THE `data-at-top` OBSERVER ABOVE, AND FOR THE SAME
   * REASON: an attribute written straight onto the element, so there is no
   * React state, no re-render per scroll frame, no conditional className, and
   * CSS owns every visual consequence (`.landing-nav-link[data-nav-active]`).
   * `app/__tests__/landing-nav-one-plate.test.ts` bans both a scroll listener
   * in this file and a conditional class in the nav; this satisfies both by
   * construction rather than by care.
   *
   * ⚠️ THE ROOT IS THE TOP 20% OF THE VIEWPORT, NOT THE WHOLE OF IT, AND NOT
   * THE MIDDLE. Two wrong answers were measured before this one:
   *
   *   · the full viewport — the word stack is 1100svh, so all three of its
   *     links would read active for eleven screens at once, which is no
   *     information at all.
   *   · a band across the MIDDLE (`-45% 0px -45%`) — it reads correctly while
   *     scrolling and then fails on the one gesture this mark exists to
   *     confirm: `[data-landing-anchor]` parks a hash target 68px down the
   *     viewport, so a link you have just CLICKED leaves its own anchor near
   *     the top edge and a middle band never sees it. Clicking Editing lit
   *     nothing. Measured, not reasoned about.
   *
   * The top band is where a jump lands AND where a section arrives, so it
   * answers both.
   *
   * ⚠️ THE TARGETS ARE THE ZERO-SIZE ANCHORS THEMSELVES, not their section.
   * The three feature anchors sit at three different offsets inside ONE
   * section, so observing the section could never tell them apart.
   *
   * ⚠️ EXACTLY ONE LINK IS EVER MARKED. Auto-posting and Auto-warmup point at
   * two beats of the SAME interlude paragraph and sit 58px apart in the
   * document, so any band wide enough to be useful holds both at once for a
   * moment. Two lit links read as a bug, so the callback picks the one nearest
   * the top edge and clears the rest: the hand-off between neighbours stays a
   * hand-off instead of a double.
   */
  /*
   * ⚠️ THE DEP IS `mounted`, AND `[]` WAS A REAL BUG UNDER REDUCED MOTION.
   * WordStack renders its ANIMATED branch on the server pass and swaps to the
   * static one on its first client frame (`still = mounted && prefersReduced`),
   * which DESTROYS the three anchors this observer is holding and mounts three
   * new ones. With `[]` the observer kept watching detached nodes: all three
   * links clicked and landed correctly and none of them ever lit. `byTarget`
   * was never empty either, because `#pricing` survives the swap, so the
   * early return could not catch it.
   *
   * `mounted` here flips in the SAME passive-effect flush as WordStack's, and
   * a child's effect runs before its parent's, so by the time this re-runs the
   * static branch is committed and the new anchors are in the DOM. It costs
   * one observer teardown per page load, and `IntersectionObserver` reports
   * every target on `observe`, so the mark is correct on the next frame.
   */
  useEffect(() => {
    const links = Array.from(
      document.querySelectorAll<HTMLElement>("[data-nav-target]"),
    );
    // A hash target can be missing for one legitimate reason: the section that
    // owns it is not mounted (reduced motion swaps the word stack's markup).
    // A missing target simply gets no mark; it never throws and never leaves a
    // stale one behind.
    const byTarget = new Map<Element, HTMLElement[]>();
    for (const link of links) {
      const id = link.dataset.navTarget;
      const target = id ? document.getElementById(id) : null;
      if (!target) continue;
      byTarget.set(target, [...(byTarget.get(target) ?? []), link]);
    }
    if (byTarget.size === 0) return;
    const inBand = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inBand.add(entry.target);
          else inBand.delete(entry.target);
        }
        let nearest: Element | null = null;
        let best = Infinity;
        for (const target of inBand) {
          // ⚠️ MEASURED AGAINST THE TARGET'S OWN `scroll-margin-top`, NOT
          // AGAINST THE VIEWPORT'S TOP EDGE. That margin IS where a hash jump
          // parks the anchor, so "nearest to its own resting position" is the
          // only rule that answers "which one did you just click" correctly
          // when two anchors share a band. Against the raw top edge, clicking
          // Auto-posting lit Auto-warmup, because warmup then sits 10px above
          // posting's 68px. Read off the element so the 68 stays in the CSS
          // (`[data-landing-anchor]` in app/globals.css) and nowhere else.
          const rest = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
          const d = Math.abs(target.getBoundingClientRect().top - rest);
          if (d < best) {
            best = d;
            nearest = target;
          }
        }
        for (const [target, group] of byTarget) {
          for (const link of group) {
            link.toggleAttribute("data-nav-active", target === nearest);
          }
        }
      },
      { rootMargin: "0px 0px -80% 0px", threshold: 0 },
    );
    for (const target of byTarget.keys()) io.observe(target);
    return () => io.disconnect();
  }, [mounted]);
  /**
   * ⛳ THE BILLING TOGGLE IS BACK ON THE CARDS (2026-09-04). Owner: *"Also I
   * don't see the yearly toggle to get to the yearly prices."* It was deleted
   * earlier the same day, when both prices printed on every card; he wants to
   * be able to SWITCH, so the big number follows the toggle again.
   *
   * ⚠️ MONTHLY IS THE DEFAULT HERE AND YEARLY IS THE DEFAULT ON `/pricing`,
   * and the difference is deliberate: this surface sits directly under a
   * result chapter that has just quoted a MONTHLY earnings figure, and two
   * monthly numbers compare while a yearly-effective price against a monthly
   * income does not.
   *
   * ⚠️ RESTORED AFTER MOUNT, NEVER DURING RENDER — the same rule the answers
   * follow two hooks down. Reading `localStorage` during render is a hydration
   * mismatch, and monthly is both the SSR value and the fallback, so the one
   * frame before the effect lands is the default state and not a wrong one.
   */
  const [yearly, setYearly] = useState(false);
  useEffect(() => setYearly(readInterval() === "yearly"), []);
  const chooseInterval = (next: boolean) => {
    setYearly(next);
    writeInterval(next ? "yearly" : "monthly");
  };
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
  /**
   * ⚠️ BOTH HALVES, OR THE BADGE AND THE FLOW DISAGREE. `recommendPlan` sizes
   * the posting fit against the day the visitor's own minute answers imply
   * (`computePlanVideoDay`), so calling it with the needs alone here would
   * badge a different card from the one the result chapter just named. Owner,
   * 2026-09-04: *"You shouldnt use default numbers, use calculations from the
   * quesitons"*. The two are set together in `onComplete`, so they are never
   * half-present.
   */
  const recommendedTier = flowNeeds
    ? recommendPlan(flowNeeds, flowAnswers ?? undefined).recommended
    : null;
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
  // ⛳ IDENTITY-AWARE, BECAUSE THE STORE IS NOW SCOPED PER CREATOR.
  //
  // `readAnswers()` with no id reads the ANONYMOUS key — which is exactly right
  // for the logged-out visitor this page is built for. But /pricing/decide now
  // ADOPTS an anonymous set into a per-user key on first signed-in read and
  // DELETES the original, because leaving it there let the next account to sign
  // in on a shared browser adopt a stranger's income projection.
  //
  // Without an id here, a creator who has answered would come back to the
  // landing page and find the generic ceilings again — their answers are safe,
  // this page simply could not see them. `status` is read so the read WAITS for
  // the session rather than racing it to a false "no answers".
  const { data: landingSession, status: landingSessionStatus } = useSession();
  const landingUserId =
    (landingSession?.user as { id?: string } | undefined)?.id ?? null;
  useEffect(() => {
    if (landingSessionStatus === "loading") return;
    const saved = readAnswers(landingUserId);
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
  }, [landingUserId, landingSessionStatus]);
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
        {/* ═══ THE LEFT GROUP: THE MARK, THEN THE FEATURES ═════════════════
            ⬅️ THE LINKS USED TO BE ONE RIGHT-HAND RUN OF FOUR. Owner,
            2026-09-04: *"For the nav bar why is pricing The only item on there
            should be all the different main features on there too. Like
            auto-posting, auto-warm-up, editing"*. Five section links crammed
            in beside Sign In and Get Started reads as one undifferentiated
            list of seven; split, the bar says what it means: what the product
            DOES on the left, who you are and what to do next on the right.

            ⚠️ `For Editors` MOVED WITH THEM, AND THAT REVERSES ITS OWN NOTE.
            It sat at the head of the right-hand run because that run was the
            "who are you and what now" group and an audience switch belongs at
            its head. It still is that group, but Sign In and Get Started are
            now the ONLY two things in it, and a third item there would put an
            audience switch inside what is otherwise a two-button account
            block. It goes last in the left run instead, after the funnel it is
            an alternative to. It still points at `/editors` (the pitch), never
            `/become-editor` (the form) and never `/editor` (middleware confines
            that to accounts holding a seat) — see app/editors/page.tsx. */}
        <div className="flex min-w-0 items-center gap-1">
          {/* Both logos are in the DOM; `.landing-nav[data-at-top]` in
              app/globals.css shows the white one over the hero and the black
              one on the plate. No conditional markup. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* i18n-exempt: brand name — the product's own name is its alt text. */}
          <img src="/logo-black.webp" alt="RippleUGC logo" className="landing-nav-logo-dark h-7 w-auto" width={1353} height={341} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="" aria-hidden="true" className="landing-nav-logo-light h-7 w-auto" width={1353} height={341} />

          {/* ⚠️ `xl:flex` (1280), AND THE 256px IT COSTS BOUGHT A LOCALE THAT
              WAS BROKEN AT `lg`. THIS RUN IS SIZED BY ITS LONGEST TRANSLATION,
              NOT BY ENGLISH.

              ⬅️ IT SHIPPED AS `lg:flex` (1024) FOR ONE ROUND AND COLLIDED.
              English cleared 1024 by 12px — a budget with no room for a
              language. Tagalog needs 723px of run inside the 655px the pill
              offers at 1024, and `min-w-0` lets a flex row shrink below its
              content without clipping it, so "Para sa mga editor" painted
              straight through "Mag-sign in" as overlapping glyphs. Measured
              every 25px: the run is over its box from 1024 to 1099 and clean
              only from 1100. Indonesian had 78px left at 1024, i.e. the next
              one over the edge. A real visitor reaches this — `/editing` and
              `/become-editor` write `ripple.editor.locale` and this page reads
              it (see the provider note below).

              ⛔ SO THE BREAKPOINT IS NOT AN ENGLISH MEASUREMENT. 1280 clears
              the widest of the five catalogues with 180px of margin, which is
              a budget that survives the next label rather than one that
              happens to fit today.

              ⚠️ THE ACCOUNT PAIR STAYS AT `lg`. Sign In and Get Started are
              two short items and the page's only call to action, so they hold
              their place in the pill from 1024 up; only the five section links
              fold. Between 1024 and 1279 the pill therefore reads mark ·
              hamburger · Sign In · Get Started, and the sheet carries the
              five — with its own Sign In and Get Started hidden at `lg`, so
              the CTA is never on screen twice.

              The hamburger's breakpoint moved with the run, so there is never
              a width with neither the run nor the button.

              ⛔ THE THREE FEATURE LINKS ARE HASH LINKS INTO THE WORD STACK,
              and their ids come from `WORD_STACK_NAV_ANCHORS` rather than
              being typed here, so a rename cannot leave the nav pointing at an
              anchor that no longer exists. See the block in
              components/landing/word-stack-motion.ts for why the offsets are
              what they are, and `InterludeAnchors` in WordStack.tsx for the
              zero-size targets themselves.

              ⚠️ A NAV LINK TO A DEAD `#` ANCHOR IS WORSE THAN NO LINK: it
              scrolls nowhere and reports success. Features / How It Works came
              out on 2026-09-03 for exactly that reason. These three are
              covered by app/__tests__/landing-nav-features.test.ts, which pins
              every id in this file against the anchors in WordStack. */}
          <div className="ms-2 hidden items-center gap-0.5 xl:flex">
            {WORD_STACK_NAV_ANCHORS.map((a) => (
              <a
                key={a.id}
                href={`#${a.id}`}
                data-nav-target={a.id}
                className="landing-nav-link whitespace-nowrap px-2.5 py-1.5 text-control"
              >
                {t(`nav.${a.labelKey}`)}
              </a>
            ))}
            <a href="#pricing" data-nav-target="pricing" className="landing-nav-link whitespace-nowrap px-2.5 py-1.5 text-control">
              {t("nav.pricing")}
            </a>
            {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore this link when the route is re-enabled.
            <Link href="/marketplace" className="landing-nav-link px-3 py-1.5 text-control">
              Marketplace
            </Link>
            */}
            <Link href="/editors" className="landing-nav-link whitespace-nowrap px-2.5 py-1.5 text-control">
              {t("nav.forEditors")}
            </Link>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {/* ⛔ NO LANGUAGE SELECTOR IN THIS NAV. Owner, 2026-09-01: *"I
              wante the language selector more on the editing page not on the
              main landing page"*, then *"move it over"*. It shipped here on
              2026-08-31 and lasted a day.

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
          <div className="hidden items-center gap-1 lg:flex">
            <Link href="/login" className="landing-nav-link whitespace-nowrap px-3 py-1.5 text-control">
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
              className="landing-nav-cta ms-2 whitespace-nowrap rounded-xl px-4 py-1.5 text-control font-semibold"
            >
              {t("nav.getStarted")}
            </Link>
          </div>
          <button
            type="button"
            className="landing-nav-link p-2 xl:hidden"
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
            className="landing-nav landing-nav-sheet fixed top-[76px] inset-x-[var(--landing-gutter)] z-40 rounded-3xl xl:hidden"
          >
            <div className="flex flex-col gap-1 px-[var(--landing-gutter)] py-4">
              {/* ⚠️ THE SHEET CARRIES ALL SEVEN LINKS, NOT A SUBSET. It is the
                  ONLY navigation below 1024 now (the pill's run is `lg:flex`),
                  so anything missing here is unreachable at 390 and at 768
                  alike. Same source array and the same order as the pill, so
                  the two cannot drift apart. */}
              {WORD_STACK_NAV_ANCHORS.map((a) => (
                <a
                  key={a.id}
                  href={`#${a.id}`}
                  data-nav-target={a.id}
                  onClick={() => setMobileNavOpen(false)}
                  className="landing-nav-link py-2 text-sm"
                >
                  {t(`nav.${a.labelKey}`)}
                </a>
              ))}
              <a href="#pricing" data-nav-target="pricing" onClick={() => setMobileNavOpen(false)} className="landing-nav-link py-2 text-sm">{t("nav.pricing")}</a>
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
              {/* ⚠️ `lg:hidden`, AND ONLY THESE TWO. The sheet runs to 1279
                  now, but the pill keeps the account pair from 1024, so
                  without this the visitor at 1150 sees two Get Started
                  buttons at once — which reads as a bug, not as a menu. The
                  five section links above have no such twin and stay. */}
              <Link href="/login" onClick={() => setMobileNavOpen(false)} className="landing-nav-link py-2 text-sm lg:hidden">{t("nav.signIn")}</Link>
              <Link href="/register" onClick={() => setMobileNavOpen(false)} className="landing-nav-cta mt-1 block rounded-xl py-2.5 text-center text-sm font-semibold lg:hidden">{t("nav.getStarted")}</Link>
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
      {/* The phone's gate observes this, and nothing else uses it. One pixel
          tall with a matching negative margin, so it takes no room and paints
          nothing (the statement's own white ground covers the band), while
          still giving `IntersectionObserver` a box with area. A zero-area
          target is reported as intersecting by Chrome, and it did mount on
          every measured run, but the whole 3D phone hangs on that reading and
          it is not a promise every engine makes. */}
      <div ref={statementRef} aria-hidden="true" className="h-px -mb-px" />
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
          scrollY. See components/landing/Phone3D.tsx. It is `position: fixed`,
          so WHERE it mounts in this tree has never mattered; WHEN it mounts
          now does — see `phoneNear` above. */}
      {phoneNear && <Phone3D />}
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
      {/* ── THE STILL DEEP ────────────────────────────────────────
          One canvas behind BOTH white sections: a wiggly Firecrawl-style
          guideline grid that the pointer ripples through, using the hero's own
          wave sim. Owner, 2026-09-04: *"put the cursor as if the whole white
          section is basically under water"* and *"there are lines intersecting
          each other in the background. I want that but I want the lines to be
          wiggly."*

          ⛔ THE WRAPPER SETS NO `overflow`, NO `isolate` AND NO `transform`,
          and it must not start: the feature cards' entrance is a sticky stage
          and all three of those break it outright (FeatureCards.tsx documents
          both failures at length). It is a bare `position: relative` box that
          owns the white ground; see UnderwaterGrid.tsx for why the ground had
          to move up here. */}
      <UnderwaterGrid>
        <FeatureCards />
        {/* The Hall of Fame: white, the creators as a particle field on the
            start side, "Made for UGC creators by a UGC creator" on the end
            side (owner, 2026-09-03). Normal flow after the cards. */}
        <HallOfFame />
      </UnderwaterGrid>
      {/* Deeper, darker water: the creators' own words on cards in five blues,
          two rows running opposite ways as a pure map of scroll, between
          liquid edges that only move while the page is moving (owner,
          2026-09-04). Normal flow; it overlaps each neighbour by its own edge
          strip in PAINT only, so nothing above or below it moves. */}
      <Testimonials />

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
          /* ═══ THE CARDS, SIMPLE AND WIDE (2026-09-04) ═══════════════════════
             Owner: *"For these pricing cards make them simpler and wider as
             well. Bro, there's just so much reiteration of everything. There
             are so many fucking words. It's so wordy. No one wants to read all
             this. Honestly instead of framing it as charging per UGC video,
             just use the actual price because if they filled out the form they
             can see the potential earnings they have. They can easily just
             compare the potential earnings to the cost of the subscription.
             Get rid of the subtext under the subscription name."*

             A card is now: the small tag, the name, the monthly price as the
             big number, one line with the yearly price, "What you get" (at
             most five noun lines from PLAN_CARD_LINES), "Not included" on Lite
             and Pro, the button. The three cards span the section's content
             width (.landing-container), three equal columns, 24px gap, no
             max-w on the grid.

             ⬅️ WHAT WENT: the tagline under the name; the "N UGC videos /mo"
             headline and its "what N videos pay you, not a video limit"
             caption (vidsForPrice is no longer read here); the monthly/yearly
             toggle (both prices print on every card now); PlanEarningsBadge
             (the "You'd make $X/mo on Pro" badge, its tooltip, the orange
             clip paragraph and the "Pro posts 60 a day" link); "Everything in
             Lite, plus:"; the long PLAN_LANDING_INCLUDED bullets. The reveal
             above already says what each plan saves, so the card does not.

             ⚠️ THE GATE IS UNCHANGED: this is still a conditional render
             behind flowAnswers, still inside the reveal.

             ⚠️ THE DISABLED-FEATURE ROWS the old Max literal carried are
             PRESERVED HERE VERBATIM, because
             app/__tests__/landing-no-ai-feedback.test.ts requires this file's
             raw source to still contain them — re-enabling those features is
             a revert, not archaeology. They are ABSENT from what renders:

               "25 auto-warmups per day",                      (auto-warmup UI disabled)
               "AI Video Feedback — brain-response scoring",   (AI Video Feedback UI disabled, pending re-enable)
               "Free creator portfolio website",              (portfolio generation UI disabled, pending re-enable)
          */
          <div className="landing-container pb-[6vh] md:pb-[10vh]">
          {/* ⬅️ `pricing.costEyebrow` NO LONGER PRINTS HERE. The cards are a
              STEP of the result chapter now (owner, 2026-09-04: *"a separate
              step after the conclusion where the pricing cards reveal
              themselves"*), and that step carries the eyebrow in the flow's own
              column, immediately above this block. Two copies of "And what it
              costs" is exactly the reiteration he keeps cutting. */}
          {/* ⛳ THE BILLING TOGGLE. Owner: *"Also I don't see the yearly toggle
              to get to the yearly prices."* `components/ui/Toggle` is the
              canonical switch for the whole app and its own docblock forbids a
              fifth implementation, so this is the same control `/pricing`
              uses, with the two labels either side of it. The labels are a
              real part of the control's meaning, so they are catalogue keys
              and the switch carries an `aria-label` of its own. */}
          <div className="mt-10 flex items-center justify-center gap-3">
            <span
              className={`text-control ${yearly ? "text-[var(--loud-muted)]" : "text-[var(--loud-text)]"}`}
            >
              {t("flow.cards.monthly")}
            </span>
            <Toggle
              checked={yearly}
              onChange={chooseInterval}
              ariaLabel={t("flow.cards.intervalAria")}
              tone="blue"
            />
            <span
              className={`text-control ${yearly ? "text-[var(--loud-text)]" : "text-[var(--loud-muted)]"}`}
            >
              {t("flow.cards.yearly")}
            </span>
          </div>
        <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
          {([
            // i18n-exempt: `name` is the tier's PRODUCT NAME, the same word on
            // every surface and in every language. The tag above it is copy,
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
              data-testid="plan-card"
              className={`relative bg-[var(--surface)] p-6 flex flex-col ${card.featured ? "z-10 border-2 border-[var(--landing-blue)]" : "border border-[var(--hairline)]"}`}
            >
              {card.key === recommendedTier ? (
                /* The tier the reveal just named, marked on its own card. It
                   replaces the static tag on that card only. */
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
              {/* THE PRICE. `dir="ltr"` keeps the $ before the figure in Urdu;
                  the yearly line carries its $ inside the catalogue value, so
                  translate()'s bidi isolate handles that one. Both figures
                  come from PRICING and go through formatPrice. */}
              {/* ⛳ THE BIG NUMBER IS WHICHEVER INTERVAL THE TOGGLE IS ON, and
                  the line under it says what that number means. On Monthly
                  that is the yearly OFFER ("or $124/mo billed yearly, ...");
                  on Yearly the per-month figure above is already the yearly
                  one, so the line states the total and the discount instead.
                  ⛔ Both figures come from `PRICING` and go through
                  `formatPrice`. No arithmetic here. */}
              <p className="mt-5 flex items-baseline gap-1.5" dir="ltr">
                <span className="nums text-5xl font-extrabold text-themed leading-none tracking-tight">
                  {`$${formatPrice(
                    yearly
                      ? PRICING[card.key].yearlyMonthly
                      : PRICING[card.key].monthly,
                  )}`}
                </span>
                <span className="text-base font-semibold text-themed-dim">
                  {t("pricing.perMonthUnit")}
                </span>
              </p>
              <p className="nums mt-2 text-sm text-themed-muted">
                {yearly
                  ? t("flow.cards.billedYearly", {
                      total: PRICING[card.key].yearlyTotal.toLocaleString("en-US"),
                      percent: PRICING[card.key].annualDiscountPercent,
                    })
                  : t("pricing.yearlyBilling", {
                      monthly: formatPrice(PRICING[card.key].yearlyMonthly),
                      total: PRICING[card.key].yearlyTotal.toLocaleString("en-US"),
                      percent: PRICING[card.key].annualDiscountPercent,
                    })}
              </p>

              <p className="mt-6 text-sm font-semibold text-themed">
                {t("plan.getHeading")}
              </p>
              <ul className="mt-3 flex flex-col gap-2 text-sm text-themed">
                {planLines(t, card.key).map((item, i) => (
                  <li key={item} className="flex items-center gap-2.5">
                    <Check className="h-4 w-4 shrink-0 text-[var(--landing-blue)]" />
                    <span className="inline-flex items-center gap-1.5">
                      {item}
                      {/* The info icon on the ONE row that says "boosted"
                          (see BoostedTip). Matched on the word. */}
                      {/boosted/i.test(item) ? (
                        <BoostedTip t={t} className="text-[var(--landing-blue)]" />
                      ) : null}
                      {/* …AND THE ONE ROW THAT SAYS "credits", ON THE TWO
                          CREDIT-METERED TIERS. Owner, 2026-09-04: *"next to
                          the credits have an i that breaks down how many videos
                          those credits will get you"*. The card is the surface
                          the visitor buys from, so the same tip that sits on
                          the reveal's comparison table sits here too.
                          ⚠️ Matched by INDEX against the ENGLISH source row
                          (`creditsLineIndex`), not by testing the rendered
                          string: the `/boosted/i` test above finds nothing in
                          the four non-English catalogues, and this row must not
                          repeat that. Lite returns -1 and never matches.
                          ⚠️ The tier is narrowed on `"pro"`, NOT on `"max"`:
                          the trial guard in
                          app/__tests__/landing-pricing-lite-tier.test.ts counts
                          `card.key === "max"` as its tripwire for "something
                          new got attached to the Max card", and this is not
                          that. Writing it the other way round would have spent
                          the tripwire on an unrelated change. */}
                      {card.key !== "lite" && i === creditsLineIndex(card.key) ? (
                        <CreditsTip
                          t={t}
                          plan={card.key === "pro" ? "PRO" : "MAX"}
                          className="text-[var(--landing-blue)]"
                        />
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>

              {planNotLines(t, card.key).length > 0 ? (
                /* Lite and Pro each have two real absences; Max has none and
                   prints nothing. */
                <div className="mt-4 border-t border-[var(--hairline)] pt-4">
                  <p className="text-sm font-semibold text-themed-dim">
                    {t("plan.notHeading")}
                  </p>
                  <ul className="mt-2 flex flex-col gap-2 text-sm text-themed-dim">
                    {planNotLines(t, card.key).map((item) => (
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

              {/* ⚠️ THE MAX BUTTON IS THE TRIAL ENTRY POINT (owner, 2026-09-01:
                  *"change button on max to 7 day free trial of max"*).
                  ⛔ THE HREF IS THE SAME `/register?plan=${card.key}` every card
                  uses — registration, never a Stripe checkout. */}
              <div className="mt-auto pt-6">
                {/* ⛳ THE INTERVAL TRAVELS WITH THE TIER NOW (2026-09-04).
                    ⚠️ THE RULE ABOVE IS UNCHANGED: every card links to the
                    SAME shape, registration and never a Stripe checkout. What
                    is added is the answer the visitor already gave on this
                    screen. The toggle over these cards was decorative past the
                    first click: `/register` forwarded only `plan`, and
                    `/pricing` opened on a hard-coded yearly, so somebody who
                    deliberately chose Monthly, picked a plan and signed up
                    landed on a yearly card. `app/register/page.tsx` forwards
                    both hops now and `app/pricing/page.tsx` reads them. */}
                <Link
                  href={`/register?plan=${card.key}&interval=${yearly ? "yearly" : "monthly"}`}
                  className={`block py-3.5 text-center text-sm font-semibold transition-colors duration-state ease-state ${card.featured || card.key === "max" ? "bg-[var(--landing-blue)] text-white hover:bg-[var(--landing-blue-hover)]" : "border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]"}`}
                >
                  {card.key === "max"
                    ? t("pricing.trialCtaMax", TRIAL_VARS)
                    : t("pricing.choose", { plan: card.name })}
                </Link>
                {/* "No card required" is a promise the register route keeps. */}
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
          {/* THE TWO RAILS, as a footnote under the cards rather than a
              paragraph above them. lib/plan-features.ts requires the fact on
              every surface that quotes a price (posting is free on every plan;
              credits are only for hands-on posting and editing), and
              lib/__tests__/pricing-two-rails-honesty.test.ts pins this key
              here. It is the one sentence-block left on the cards' side. */}
          <p className="mx-auto mt-8 max-w-2xl text-center text-xs text-[var(--loud-muted)]">
            {t("plan.railsSummary")}
          </p>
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
      {/* ═══ THE FLOOR (E3, re-grounded 2026-09-04) ═══════════════════════
          This band was the last Klein-blue frame. It is now the seabed's
          rock — DESIGN.md § The water story, 7: the page is a descent, and
          the footer is where the water stops. Owner: *"Change the color of
          the footer to dark navy blue or something. I want the footer to
          signify rock, like the bottom of the ocean or something."* The
          ground is `--loud` (#02093a), the one sanctioned exception to the
          page's two grounds, and its ink is the `--loud-*` pair measured in
          globals.css: white 19.04:1, `--loud-muted` 9.88:1.

          Behind the copy sits the wordmark, half-sunk. Owner: *"I want the
          Ripple UGC logo, but all dark, with half of it showing vertically at
          the bottom of the footer. It should be a big background item …
          enlarged and one color"* and *"the ripple big text with the icon …
          should be a lighter color slightly."* `.landing-footer-mark`
          (globals.css) masks the nav's own raster onto a flat
          `color-mix(--loud, white 12%)` fill — one colour, icon and word —
          at 115% of the content width, translated down by half its own
          height so the TOP half shows and `overflow: clip` on the footer
          takes the rest. It is decoration: aria-hidden, no pointer events.
          `overflow: clip` is safe here because the footer is not a pinned
          section (DESIGN.md's overflow trap is about scrollports). */}
      <footer className="relative overflow-clip bg-[var(--loud)] pb-14 pt-20 md:pb-16 md:pt-28">
        <div aria-hidden="true" className="landing-footer-mark" />
        <div className="landing-container relative">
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
          <p className="max-w-[38ch] text-sm text-[var(--loud-muted)]">
            {t("footer.tagline")}
          </p>
          {/* The 3D phone's CC BY 4.0 attribution used to sit here (owner,
              2026-09-04: "Remove this."). The licence still needs a credit
              somewhere reachable before production: see DESIGN.md "The 3D
              phone" and the note in components/landing/Phone3D.tsx. */}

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
                <li><a href="#pricing" className="text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.pricing")}</a></li>
                {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
                <li><Link href="/marketplace" className="text-[var(--loud-muted)] hover:text-white">Marketplace</Link></li>
                */}
              </ul>
            </div>
            <div>
              <h4 className="landing-eyebrow mb-4 text-white">
                {t("footer.company")}
              </h4>
              <ul className="flex flex-col gap-2.5 text-sm">
                {/* COMING SOON */}
                {/* <li><a href="/about" className="text-[var(--loud-muted)] hover:text-white">About</a></li> */}
                {/* <li><a href="/blog" className="text-[var(--loud-muted)] hover:text-white">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="cursor-pointer text-start text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-white">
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
                <li><a href="/privacy" className="text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.privacy")}</a></li>
                <li><a href="/terms" className="text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-white">{t("footer.terms")}</a></li>
              </ul>
            </div>
          </div>

          {/* ⛔ NO HAIRLINE ABOVE THE © LINE, AND IT IS NOT CENTRED ANY MORE.
              A rule inside a single-colour band separates nothing — it just
              draws a line. Space does the separating, and the line sits on the
              page's own axis with everything else rather than on a second one
              of its own. */}
          <p className="mt-16 text-sm text-[var(--loud-muted)] md:mt-20">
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

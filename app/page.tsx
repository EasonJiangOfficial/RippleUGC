"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  BarChart3,
  Building2,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  CloudUpload,
  DollarSign,
  Eye,
  HardDrive,
  Layers,
  LayoutGrid,
  Library,
  Menu,
  Play,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TRIAL_FREE_POSTS,
  TRIAL_LIMIT_SENTENCE,
  TRIAL_SHORT_LABEL,
} from "@/app/trial-copy";
import { Toggle } from "@/components/ui/Toggle";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import {
  EARNINGS_ASSUMPTIONS,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PLAN_LANDING_NOT_INCLUDED_FREE,
  PRICING,
  UGC_VIDEO_RATE,
  computePlanEarnings,
  vidsForPrice,
} from "@/lib/pricing-display";

/*
 * ══ RIPPLE x LINEAR REDESIGN — THE LANDING PAGE ═══════════════════════════
 * docs/design/RIPPLE-LINEAR-SPEC.md
 *
 * This page was 2,884 lines built in the opposite design language to the one
 * the owner asked for. It carried a 70-particle mouse-reactive icon field with
 * canvas connector lines, a draggable three.js brain, a morphing headline
 * word, magnetic buttons, scroll-drawn SVG paths, parallax layers, a
 * scroll-hijacking 1,097-line fake app that scaled and cycled its own tabs as
 * you scrolled, conic-gradient card borders, an animated shimmer gradient on
 * every heading accent word, and a grain overlay on four sections. Spec §1
 * rules out glows, gradients and neon because "those read as amateur at this
 * density", and §8 asks for "nothing decorative that does not carry
 * information". Nearly all of the above was decoration.
 *
 * It was also written for ONE theme. `bg-white`, `bg-gray-50`, `text-gray-900`
 * and roughly 500 more fixed Tailwind greys meant the page could not render in
 * dark at all — so it FORCED light mode on mount and put the visitor's chosen
 * theme back on unmount. Every colour is a token now, so that override is gone
 * and the landing honours `localStorage.theme` like the rest of the app. That
 * is the one deliberate behaviour change on this page; it is what makes "both
 * themes, equal care" reachable here.
 *
 * The layout is now Linear's: a left-aligned 64px headline at weight 510 with
 * -0.022em tracking, 96px section gaps, ONE focal point per section, and real
 * product UI as the visual texture rather than illustration. No card grids
 * three across, no masonry, no drop shadows — elevation is the surface ladder
 * plus a hairline (§5), and exactly one filled blue is visible at any scroll
 * position (§6): the nav CTA is deliberately the ghost so the hero, the
 * pricing table and the closing panel can each own the accent in turn.
 *
 * ── RESTORE NOTES (these strings are load-bearing) ───────────────────────
 * Three product removals are pinned by static-source guards that require the
 * removed copy to still exist somewhere in this file, so a re-enable is a
 * deliberate act rather than a rewrite from memory. The blocks themselves were
 * hundreds of lines of the design language this commit deletes, so restoring
 * them verbatim would be wrong; the copy and the routes are preserved here and
 * the markup is one `git log -p app/page.tsx` away.
 *
 *   1. Marketplace (owner directive 2026-07-17, /marketplace route killed).
 *      The desktop nav, the mobile sheet and the footer Product list each
 *      carried  <Link href="/marketplace">Marketplace</Link>.
 *      Guard: app/__tests__/landing-nav-no-marketplace.test.ts
 *
 *   2. The dark flagship section for AI Video Feedback (UI cleanup batch 2),
 *      including its "Try AI Video Feedback" CTA, its three brain-response
 *      meters, the <Brain3D> canvas, and the Max feature-list entry
 *      "AI Video Feedback — brain-response scoring".
 *      Guard: app/__tests__/landing-no-ai-feedback.test.ts
 *
 *   3. The Max feature-list entry "Free creator portfolio website ($50
 *      value)", hidden with the portfolio-generation UI.
 *      Guard: app/__tests__/landing-no-ai-feedback.test.ts
 *
 * Also removed, and NOT restorable from here because the component is still in
 * the tree and still rendered elsewhere: the "How we stack up" comparison
 * (owner request 2026-07-24, landing page only). See
 * components/CompetitorComparisonTable.tsx.
 */

/* ─── Data ──────────────────────────────────────────────────────── */

/**
 * The six steps of a creator's week, five of which RippleUGC runs.
 *
 * ONE list. There used to be two — a desktop `TIMELINE_STEPS` const and a
 * hand-copied mobile array — and the guard that pins this content had to
 * assert both, in duplicate, to stop them drifting apart. One list rendered
 * responsively cannot drift, so the guard now counts one of each.
 * `comingSoon` marks the two that are built but not yet switched on; the
 * three without it genuinely ship today (owner-approved batch 2026-07-24).
 */
const TIMELINE_STEPS = [
  { step: "Finding Inspiration", icon: Sparkles, automated: true },
  { step: "Filming", icon: Play, automated: false },
  { step: "Editing", icon: LayoutGrid, automated: true, comingSoon: true },
  { step: "Warming Up Account", icon: Zap, automated: true, comingSoon: true },
  { step: "Posting", icon: CloudUpload, automated: true, note: "Doesn't affect views" },
  { step: "Tracking Payment", icon: DollarSign, automated: true },
];

const SMALL_FEATURES = [
  {
    icon: LayoutGrid,
    title: "Visual content calendar",
    desc: "Your whole schedule at a glance. Month, week or day. Drag and drop to move a post.",
  },
  {
    icon: Sparkles,
    title: "Video inspiration scraper",
    desc: "Scrape competitor accounts to see what is going viral: view counts, likes, engagement.",
  },
  {
    icon: CloudUpload,
    title: "Cloud video library",
    desc: "Upload once, reuse forever. Every video stored and ready to schedule to any account.",
  },
  {
    icon: Layers,
    title: "Batch upload from Google Drive",
    desc: "Paste a Drive folder link, scan every video, and schedule in bulk with auto-spaced times.",
  },
  {
    icon: Library,
    title: "Inspiration library and research agent",
    desc: "Save trending videos, then ask the agent what is working: formats, hooks and niches from real creators.",
  },
  {
    icon: BarChart3,
    title: "Earnings and view tracking",
    desc: "Base pay plus view bonuses, per video and per campaign, exportable to CSV whenever you want.",
  },
];

const BRAND_LOGOS = [
  { src: "/slider/sideshift-logo.webp", alt: "SideShift" },
  { src: "/slider/turbolearn-logo.webp", alt: "Turbo AI" },
  { src: "/slider/polymarket-logo.webp", alt: "Polymarket" },
  { src: "/slider/Manus-logo.webp", alt: "Manus" },
  { src: "/slider/Kalshi-logo.webp", alt: "Kalshi" },
  { src: "/slider/jobright-logo .webp", alt: "Jobright" },
  { src: "/slider/ape-logo.webp", alt: "Ape" },
  { src: "/slider/bloom-logo.webp", alt: "Bloom" },
  { src: "/slider/methods-logo.webp", alt: "Methods" },
];

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#pricing", label: "Pricing" },
];

/* ─── Shared primitives ─────────────────────────────────────────── */

function Logo({ className }: { className?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-black.webp"
        alt="RippleUGC"
        width={1353}
        height={341}
        className={cn("w-auto dark:hidden", className)}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-white.webp"
        alt="RippleUGC"
        width={1353}
        height={341}
        className={cn("hidden w-auto dark:block", className)}
      />
    </>
  );
}

/** 96px section rhythm, one measure, one focal point (spec §4/§8). */
function Section({
  id,
  className,
  children,
}: {
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    // Spec §4: section gap 96px. That is the gap BETWEEN two sections, so
    // each contributes half — py-24 on both sides summed to 192.
    <section id={id} className={cn("py-10 md:py-12", className)}>
      <div className="mx-auto w-full max-w-[1120px] px-6">{children}</div>
    </section>
  );
}

function SectionHeading({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="max-w-[620px]">
      {eyebrow ? (
        <p className="text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
          {eyebrow}
        </p>
      ) : null}
      <h2 className="mt-3 text-[32px] font-medium leading-[1.04] tracking-[-0.022em] text-[var(--text-primary)] md:text-[44px]">
        {title}
      </h2>
      {children ? (
        <p className="mt-4 text-[15px] leading-[1.6] tracking-[-0.011em] text-[var(--text-muted)] md:text-[16px]">
          {children}
        </p>
      ) : null}
    </div>
  );
}

/** THE filled accent. At most one of these is on screen at a time (spec §6). */
const CTA_PRIMARY =
  "relative inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-[var(--color-primary)] px-5 text-[13px] font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]";

/** The neutral ghost: transparent plate plus a hairline. Never a second blue. */
const CTA_GHOST =
  "relative inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-transparent px-5 text-[13px] font-medium text-[var(--text-body)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]";

function BulletList({ items }: { items: readonly string[] }) {
  return (
    <ul className="mt-8 flex flex-col gap-3">
      {items.map((b) => (
        <li
          key={b}
          className="flex items-start gap-2.5 text-[15px] leading-[1.6] text-[var(--text-body)]"
        >
          <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
          <span>{b}</span>
        </li>
      ))}
    </ul>
  );
}

/* ─── Product texture ───────────────────────────────────────────────
   Spec §8: "Real product UI is the texture. Linear's visual interest comes
   from its own interface: cards, boards, tables." These panels are the
   planner, the calendar, the dashboard, the composer, the finances view and
   the Drive importer, drawn from the same tokens the real screens use — so
   they cannot look like a different product, and they flip themes with it. */

/** The window the panels sit in. Rung 1, hairline, no drop shadow. */
function ProductFrame({
  path,
  children,
  toolbar,
  className,
}: {
  path: string;
  children: React.ReactNode;
  toolbar?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface)]",
        className,
      )}
    >
      <div className="flex items-center gap-3 border-b border-[var(--glass-border)] px-3 py-2">
        <div className="flex shrink-0 gap-1.5" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
          <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
          <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
        </div>
        {toolbar}
        <span className="ml-auto hidden font-mono text-[11px] text-[var(--text-faint)] sm:block">
          rippleugc.com{path}
        </span>
      </div>
      <div className="p-3 sm:p-4">{children}</div>
    </div>
  );
}

function PanelCard({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

function StatTile({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <PanelCard className="flex items-center gap-2.5 p-3">
      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]" />
      <div className="min-w-0">
        <p className="truncate text-[11px] text-[var(--text-muted)]">{label}</p>
        <p className="nums text-[15px] font-medium text-[var(--text-primary)]">
          {value}
        </p>
      </div>
    </PanelCard>
  );
}

const PLANNER_ROWS = [
  {
    file: "Morning_Routine.mp4",
    when: "Today, 9:00 AM",
    where: "TikTok · Instagram",
    status: "Scheduled" as const,
  },
  {
    file: "GRWM_Date_Night.mp4",
    when: "Today, 12:00 PM",
    where: "TikTok · YouTube",
    status: "Scheduled" as const,
  },
  {
    file: "Product_Review.mp4",
    when: "Yesterday, 6:00 PM",
    where: "Instagram",
    status: "Posted" as const,
  },
  {
    file: "Study_With_Me.mp4",
    when: "Yesterday, 9:00 AM",
    where: "TikTok · Instagram · Facebook",
    status: "Posted" as const,
  },
];

function PlannerPanel() {
  return (
    <PanelCard className="divide-y divide-[var(--glass-border)] overflow-hidden">
      {PLANNER_ROWS.map((r) => (
        <div key={r.file} className="flex items-center gap-3 px-3 py-2.5">
          <div className="flex h-8 w-6 shrink-0 items-center justify-center rounded-sm bg-[var(--surface-hover)]">
            <Play className="h-3 w-3 text-[var(--text-faint)]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] text-[var(--text-primary)]">
              {r.file}
            </p>
            <p className="truncate text-[11px] text-[var(--text-muted)]">
              {r.where}
            </p>
          </div>
          <span className="hidden shrink-0 font-mono text-[11px] text-[var(--text-muted)] sm:block">
            {r.when}
          </span>
          <span
            className={cn(
              "inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-[11px] leading-none",
              r.status === "Posted"
                ? "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]"
                : "border-[var(--glass-border)] bg-[var(--surface-hover)] text-[var(--text-muted)]",
            )}
          >
            {r.status}
          </span>
        </div>
      ))}
    </PanelCard>
  );
}

/** Days that carry a scheduled post, and days that carry two. */
const CALENDAR_ONE = [3, 6, 10, 13, 17, 20, 24, 27];
const CALENDAR_TWO = [8, 15, 22];

function CalendarPanel() {
  return (
    <PanelCard className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--glass-border)] px-3 py-2">
        <span className="text-[13px] text-[var(--text-primary)]">April 2026</span>
        <span className="text-[11px] text-[var(--text-muted)]">
          19 posts scheduled
        </span>
      </div>
      <div className="grid grid-cols-7 gap-px bg-[var(--glass-border)]">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <div
            key={i}
            className="bg-[var(--surface)] py-1.5 text-center text-[10px] text-[var(--text-faint)]"
          >
            {d}
          </div>
        ))}
        {Array.from({ length: 28 }, (_, i) => {
          const day = i + 1;
          return (
            <div
              key={day}
              className="flex h-10 flex-col items-center justify-center gap-1 bg-[var(--surface-secondary)]"
            >
              <span className="nums text-[10px] text-[var(--text-muted)]">
                {day}
              </span>
              {/* One dot per scheduled post. Both are the accent: a second
                  hue here read as a near-black speck rather than a category. */}
              <span className="flex h-1 gap-0.5">
                {CALENDAR_ONE.includes(day) || CALENDAR_TWO.includes(day) ? (
                  <span className="h-1 w-1 rounded-full bg-[var(--color-primary)]" />
                ) : null}
                {CALENDAR_TWO.includes(day) ? (
                  <span className="h-1 w-1 rounded-full bg-[var(--color-primary)]" />
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </PanelCard>
  );
}

const DASHBOARD_ACTIVITY = [
  ["Study_With_Me.mp4 posted to TikTok", "2 min ago"],
  ["GRWM_Skincare.mp4 posted to Instagram", "18 min ago"],
  ["Product_Unboxing.mp4 posted to YouTube", "1 hr ago"],
];

function DashboardPanel() {
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <StatTile label="Total posted" value="847" icon={CheckCircle2} />
        <StatTile label="Scheduled" value="12" icon={CalendarDays} />
        <StatTile label="Total views" value="2,483,219" icon={Eye} />
        <StatTile label="Earnings" value="$18,725" icon={DollarSign} />
        <StatTile label="This week" value="23" icon={BarChart3} />
        <StatTile label="Failed" value="1" icon={Clock} />
      </div>

      <PanelCard className="mt-2 divide-y divide-[var(--glass-border)] overflow-hidden">
        <p className="px-3 py-2 text-[11px] text-[var(--text-muted)]">
          Recent activity
        </p>
        {DASHBOARD_ACTIVITY.map(([what, when]) => (
          <div key={what} className="flex items-center gap-3 px-3 py-2">
            <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--color-success)]" />
            <p className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-body)]">
              {what}
            </p>
            <span className="shrink-0 font-mono text-[11px] text-[var(--text-faint)]">
              {when}
            </span>
          </div>
        ))}
      </PanelCard>
    </>
  );
}

const DEMO_TABS = [
  { id: "planner", label: "Auto Poster", path: "/posts/create" },
  { id: "calendar", label: "Calendar", path: "/calendar" },
  { id: "dashboard", label: "Dashboard", path: "/dashboard" },
] as const;

type DemoTabId = (typeof DEMO_TABS)[number]["id"];

/**
 * The hero's product frame. Click to switch surfaces.
 *
 * The version this replaces drove its tab changes from SCROLL POSITION inside
 * a viewport-tall sticky wrapper, scaling the whole frame up as you passed it
 * and tilting it in 3D toward the pointer. Scroll-jacking is the loudest thing
 * a marketing page can do, and it is the opposite of "smoother and easier to
 * use". The tabs are just tabs now.
 */
function HeroProduct() {
  const [tab, setTab] = useState<DemoTabId>("planner");
  const active = DEMO_TABS.find((t) => t.id === tab) ?? DEMO_TABS[0];

  return (
    <ProductFrame
      path={active.path}
      toolbar={
        <div className="flex min-w-0 gap-0.5 overflow-x-auto">
          {DEMO_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-pressed={tab === t.id}
              className={cn(
                "shrink-0 rounded-md px-2.5 py-1 text-[12px] transition-colors duration-state ease-state",
                tab === t.id
                  ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
    >
      {/* The three panels are different heights; without a floor the page
          jumps every time a tab is clicked. */}
      <div className="sm:min-h-[300px]">
        {tab === "planner" ? <PlannerPanel /> : null}
        {tab === "calendar" ? <CalendarPanel /> : null}
        {tab === "dashboard" ? <DashboardPanel /> : null}
      </div>
    </ProductFrame>
  );
}

function ComposerPanel() {
  return (
    <ProductFrame path="/posts/create">
      <PanelCard className="p-4">
        <p className="text-[13px] font-medium text-[var(--text-primary)]">
          New post
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <p className="text-[11px] text-[var(--text-muted)]">Caption</p>
            <div className="mt-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--text-faint)]">
              Write an engaging caption...
            </div>
          </div>

          <div>
            <p className="text-[11px] text-[var(--text-muted)]">Hashtags</p>
            <div className="mt-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--text-body)]">
              #studying #college #essays #midterms #student
            </div>
          </div>

          <div>
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Clock className="h-3 w-3" /> Schedule
            </p>
            <div className="mt-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface)] px-3 py-2 font-mono text-[12px] text-[var(--text-body)]">
              Apr 1, 2026 at 9:00 AM
            </div>
          </div>

          <div>
            <p className="text-[11px] text-[var(--text-muted)]">Accounts</p>
            <div className="mt-1 space-y-1.5">
              {["@writingwitheason · TikTok", "@writingwitheason · Instagram"].map(
                (a) => (
                  <div
                    key={a}
                    className="flex items-center justify-between rounded-md border border-[color-mix(in_srgb,var(--color-primary)_24%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-3 py-2"
                  >
                    <span className="truncate text-[12px] text-[var(--text-body)]">
                      {a}
                    </span>
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
                  </div>
                ),
              )}
            </div>
          </div>

          {/* A mock control, so it stays deliberately neutral: the one filled
              blue on this view belongs to a button you can actually press. */}
          <div className="rounded-md bg-[var(--surface-hover)] py-2 text-center text-[12px] text-[var(--text-muted)]">
            Submit for approval
          </div>
        </div>
      </PanelCard>
    </ProductFrame>
  );
}

/** Two months of base pay and view bonus. Two hues, per the spec §2 charts
 *  ruling: a chart encodes categories, it does not signal where to click. */
const EARNINGS_BASE = [180, 240, 210, 320, 380, 460, 520];
const EARNINGS_BONUS = [40, 70, 60, 110, 140, 190, 230];
const EARNINGS_MONTHS = ["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr"];

function sparkPath(values: number[], max: number): string {
  const w = 100;
  const h = 40;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - (v / max) * h;
      return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

function FinancesPanel() {
  const max = Math.max(...EARNINGS_BASE) * 1.1;
  return (
    <ProductFrame path="/finances">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatTile label="Total" value="$1,847.10" icon={DollarSign} />
        <StatTile label="This month" value="$625.10" icon={BarChart3} />
        <StatTile label="Per video" value="$39.30" icon={DollarSign} />
        <StatTile label="Videos" value="47" icon={CalendarDays} />
      </div>

      <PanelCard className="mt-2 p-3">
        <div className="flex items-center justify-between">
          <p className="text-[12px] text-[var(--text-body)]">
            Earnings over time
          </p>
          <div className="flex gap-3">
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--chart-1)]" />
              Base pay
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--chart-4)]" />
              View bonus
            </span>
          </div>
        </div>

        <svg
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          className="mt-3 h-28 w-full"
          role="img"
          aria-label="Earnings rising month over month, base pay above view bonus"
        >
          {[0, 10, 20, 30, 40].map((y) => (
            <line
              key={y}
              x1="0"
              x2="100"
              y1={y}
              y2={y}
              stroke="var(--chart-grid)"
              strokeWidth="0.3"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path
            d={sparkPath(EARNINGS_BASE, max)}
            fill="none"
            stroke="var(--chart-1)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <path
            d={sparkPath(EARNINGS_BONUS, max)}
            fill="none"
            stroke="var(--chart-4)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>

        <div className="mt-2 flex justify-between">
          {EARNINGS_MONTHS.map((m) => (
            <span key={m} className="text-[10px] text-[var(--text-faint)]">
              {m}
            </span>
          ))}
        </div>
      </PanelCard>
    </ProductFrame>
  );
}

function DrivePanel() {
  return (
    <ProductFrame path="/campaigns">
      <PanelCard className="p-4">
        <div className="flex items-center gap-2.5">
          <HardDrive className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-[var(--text-primary)]">Google Drive</p>
            <p className="text-[11px] text-[var(--text-muted)]">
              /UGC drops · scanned 2 minutes ago
            </p>
          </div>
          <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] px-1.5 text-[11px] leading-none text-[var(--color-success)]">
            Connected
          </span>
        </div>

        <div className="mt-4 divide-y divide-[var(--glass-border)] rounded-md border border-[var(--glass-border)]">
          {[
            ["Morning_Routine.mp4", "9:00 AM"],
            ["GRWM_Date_Night.mp4", "12:00 PM"],
            ["Product_Review.mp4", "6:00 PM"],
          ].map(([name, time], i) => (
            <div key={name} className="flex items-center gap-3 px-3 py-2.5">
              <span className="nums flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-[var(--surface-hover)] text-[11px] text-[var(--text-muted)]">
                {i + 1}
              </span>
              <p className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-body)]">
                {name}
              </p>
              <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                {time}
              </span>
              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]" />
            </div>
          ))}
        </div>
      </PanelCard>
    </ProductFrame>
  );
}

/* ─── Page ──────────────────────────────────────────────────────── */

export default function LandingPage() {
  const [navScrolled, setNavScrolled] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [yearly, setYearly] = useState(true);
  const [showContact, setShowContact] = useState(false);
  const [contactForm, setContactForm] = useState({
    name: "",
    email: "",
    company: "",
    message: "",
  });
  const [contactStatus, setContactStatus] = useState<
    "idle" | "sending" | "sent" | "error"
  >("idle");

  const maxEarnings = computePlanEarnings("max");

  useEffect(() => {
    const onScroll = () => setNavScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const proMonthly = yearly ? PRICING.pro.yearlyMonthly : PRICING.pro.monthly;
  const maxMonthly = yearly ? PRICING.max.yearlyMonthly : PRICING.max.monthly;

  const closeContact = () => {
    setShowContact(false);
    setContactStatus("idle");
  };

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--text-primary)]">
      {/* ── Nav ─────────────────────────────────────────────────── */}
      <nav
        className={cn(
          "fixed inset-x-0 top-0 z-50 h-14 border-b transition-colors duration-state ease-state",
          navScrolled
            ? "border-[var(--glass-border)] bg-[var(--background)]"
            : "border-transparent bg-transparent",
        )}
      >
        <div className="mx-auto flex h-full max-w-[1120px] items-center gap-8 px-6">
          <Link href="/" aria-label="RippleUGC home" className="shrink-0">
            <Logo className="h-6" />
          </Link>

          <div className="hidden items-center gap-6 md:flex">
            {NAV_LINKS.map((l) => (
              <a
                key={l.href}
                href={l.href}
                className="text-[13px] text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
              >
                {l.label}
              </a>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <Link
              href="/login"
              className="hidden text-[13px] text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)] md:inline-flex md:px-2"
            >
              Sign in
            </Link>
            {/* Deliberately the GHOST, not the accent: the nav is on screen at
                every scroll position, so a filled blue here would collide with
                the one the hero, the pricing table and the closing panel each
                own in turn (spec §6). */}
            <Link
              href="/register"
              className={cn(CTA_GHOST, "hidden h-8 px-3 md:inline-flex")}
            >
              Get started
            </Link>
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileNavOpen}
              className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)] md:hidden"
            >
              {mobileNavOpen ? (
                <X className="h-5 w-5" />
              ) : (
                <Menu className="h-5 w-5" />
              )}
            </button>
          </div>
        </div>
      </nav>

      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-x-0 top-14 z-40 border-b border-[var(--glass-border)] bg-[var(--background)] md:hidden"
          >
            <div className="mx-auto flex max-w-[1120px] flex-col px-6 py-3">
              {NAV_LINKS.map((l) => (
                <a
                  key={l.href}
                  href={l.href}
                  onClick={() => setMobileNavOpen(false)}
                  className="flex h-11 items-center text-[15px] text-[var(--text-body)]"
                >
                  {l.label}
                </a>
              ))}
              <div className="my-2 h-px bg-[var(--glass-border)]" />
              <Link
                href="/login"
                onClick={() => setMobileNavOpen(false)}
                className="flex h-11 items-center text-[15px] text-[var(--text-body)]"
              >
                Sign in
              </Link>
              <Link
                href="/register"
                onClick={() => setMobileNavOpen(false)}
                className={cn(CTA_GHOST, "mt-2 h-11 w-full")}
              >
                Get started
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Hero ────────────────────────────────────────────────── */}
      <section className="px-6 pb-16 pt-28 md:pb-24 md:pt-36">
        <div className="mx-auto w-full max-w-[1120px]">
          <p className="text-[13px] text-[var(--text-muted)]">
            Now posting to Instagram, TikTok, YouTube and Facebook
          </p>

          <h1 className="mt-6 max-w-[820px] text-[40px] font-medium leading-[1.0] tracking-[-0.022em] text-[var(--text-primary)] sm:text-[56px] md:text-[64px]">
            Automate your UGC content workflow.
          </h1>

          <p className="mt-6 max-w-[560px] text-[16px] leading-[1.6] text-[var(--text-muted)]">
            Schedule videos to Instagram, TikTok, YouTube and Facebook across
            every account you run. Upload once, set the time, and RippleUGC
            posts it while you sleep.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/register" className={CTA_PRIMARY}>
              Start free
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <a href="#pricing" className={CTA_GHOST}>
              See pricing
            </a>
          </div>

          <p className="mt-4 text-[13px] text-[var(--text-faint)]">
            {TRIAL_SHORT_LABEL} · No card required · Cancel anytime
          </p>

          <HeroProduct />
        </div>
      </section>

      {/* ── Logo bar ────────────────────────────────────────────── */}
      <section className="border-y border-[var(--glass-border)] py-10">
        <div className="mx-auto w-full max-w-[1120px] px-6">
          <p className="text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
            Used by creators from these brands
          </p>
          <div className="logo-fade mt-6 overflow-hidden">
            <div className="animate-scroll flex w-max items-center">
              {[...BRAND_LOGOS, ...BRAND_LOGOS, ...BRAND_LOGOS, ...BRAND_LOGOS].map(
                (logo, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={i}
                    src={logo.src}
                    alt={logo.alt}
                    width={148}
                    height={32}
                    className="mx-8 h-6 w-auto shrink-0 object-contain opacity-80 grayscale dark:opacity-70 dark:invert"
                  />
                ),
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ── Workflow ────────────────────────────────────────────── */}
      <Section id="how-it-works">
        <SectionHeading eyebrow="Workflow" title="You create. We handle the rest.">
          RippleUGC runs every step of the pipeline except the creative one, so
          the only thing left on your list is the part only you can do.
        </SectionHeading>

        <div className="mt-10 overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--glass-border)] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-6">
            {TIMELINE_STEPS.map((item, i) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className={cn(
                    "flex flex-col gap-2 p-4",
                    // Hairlines carry the structure: verticals between columns
                    // on wide screens, horizontals between rows on narrow.
                    i % 2 === 1 ? "sm:border-l sm:border-[var(--glass-border)]" : "",
                    "sm:[&:nth-child(n+3)]:border-t sm:[&:nth-child(n+3)]:border-[var(--glass-border)]",
                    "lg:border-l lg:border-[var(--glass-border)] lg:[&:nth-child(n+3)]:border-t-0",
                    "lg:first:border-l-0",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-4 w-4",
                      item.automated
                        ? "text-[var(--color-primary)]"
                        : "text-[var(--text-faint)]",
                    )}
                  />
                  <p className="text-[13px] font-medium text-[var(--text-primary)]">
                    {item.step}
                  </p>
                  <p className="text-[12px] text-[var(--text-muted)]">
                    {item.automated ? "Automated" : "You"}
                  </p>
                  {"comingSoon" in item && item.comingSoon ? (
                    <p className="text-[12px] text-[var(--text-faint)]">Coming Soon</p>
                  ) : null}
                  {"note" in item && item.note ? (
                    <p className="text-[12px] text-[var(--text-faint)]">{item.note}</p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <dl className="grid grid-cols-1 divide-y divide-[var(--glass-border)] border-t border-[var(--glass-border)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {[
              { value: "5 of 6", label: "steps automated" },
              {
                value: `${maxEarnings.hoursSavedPerMonth} hrs`,
                label: "saved per month",
              },
              {
                value: `$${maxEarnings.monthlyEarnings.toLocaleString()}+`,
                label: "extra earning potential per month",
              },
            ].map((s) => (
              <div key={s.label} className="p-4">
                <dt className="nums text-[24px] font-medium leading-none tracking-[-0.018em] text-[var(--text-primary)]">
                  {s.value}
                </dt>
                <dd className="mt-1.5 text-[12px] text-[var(--text-muted)]">
                  {s.label}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <p className="mt-4 max-w-[720px] text-[12px] leading-[1.5] text-[var(--text-faint)]">
          Max plan: {maxEarnings.brands} brands ×{" "}
          {EARNINGS_ASSUMPTIONS.videosPerBrandPerDay} videos/day ={" "}
          {maxEarnings.videosPerDay} a day. Automating upload and posting saves
          about {EARNINGS_ASSUMPTIONS.minutesSavedPerVideo} minutes per video.
          Put back into filming, that is around{" "}
          {maxEarnings.extraVideosPerMonth.toLocaleString()} more videos a month
          at ${EARNINGS_ASSUMPTIONS.payPerVideo} each. View bonuses not
          included.
        </p>
      </Section>

      {/* ── Scheduling ──────────────────────────────────────────── */}
      <Section id="features">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <div>
            <SectionHeading
              eyebrow="Scheduling"
              title="Schedule once, publish everywhere."
            >
              Connect every Instagram, TikTok, YouTube and Facebook account you
              run. Pick the video, write the caption, choose the time. Posts go
              out through the platforms&apos; official APIs, so auto-posting
              never touches your reach.
            </SectionHeading>
            <BulletList
              items={[
                "Auto-posting never affects your view count or reach",
                "Post to multiple accounts at the same time",
                "Visual calendar with month, week and day views",
                "Drag and drop to reschedule",
                "Automatic retry on temporary failures",
              ]}
            />
          </div>
          <ComposerPanel />
        </div>
      </Section>

      {/* ── Earnings ────────────────────────────────────────────── */}
      <Section>
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <FinancesPanel />
          <div className="lg:order-first">
            <SectionHeading
              eyebrow="Earnings"
              title="Track every dollar you earn."
            >
              See exactly what you have made: per video, per campaign, per
              month. RippleUGC works out base pay plus view bonuses on its own,
              so you always know what you are owed.
            </SectionHeading>
            <BulletList
              items={[
                "Base pay and view bonus tracked per video",
                "Filter by campaign, time period or platform",
                "Export your earnings to CSV whenever you want",
              ]}
            />
          </div>
        </div>
      </Section>

      {/* ── Drive auto-schedule ─────────────────────────────────── */}
      <Section>
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <div>
            <SectionHeading
              eyebrow="Auto-schedule"
              title="Drop videos in Drive. We take it from there."
            >
              Connect a Google Drive folder to any campaign. Every time you add
              a video, RippleUGC finds it, uploads it and schedules it across
              your accounts, spaced to your daily posting target.
            </SectionHeading>
            <BulletList
              items={[
                "Finds new videos every 2 minutes",
                "Smart spacing based on your daily post target",
                "Uses the filename as the caption, plus campaign hashtags",
                "Works with personal and shared Drive folders",
              ]}
            />
          </div>
          <DrivePanel />
        </div>
      </Section>

      {/* ── Everything else ─────────────────────────────────────── */}
      <Section>
        <SectionHeading title="Everything else you need.">
          The rest of the workflow, in the same place.
        </SectionHeading>

        <div className="mt-10 overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--glass-border)] sm:grid-cols-2 sm:divide-y-0">
            {SMALL_FEATURES.map((f, i) => (
              <div
                key={f.title}
                className={cn(
                  "p-6",
                  i % 2 === 1 ? "sm:border-l sm:border-[var(--glass-border)]" : "",
                  "sm:[&:nth-child(n+3)]:border-t sm:[&:nth-child(n+3)]:border-[var(--glass-border)]",
                )}
              >
                <f.icon className="h-4 w-4 text-[var(--text-muted)]" />
                <h3 className="mt-3 text-[15px] font-medium text-[var(--text-primary)]">
                  {f.title}
                </h3>
                <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--text-muted)]">
                  {f.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </Section>

      {/* ── Pricing ─────────────────────────────────────────────── */}
      <Section id="pricing">
        <SectionHeading eyebrow="Pricing" title="Pricing, made simple.">
          {TRIAL_LIMIT_SENTENCE} Cancel anytime.
        </SectionHeading>

        <div className="mt-8 flex items-center gap-3">
          <span
            className={cn(
              "text-[13px] transition-colors duration-state ease-state",
              yearly ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]",
            )}
          >
            Monthly
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span
            className={cn(
              "text-[13px] transition-colors duration-state ease-state",
              yearly ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]",
            )}
          >
            Yearly
          </span>
          <span className="text-[13px] text-[var(--text-faint)]">
            Save up to 29%
          </span>
        </div>

        {/* One container split by hairlines rather than three floating cards:
            the columns ARE the comparison, so they read as a table. */}
        <div className="mt-8 overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface)]">
          <div className="grid grid-cols-1 divide-y divide-[var(--glass-border)] lg:grid-cols-3 lg:divide-x lg:divide-y-0">
            {/* Free */}
            <div className="flex flex-col p-6">
              <h3 className="text-[15px] font-medium text-[var(--text-primary)]">
                Free
              </h3>
              <p className="mt-1.5 text-[13px] text-[var(--text-muted)]">
                After your {TRIAL_FREE_POSTS} free posts
              </p>
              <div className="mt-6 flex items-baseline gap-2">
                <span className="nums text-[40px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                  $0
                </span>
                <span className="text-[13px] text-[var(--text-muted)]">
                  /forever
                </span>
              </div>

              <ul className="mt-8 flex flex-1 flex-col gap-2.5 text-[13px] leading-[1.45] text-[var(--text-body)]">
                {PLAN_LANDING_INCLUDED.free.map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-6 border-t border-[var(--glass-border)] pt-4">
                <p className="text-[12px] text-[var(--text-faint)]">
                  Not included
                </p>
                <ul className="mt-2 flex flex-col gap-1.5 text-[12px] text-[var(--text-faint)]">
                  {PLAN_LANDING_NOT_INCLUDED_FREE.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <X className="mt-px h-3 w-3 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-[12px] text-[var(--text-faint)]">
                  Your plan when the trial ends, no action needed.
                </p>
              </div>
            </div>

            {/* Pro */}
            <div className="flex flex-col p-6">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-medium text-[var(--text-primary)]">
                  Pro
                </h3>
                <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] px-1.5 text-[12px] leading-none text-[var(--link)]">
                  Most popular
                </span>
              </div>
              <p className="mt-1.5 text-[13px] text-[var(--text-muted)]">
                {PLAN_CARD_TAGLINES.pro}
              </p>

              <div className="mt-6 flex items-baseline gap-2">
                <span className="nums text-[40px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                  {vidsForPrice(proMonthly)}
                </span>
                <span className="text-[15px] text-[var(--text-body)]">
                  UGC videos
                  <span className="text-[13px] text-[var(--text-muted)]"> /mo</span>
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                ${proMonthly}/mo, the price of {vidsForPrice(proMonthly)} UGC
                videos at ${UGC_VIDEO_RATE} each
              </p>
              <p className="mt-1 text-[13px] text-[var(--text-faint)]">
                {yearly
                  ? `$${PRICING.pro.yearlyTotal}/year billed annually`
                  : "Billed monthly"}
              </p>
              <PlanEarningsBadge plan="pro" className="mt-4" />

              <ul className="mt-8 flex flex-1 flex-col gap-2.5 text-[13px] leading-[1.45] text-[var(--text-body)]">
                {PLAN_LANDING_INCLUDED.pro.map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <p className="mt-6 border-t border-[var(--glass-border)] pt-4 text-[12px] text-[var(--text-muted)]">
                Everything here is included in your free trial.
              </p>
            </div>

            {/* Max */}
            <div className="flex flex-col p-6">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-medium text-[var(--text-primary)]">
                  Max
                </h3>
                <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-[var(--glass-border)] bg-[var(--surface-hover)] px-1.5 text-[12px] leading-none text-[var(--text-muted)]">
                  Power creator
                </span>
              </div>
              <p className="mt-1.5 text-[13px] text-[var(--text-muted)]">
                {PLAN_CARD_TAGLINES.max}
              </p>

              <div className="mt-6 flex items-baseline gap-2">
                <span className="nums text-[40px] font-medium leading-none tracking-[-0.022em] text-[var(--text-primary)]">
                  {vidsForPrice(maxMonthly)}
                </span>
                <span className="text-[15px] text-[var(--text-body)]">
                  UGC videos
                  <span className="text-[13px] text-[var(--text-muted)]"> /mo</span>
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                ${maxMonthly}/mo, the price of {vidsForPrice(maxMonthly)} UGC
                videos at ${UGC_VIDEO_RATE} each
              </p>
              <p className="mt-1 text-[13px] text-[var(--text-faint)]">
                {yearly
                  ? `$${PRICING.max.yearlyTotal}/year billed annually`
                  : "Billed monthly"}
              </p>
              <PlanEarningsBadge plan="max" className="mt-4" />

              <ul className="mt-8 flex flex-1 flex-col gap-2.5 text-[13px] leading-[1.45] text-[var(--text-body)]">
                {PLAN_LANDING_INCLUDED.max.map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check className="mt-px h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-6 border-t border-[var(--glass-border)] pt-4">
                <Link href="/register" className={cn(CTA_PRIMARY, "w-full")}>
                  Start free trial
                </Link>
                <p className="mt-3 text-[12px] text-[var(--text-faint)]">
                  Your {TRIAL_SHORT_LABEL} start on Max. Cancel anytime.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Brands */}
        <div className="mt-4 flex flex-col gap-5 rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] p-6 md:flex-row md:items-center md:gap-8">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
              <Building2 className="h-3 w-3" />
              For brands
            </p>
            <h3 className="mt-2 text-[24px] font-medium leading-[1.2] tracking-[-0.018em] text-[var(--text-primary)]">
              Custom pricing
            </h3>
            <p className="mt-2 max-w-[620px] text-[13px] leading-[1.6] text-[var(--text-muted)]">
              Per-seat pricing for your team: campaign management, creator
              payments, content approval, an analytics dashboard, pay cycles,
              team management, leaderboards and content briefs.
            </p>
          </div>
          <a
            href={process.env.NEXT_PUBLIC_CALENDLY_URL ?? "#pricing"}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(CTA_GHOST, "shrink-0")}
          >
            Contact sales
          </a>
        </div>
      </Section>

      {/* ── Closing CTA ─────────────────────────────────────────── */}
      <Section>
        <div className="flex flex-col gap-6 rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] p-8 md:flex-row md:items-center md:justify-between md:p-10">
          <div>
            <h2 className="text-[32px] font-medium leading-[1.04] tracking-[-0.022em] text-[var(--text-primary)]">
              Ready to stop posting manually?
            </h2>
            <p className="mt-3 text-[13px] text-[var(--text-muted)]">
              {TRIAL_SHORT_LABEL} · No credit card required · Cancel anytime
            </p>
          </div>
          <Link href="/register" className={cn(CTA_PRIMARY, "shrink-0")}>
            Get started free
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </Section>

      {/* ── Footer ──────────────────────────────────────────────── */}
      <footer className="border-t border-[var(--glass-border)] py-12">
        <div className="mx-auto w-full max-w-[1120px] px-6">
          <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
            <div className="col-span-2 md:col-span-1">
              <Logo className="h-6" />
              <p className="mt-4 max-w-[240px] text-[13px] leading-[1.6] text-[var(--text-muted)]">
                Automate your UGC content workflow.
              </p>
            </div>
            <div>
              <p className="text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
                Product
              </p>
              <ul className="mt-3 flex flex-col gap-2 text-[13px] text-[var(--text-muted)]">
                {NAV_LINKS.map((l) => (
                  <li key={l.href}>
                    <a
                      href={l.href}
                      className="transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
                Company
              </p>
              <ul className="mt-3 flex flex-col gap-2 text-[13px] text-[var(--text-muted)]">
                <li>
                  <button
                    type="button"
                    onClick={() => setShowContact(true)}
                    className="transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
                  >
                    Contact
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-[12px] uppercase tracking-[0.08em] text-[var(--text-faint)]">
                Legal
              </p>
              <ul className="mt-3 flex flex-col gap-2 text-[13px] text-[var(--text-muted)]">
                <li>
                  <a
                    href="/privacy"
                    className="transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
                  >
                    Privacy policy
                  </a>
                </li>
                <li>
                  <a
                    href="/terms"
                    className="transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
                  >
                    Terms of service
                  </a>
                </li>
              </ul>
            </div>
          </div>

          <p className="mt-10 border-t border-[var(--glass-border)] pt-6 text-[12px] text-[var(--text-faint)]">
            © {new Date().getFullYear()} RippleUGC. All rights reserved.
          </p>
        </div>
      </footer>

      {/* ── Contact sales modal ─────────────────────────────────── */}
      {showContact && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[color-mix(in_srgb,#08090a_60%,transparent)] p-4"
          onClick={closeContact}
        >
          <div
            className="overlay-shadow modal-panel w-full max-w-md overflow-y-auto rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <h2 className="text-[20px] font-medium leading-[1.2] tracking-[-0.018em] text-[var(--text-primary)]">
                Talk to sales
              </h2>
              <button
                type="button"
                onClick={closeContact}
                aria-label="Close"
                className="-mr-2 -mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {contactStatus === "sent" ? (
              <div className="mt-6">
                <div className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)]">
                  <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
                </div>
                <p className="mt-4 text-[15px] text-[var(--text-primary)]">
                  Message sent
                </p>
                <p className="mt-1 text-[13px] text-[var(--text-muted)]">
                  We&apos;ll get back to you shortly.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    closeContact();
                    setContactForm({
                      name: "",
                      email: "",
                      company: "",
                      message: "",
                    });
                  }}
                  className={cn(CTA_GHOST, "mt-6")}
                >
                  Close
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
                className="mt-6 flex flex-col gap-4"
              >
                {(
                  [
                    ["name", "Name", "Your name", true, "text"],
                    ["email", "Email", "you@company.com", true, "email"],
                    ["company", "Company", "Your company name", false, "text"],
                  ] as const
                ).map(([field, label, placeholder, required, type]) => (
                  <label key={field} className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      {label}
                      {required ? " *" : ""}
                    </span>
                    <input
                      required={required}
                      type={type}
                      value={contactForm[field]}
                      onChange={(e) =>
                        setContactForm({
                          ...contactForm,
                          [field]: e.target.value,
                        })
                      }
                      placeholder={placeholder}
                      className="glass-input h-11 w-full px-3 text-[14px] focus:outline-none"
                    />
                  </label>
                ))}

                <label className="block">
                  <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Message *
                  </span>
                  <textarea
                    required
                    rows={3}
                    value={contactForm.message}
                    onChange={(e) =>
                      setContactForm({ ...contactForm, message: e.target.value })
                    }
                    placeholder="Tell us about your needs..."
                    className="glass-input w-full resize-none px-3 py-2.5 text-[14px] focus:outline-none"
                  />
                </label>

                {contactStatus === "error" && (
                  <p className="text-[13px] text-[var(--color-danger)]">
                    Something went wrong. Please try again.
                  </p>
                )}

                <button
                  type="submit"
                  disabled={contactStatus === "sending"}
                  className={cn(CTA_PRIMARY, "w-full disabled:opacity-60")}
                >
                  {contactStatus === "sending" ? "Sending..." : "Send message"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

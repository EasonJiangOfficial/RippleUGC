"use client";

import { useState } from "react";
import { Eye, Flame, GraduationCap, Send, Users } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import type { HarnessPalette, Swatch as SwatchType } from "./palette";

/**
 * RIPPLE V2.2 — SIGNAL · GRID · KLEIN
 *
 * A precision-instrument language: a warm bone ground under cool ink type,
 * hairline structure, mono for everything counted, and one pigment —
 * International Klein Blue — spent as the plotted signal (action, selection,
 * focus, the trace). The ripple survives as a diagram of physics, not water:
 * one impulse, a decaying wave train, drawn as a cross-section on a graticule.
 * Texture is structure (the grid), never noise — grain is retired.
 *
 * ⚠️ NO PALETTE VALUE IS AUTHORED IN THIS FILE. Every colour and every printed
 * ratio is parsed out of app/globals.css (see ./palette.ts) and every --dl-*
 * below is a var() reference to a real token. The page kept its own copy once
 * and went on advertising the cool grey ground for a whole release after the
 * tokens had moved to warm bone — i.e. the page a reviewer opens to check the
 * change was contradicting it. Guarded by ./__tests__/palette.test.ts.
 */

type Theme = "light" | "dark";

/* ------------------------------------------------------------------ */
/* CSS — scoped to .dl-root. Nothing leaks. NB: this whole stylesheet  */
/* is a JS template literal — never put a backtick anywhere inside it, */
/* comments included, or the page 500s.                                */
/* ------------------------------------------------------------------ */

const CSS = `
/* -- tokens ---------------------------------------------------------
 * NOT A COPY OF THE PALETTE. Every --dl-* below is a REFERENCE to the app's
 * own token in app/globals.css. This block used to restate all 28 values, and
 * when V2.2 warmed the ground (#F4F5F7 -> #F8F5F0, night #07090F -> #0B0905)
 * and made --chart-1..8 polychrome, the copy stayed behind — so the one page a
 * reviewer opens to CHECK that change went on rendering the palette it
 * replaced. A review surface that can disagree with the thing it reviews is
 * worse than no review surface.
 *
 * The theme scope is the app's own class: .dl-root carries the light or dark
 * class (see the render below), which is exactly what lib/theme-context.tsx
 * puts on <html>, so globals.css's :root, .light / .dark block applies to this
 * subtree — independent of whatever theme the rest of the document is in.
 * That is also why .dl-tokens is a separate class: any element that opens a
 * new theme scope (the two side-by-side swatch panels, the display panels)
 * re-applies it and every --dl-* re-resolves there. Custom properties are
 * substituted at the declaring element, so a nested scope must redeclare. */
.dl-tokens {
  --dl-bg: var(--background);
  --dl-raised: var(--surface);
  --dl-text: var(--foreground);
  --dl-muted: var(--glass-text-muted);
  --dl-faint: var(--glass-text-dim);
  --dl-accent: var(--accent-fill);          /* the pigment; it does not change in the dark */
  /* There is no --accent-fill-hover token, so the hover is DERIVED from the
     fill and the theme's own type colour: darker in Day, lighter in Night,
     one rule, both directions, and it tracks the pigment automatically. */
  --dl-accent-hover: color-mix(in srgb, var(--accent-fill) 88%, var(--foreground));
  --dl-accent-label: var(--accent-fill-label);
  --dl-accent-border: var(--accent-fill-border);
  --dl-link: var(--link);
  --dl-focus: var(--focus);
  --dl-hairline: var(--hairline);
  --dl-border: var(--border-strong);
  --dl-loud: var(--loud);                   /* display — scope panels, empty states, the footer bar */
  --dl-loud-text: var(--loud-text);
  --dl-loud-muted: var(--loud-muted);
  --dl-loud-hairline: var(--loud-hairline);
  --dl-elevated: var(--elevated);
  --dl-gridline: var(--gridline);
  --dl-sel: var(--sel);
  --dl-hover-row: var(--glass-hover);
  --dl-ok: var(--color-success);
  --dl-warn: var(--color-warning);
  --dl-danger: var(--color-danger);
  --dl-danger-fill: var(--danger-fill);
  --dl-danger-label: var(--danger-fill-label);
  --dl-scrim: var(--scrim);
}

.dl-root {
  background: var(--dl-bg);
  color: var(--dl-text);
  font-family: var(--font-inter), ui-sans-serif, system-ui, sans-serif;
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  min-height: 100vh;
}

/* Selection mirrors globals.css: the pigment at 85% behind its own label in
   Day, the lifted Klein at 35% behind chalk in Night. Scoped rather than
   inherited because the harness theme is independent of the document theme —
   globals' own .dark ::selection rule would fire on a Day harness inside a Night
   app. Derived from the tokens with color-mix, not restated. */
.dl-root ::selection { background: color-mix(in srgb, var(--dl-accent) 85%, transparent); color: var(--dl-accent-label); }
.dl-root.dark ::selection { background: color-mix(in srgb, var(--dl-link) 35%, transparent); color: var(--dl-text); }

.dl-root :is(a, button, input, select, [tabindex]):focus-visible {
  outline: 2px solid var(--dl-focus);
  outline-offset: 2px;
}

/* -- type ---------------------------------------------------------- */
.dl-mono { font-family: var(--dl-font-mono), ui-monospace, SFMono-Regular, monospace; }
.dl-display { letter-spacing: -0.03em; line-height: 1.02; font-weight: 650; }
.dl-d1 { font-size: clamp(56px, 9vw, 104px); letter-spacing: -0.035em; line-height: 0.94; font-weight: 660; }
.dl-d2 { font-size: clamp(34px, 4.5vw, 48px); }
.dl-h1 { font-size: 32px; letter-spacing: -0.025em; line-height: 1.1; font-weight: 620; }
.dl-h2 { font-size: 24px; letter-spacing: -0.02em; line-height: 1.2; font-weight: 620; }
.dl-h3 { font-size: 18px; letter-spacing: -0.015em; line-height: 1.3; font-weight: 600; }
.dl-body { font-size: 14px; line-height: 1.55; }
.dl-sm { font-size: 13px; line-height: 1.5; }
.dl-control { font-size: 12px; line-height: 1.4; letter-spacing: 0; font-weight: 500; }
.dl-micro {
  font-family: var(--dl-font-mono), ui-monospace, monospace;
  font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; font-weight: 500;
}
.dl-num { font-family: var(--dl-font-mono), ui-monospace, monospace; font-variant-numeric: tabular-nums; }
.dl-muted-t { color: var(--dl-muted); }
.dl-faint-t { color: var(--dl-faint); }

/* -- layout -------------------------------------------------------- */
.dl-shell { max-width: 1200px; margin: 0 auto; padding: 0 20px; }
@media (min-width: 768px) { .dl-shell { padding: 0 40px; } }
.dl-section { padding: 56px 0 64px; border-top: 1px solid var(--dl-hairline); }
.dl-sechead { display: flex; align-items: baseline; gap: 16px; margin-bottom: 36px; flex-wrap: wrap; }
.dl-sechead .dl-idx { color: var(--dl-accent); }
.dl-root.dark .dl-sechead .dl-idx { color: var(--dl-link); }
.dl-sechead h2 { margin: 0; }
.dl-sechead .dl-note { margin-left: auto; max-width: 420px; text-align: left; }
@media (max-width: 767px) { .dl-sechead .dl-note { margin-left: 0; } }
.dl-rule { border: 0; border-top: 1px solid var(--dl-hairline); margin: 0; }

/* -- texture: the graticule ----------------------------------------
 * Grain is retired. The only texture in the system is a hairline grid —
 * structure, never noise. It lives on instrument panels (.dl-grid) only,
 * and sub-display text on a graticule sits on a solid .dl-shield plate so
 * the grid never runs beneath working copy. The auditor at
 * e2e/visual/design-language-audit.mjs enforces both rules fail-closed.
 */
.dl-grid {
  background-image:
    repeating-linear-gradient(0deg, var(--dl-gridline) 0 1px, transparent 1px 28px),
    repeating-linear-gradient(90deg, var(--dl-gridline) 0 1px, transparent 1px 28px);
}
.dl-shield { background: var(--dl-bg); }
/* A display surface is a NIGHT scope in both themes — an instrument screen
   does not change with the room lights — so it carries the dl-tokens dark classes in the
   render and every --dl-* inside it resolves to the Night token. That is what
   gives the trace and the button border on this panel the lifted Klein without
   anyone typing #7C96FF. The graticule on it is derived from the display's own
   chalk rather than restated. */
.dl-scope { position: relative; background: var(--dl-loud); color: var(--dl-loud-text); --dl-gridline: color-mix(in srgb, var(--dl-loud-text) 9%, transparent); }
.dl-scope .dl-shield { background: var(--dl-loud); }

/* -- buttons: hard-edged, one pigment ------------------------------ */
.dl-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  height: 36px; padding: 0 16px; border-radius: 0;
  font-size: 13px; font-weight: 550; letter-spacing: 0.005em;
  border: 1px solid transparent; cursor: pointer;
  transition: background-color 120ms cubic-bezier(0.2, 0, 0, 1),
              border-color 120ms cubic-bezier(0.2, 0, 0, 1),
              color 120ms cubic-bezier(0.2, 0, 0, 1),
              transform 120ms cubic-bezier(0.2, 0, 0, 1);
  position: relative;
}
.dl-btn:active { transform: translateY(1px); }
.dl-btn-primary { background: var(--dl-accent); color: var(--dl-accent-label); border-color: var(--dl-accent-border); }
.dl-btn-primary:hover { background: var(--dl-accent-hover); }
.dl-btn-secondary { background: transparent; color: var(--dl-text); border-color: var(--dl-border); }
.dl-btn-secondary:hover { border-color: var(--dl-text); }
.dl-btn-ghost { background: transparent; color: var(--dl-muted); }
.dl-btn-ghost:hover { color: var(--dl-text); background: var(--dl-hover-row); }
/* Destructive keeps the crimson FILL in both themes (--danger-fill), which is
   not the same token as the readable danger TEXT (--color-danger). */
.dl-btn-danger { background: var(--dl-danger-fill); color: var(--dl-danger-label); }
.dl-btn-danger:hover { filter: brightness(0.92); }
.dl-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
.dl-btn[disabled]:active { transform: none; }
.dl-focus-demo { outline: 2px solid var(--dl-focus); outline-offset: 2px; }

/* the echo — one action, one square wavefront, then still */
.dl-echo { position: absolute; inset: -1px; border: 1px solid var(--dl-focus); opacity: 0; pointer-events: none; }
.dl-btn:hover .dl-echo, .dl-echo-demo .dl-echo { animation: dl-echo 600ms cubic-bezier(0, 0, 0.2, 1); }
@keyframes dl-echo {
  0% { opacity: 0.7; transform: scale(1); }
  100% { opacity: 0; transform: scale(1.4); }
}

/* -- inputs -------------------------------------------------------- */
.dl-field { display: flex; flex-direction: column; gap: 6px; }
.dl-label { color: var(--dl-muted); }
.dl-input, .dl-select {
  height: 36px; padding: 0 12px; border-radius: 0;
  background: var(--dl-raised); color: var(--dl-text);
  border: 1px solid var(--dl-border);
  font-size: 14px; font-family: inherit;
  transition: border-color 120ms cubic-bezier(0.2, 0, 0, 1), box-shadow 120ms cubic-bezier(0.2, 0, 0, 1);
  width: 100%;
}
.dl-input::placeholder { color: var(--dl-faint); }
.dl-input:focus, .dl-select:focus { outline: none; border-color: var(--dl-focus); box-shadow: 0 0 0 1px var(--dl-focus); }
.dl-input-error { border-color: var(--dl-danger); }
.dl-input-error:focus { border-color: var(--dl-danger); box-shadow: 0 0 0 1px var(--dl-danger); }
.dl-error-msg { color: var(--dl-danger); }
.dl-select { appearance: none; padding-right: 32px; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position: calc(100% - 18px) 16px, calc(100% - 13px) 16px; background-size: 5px 5px; background-repeat: no-repeat; }

.dl-check { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; }
.dl-check input { position: absolute; opacity: 0; width: 18px; height: 18px; }
.dl-checkbox {
  width: 18px; height: 18px; border: 1px solid var(--dl-border); border-radius: 1px;
  display: inline-flex; align-items: center; justify-content: center; background: var(--dl-raised);
  transition: background-color 120ms, border-color 120ms; flex-shrink: 0;
}
.dl-check input:checked + .dl-checkbox { background: var(--dl-accent); border-color: var(--dl-accent); }
.dl-root.dark .dl-check input:checked + .dl-checkbox { background: var(--dl-accent); border-color: var(--dl-link); }
.dl-checkbox svg { opacity: 0; }
.dl-check input:checked + .dl-checkbox svg { opacity: 1; }
.dl-check input:focus-visible + .dl-checkbox { outline: 2px solid var(--dl-focus); outline-offset: 2px; }

.dl-switch { position: relative; width: 36px; height: 20px; background: var(--dl-hairline); border: 1px solid var(--dl-border); cursor: pointer; transition: background-color 120ms; flex-shrink: 0; }
.dl-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; background: var(--dl-muted); transition: transform 120ms cubic-bezier(0.2, 0, 0, 1), background-color 120ms; }
.dl-switch[aria-checked="true"] { background: var(--dl-accent); border-color: var(--dl-accent); }
.dl-root.dark .dl-switch[aria-checked="true"] { border-color: var(--dl-link); }
.dl-switch[aria-checked="true"]::after { transform: translateX(16px); background: var(--dl-accent-label); }

/* -- status: typographic, not pill-shaped -------------------------- */
.dl-status { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
.dl-status i { width: 7px; height: 7px; flex-shrink: 0; }
.dl-tag { display: inline-flex; align-items: center; gap: 7px; padding: 3px 8px; border-radius: 2px; border: 1px solid; white-space: nowrap; }

/* -- table: the Swiss timetable ------------------------------------ */
.dl-tablewrap { overflow-x: auto; border: 1px solid var(--dl-hairline); background: var(--dl-raised); }
.dl-table { width: 100%; border-collapse: collapse; min-width: 720px; }
.dl-table th {
  text-align: left; padding: 10px 16px; border-bottom: 1px solid var(--dl-border);
  color: var(--dl-muted); font-weight: 500;
}
.dl-table td { padding: 11px 16px; border-bottom: 1px solid var(--dl-hairline); font-size: 13px; }
.dl-table tbody tr { transition: background-color 120ms; }
.dl-table tbody tr:hover { background: var(--dl-hover-row); }
.dl-table tbody tr.dl-row-sel { background: var(--dl-sel); box-shadow: inset 2px 0 0 var(--dl-accent); }
.dl-root.dark .dl-table tbody tr.dl-row-sel { box-shadow: inset 2px 0 0 var(--dl-link); }
.dl-table .dl-num { font-size: 12.5px; }

/* -- cards / modal: depth is structural, never a blur or an offset -- */
.dl-card { background: var(--dl-raised); border: 1px solid var(--dl-hairline); padding: 20px; }
.dl-card-hover { transition: border-color 120ms cubic-bezier(0.2, 0, 0, 1), box-shadow 120ms cubic-bezier(0.2, 0, 0, 1); }
.dl-card-hover:hover { border-color: var(--dl-border); box-shadow: inset 0 2px 0 var(--dl-accent); }
.dl-root.dark .dl-card-hover:hover { box-shadow: inset 0 2px 0 var(--dl-link); }
.dl-modal-stage { position: relative; min-height: 400px; background: var(--dl-bg); border: 1px solid var(--dl-hairline); overflow: hidden; }
.dl-modal-scrim { position: absolute; inset: 0; background: var(--dl-scrim); }
.dl-modal {
  position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(440px, calc(100% - 56px));
  background: var(--dl-raised);
  border: 1px solid var(--dl-border);
  outline: 1px solid var(--dl-hairline); outline-offset: 5px; /* the second frame */
}
.dl-root.dark .dl-modal { background: var(--dl-elevated); }
.dl-root.dark .dl-modal .dl-muted-t { color: var(--dl-loud-muted); }
.dl-frame { border: 1px solid var(--dl-border); outline: 1px solid var(--dl-hairline); outline-offset: 4px; }

/* -- swatches ------------------------------------------------------ */
.dl-swatchgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 12px; }
.dl-swatch-chip { height: 96px; padding: 10px 12px; display: flex; flex-direction: column; justify-content: space-between; border: 1px solid var(--dl-hairline); }
/* Each panel opens its own theme scope (dl-tokens light / dl-tokens dark),
   so it shows the REAL Day and Night surfaces side by side in either mode. */
.dl-theme-panel { padding: 24px; border: 1px solid var(--dl-hairline); background: var(--dl-raised); color: var(--dl-text); }

/* -- spacing / grid demo ------------------------------------------- */
.dl-spacerow { display: flex; align-items: flex-end; gap: 20px; flex-wrap: wrap; }
.dl-spacebar { background: var(--dl-accent); width: 24px; }
.dl-root.dark .dl-spacebar { background: var(--dl-link); }

/* -- kill list ----------------------------------------------------- */
.dl-killgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1px; background: var(--dl-hairline); border: 1px solid var(--dl-hairline); }
.dl-killcol { background: var(--dl-raised); padding: 20px; }
.dl-killcol ul { margin: 12px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }

/* -- reduced motion: everything decorative stops dead -------------- */
@media (prefers-reduced-motion: reduce) {
  .dl-root .dl-echo { animation: none !important; }
  .dl-root .dl-btn, .dl-root .dl-card-hover, .dl-root .dl-switch::after,
  .dl-root .dl-table tbody tr, .dl-root .dl-input, .dl-root .dl-select { transition: none !important; }
  .dl-root .dl-btn:active { transform: none; }
}
`;

/* ------------------------------------------------------------------ */
/* Motif geometry — the ripple, cross-sectioned. One impulse at the    */
/* center, a wave train decaying to both sides. Flat, static, no       */
/* WebGL, no loops.                                                    */
/* ------------------------------------------------------------------ */

function wavePoints(w: number, h: number, amp: number, lambda: number, tau: number): string {
  const cx = w / 2;
  const cy = h / 2;
  const pts: string[] = [];
  for (let x = 0; x <= w; x += 2) {
    const d = x - cx;
    const y = cy - amp * Math.exp(-Math.abs(d) / tau) * Math.cos((2 * Math.PI * d) / lambda);
    pts.push(x + "," + y.toFixed(2));
  }
  return pts.join(" ");
}

function SignalWave({
  w,
  h,
  amp,
  lambda,
  tau,
  trace = "var(--dl-link)",
  className,
  style,
}: {
  w: number;
  h: number;
  amp: number;
  lambda: number;
  tau: number;
  trace?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const cx = w / 2;
  const cy = h / 2;
  return (
    <svg
      viewBox={"0 0 " + w + " " + h}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={className}
      style={style}
    >
      <line x1={0} y1={cy} x2={w} y2={cy} stroke="var(--dl-hairline)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <line x1={cx} y1={cy - amp} x2={cx} y2={cy} stroke={trace} strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
      <polyline points={wavePoints(w, h, amp, lambda, tau)} fill="none" stroke={trace} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

function SectionHead({ idx, title, note }: { idx: string; title: string; note?: string }) {
  return (
    <div className="dl-sechead">
      <span className="dl-micro dl-idx">{idx}</span>
      <h2 className="dl-h2">{title}</h2>
      {note && <p className="dl-sm dl-muted-t dl-note" style={{ margin: 0 }}>{note}</p>}
    </div>
  );
}

function Swatch({ s }: { s: SwatchType }) {
  return (
    <div>
      <div className="dl-swatch-chip" style={{ background: s.hex, color: s.fg }}>
        <span className="dl-micro" style={{ opacity: 0.9 }}>{s.hex}</span>
        {s.ratio && <span className="dl-micro" style={{ opacity: 0.75, letterSpacing: "0.04em" }}>{s.ratio}</span>}
      </div>
      <div style={{ marginTop: 8 }}>
        <div className="dl-micro">{s.name}</div>
        <div className="dl-sm dl-faint-t">{s.role}</div>
      </div>
    </div>
  );
}

const STATUS_COLOR: Record<string, string> = {
  POSTED: "var(--dl-ok)",
  SCHEDULED: "var(--dl-link)",
  REVIEW: "var(--dl-warn)",
  DRAFT: "var(--dl-muted)",
  FAILED: "var(--dl-danger)",
};

function Status({ kind }: { kind: keyof typeof STATUS_COLOR }) {
  const c = STATUS_COLOR[kind];
  return (
    <span className="dl-status dl-micro" style={{ color: c }}>
      <i style={{ background: c }} aria-hidden="true" />
      {kind}
    </span>
  );
}

const ROWS: Array<{
  title: string;
  handle: string;
  platform: string;
  when: string;
  views: string;
  status: keyof typeof STATUS_COLOR;
  selected?: boolean;
}> = [
  { title: "Morning routine hook v3", handle: "@rachel.fit", platform: "IG", when: "Aug 04 · 09:30", views: "12,480", status: "POSTED" },
  { title: "Unboxing — klein colourway", handle: "@rachel.fit", platform: "TT", when: "Aug 04 · 12:00", views: "3,921", status: "POSTED" },
  { title: "Gym fit check (client cut)", handle: "@liftwithmaya", platform: "TT", when: "Aug 04 · 18:15", views: "—", status: "SCHEDULED", selected: true },
  { title: "Protein pancake recipe", handle: "@liftwithmaya", platform: "IG", when: "Aug 05 · 07:45", views: "—", status: "SCHEDULED" },
  { title: "Day-in-the-life vlog", handle: "@jordan.makes", platform: "YT", when: "Aug 05 · 11:00", views: "—", status: "REVIEW" },
  { title: "3 hooks that stopped the scroll", handle: "@jordan.makes", platform: "TT", when: "Aug 05 · 15:30", views: "—", status: "DRAFT" },
  { title: "Client testimonial splice", handle: "@rachel.fit", platform: "IG", when: "Aug 06 · 09:30", views: "—", status: "SCHEDULED" },
  { title: "Sound-synced transition", handle: "@liftwithmaya", platform: "TT", when: "Aug 06 · 13:00", views: "—", status: "FAILED" },
  { title: "Q&A from comment section", handle: "@jordan.makes", platform: "IG", when: "Aug 06 · 17:00", views: "—", status: "SCHEDULED" },
  { title: "Behind the edit — timelapse", handle: "@rachel.fit", platform: "YT", when: "Aug 07 · 10:00", views: "—", status: "DRAFT" },
];

const TYPE_SCALE: Array<{ label: string; cls: string; sample: string; spec: string }> = [
  { label: "display-1", cls: "dl-d1 dl-display", sample: "Ripple", spec: "clamp 56–104 / 0.94 / -3.5%" },
  { label: "display-2", cls: "dl-d2 dl-display", sample: "Every post, placed.", spec: "34–48 / 1.02 / -3%" },
  { label: "heading-1", cls: "dl-h1", sample: "Auto Poster", spec: "32 / 1.1 / -2.5%" },
  { label: "heading-2", cls: "dl-h2", sample: "This week's planner", spec: "24 / 1.2 / -2%" },
  { label: "heading-3", cls: "dl-h3", sample: "Connected accounts", spec: "18 / 1.3 / -1.5%" },
  { label: "body", cls: "dl-body", sample: "Schedule once. Ripple posts it everywhere your audience is.", spec: "14 / 1.55 / 0" },
  { label: "body-sm", cls: "dl-sm", sample: "Instagram tokens refresh every 60 days.", spec: "13 / 1.5 / 0" },
];

/* ------------------------------------------------------------------ */
/* Specimens — the shared primitives from plan Wave 0, rendered as they  */
/* really are (components/ui/*), not re-drawn in .dl-* CSS. They bind    */
/* to the APP tokens, so the block is wrapped in a .light/.dark div that */
/* follows this page's own Day/Night switch — otherwise they would read  */
/* whatever theme the surrounding product chrome happens to be in.       */
/* ------------------------------------------------------------------ */

const SPECIMEN_TABS: readonly TabItem<"members" | "course">[] = [
  { id: "members", label: "Members", icon: Users },
  { id: "course", label: "Course", icon: GraduationCap },
];

const SPECIMEN_PERIODS: readonly TabItem<"7d" | "30d" | "90d">[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
];

/* A 2x2 flat plate — enough to prove the image branch without a network. */
const SPECIMEN_FACE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 2 2'%3E%3Crect width='2' height='2' fill='%237C96FF'/%3E%3C/svg%3E";

function PrimitiveSpecimens({ theme }: { theme: Theme }) {
  const [tab, setTab] = useState<"members" | "course">("members");
  const [period, setPeriod] = useState<"7d" | "30d" | "90d">("30d");

  return (
    <div className={theme === "dark" ? "dark" : "light"}>
      <div style={{ display: "flex", flexDirection: "column", gap: 40 }}>
        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/PageHeader — heading-1, muted copy, one actions slot
          </div>
          <PageHeader
            title="Today&rsquo;s runsheet"
            description="Everything handed off to you, in the order it should go out."
            icon={Flame}
            actions={
              <button type="button" className="dl-btn dl-btn-secondary">
                Export
              </button>
            }
          />
        </div>

        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/StatCard — stack (default), tone, and the loading placeholder
          </div>
          <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
            <StatCard label="Total posts" value="1,284" icon={Send} />
            <StatCard label="Views" value="1.24M" icon={Eye} sub="Last 30 days" />
            <StatCard label="Failed" value="3" icon={Send} tone="danger" />
            <StatCard label="Views" value="—" icon={Eye} loading />
          </div>
        </div>

        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/StatCard — layout=&quot;row&quot; + bare, inside one framed divided strip
          </div>
          <div className="border border-[var(--hairline)] bg-[var(--surface)]">
            <div className="grid grid-cols-2 divide-x divide-y divide-[var(--hairline)] sm:grid-cols-4">
              <StatCard bare layout="row" label="Scheduled" value="42" icon={Send} />
              <StatCard bare layout="row" label="Posted" value="1,193" icon={Send} tone="ok" />
              <StatCard bare layout="row" label="In review" value="7" icon={Send} tone="warn" />
              <StatCard bare layout="row" label="Completed this week" value="18" icon={Eye} />
            </div>
          </div>
        </div>

        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/Avatar — square plate, mono monogram, image branch
          </div>
          <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
            <Avatar name="Rachel Fitzgerald" size={48} />
            <Avatar name="Jordan Makes" />
            <Avatar name="" fallback="maya@liftwith.co" size={28} />
            <Avatar name="Rachel Fitzgerald" src={SPECIMEN_FACE} size={48} />
          </div>
        </div>

        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/Tabs — underline (sections) and segmented (period)
          </div>
          <Tabs items={SPECIMEN_TABS} value={tab} onChange={setTab} label="Sections" />
          <div style={{ marginTop: 20 }}>
            <Tabs
              items={SPECIMEN_PERIODS}
              value={period}
              onChange={setPeriod}
              variant="segmented"
              label="Time period"
            />
          </div>
        </div>

        <div>
          <div className="dl-micro dl-faint-t" style={{ marginBottom: 16 }}>
            ui/EmptyState — the display surface: graticule, shielded copy, one Klein primary
          </div>
          <EmptyState
            icon={Flame}
            title="Nothing scheduled yet"
            description="Drop one video in. Ripple takes care of everywhere it lands."
            action={{ label: "Schedule your first post", href: "#" }}
          />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function DesignLanguageClient({
  initialTheme,
  palette,
}: {
  initialTheme: Theme;
  /**
   * Parsed out of app/globals.css by the server component. Nothing on this page
   * carries its own copy of a palette value any more — see ./palette.ts for why
   * that rule is absolute here of all places.
   */
  palette: HarnessPalette;
}) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [switchOn, setSwitchOn] = useState(true);

  /* `light` / `dark` is the app's own theme class (lib/theme-context.tsx puts
     the same one on <html>), so globals.css applies its real token block to
     this subtree regardless of the document theme. `dl-tokens` maps those onto
     the scoped --dl-* names. */
  return (
    <div className={`dl-root dl-tokens ${theme === "dark" ? "dark" : "light"}`}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* ============ MASTHEAD — the instrument panel ============ */}
      <header>
        <div className="dl-shell" style={{ padding: "28px 20px 64px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
            <span className="dl-micro" style={{ color: "var(--dl-muted)" }}>
              RIPPLE — VISUAL LANGUAGE V2.2
            </span>
            <div
              style={{ display: "flex", gap: 1, border: "1px solid var(--dl-border)" }}
              role="group"
              aria-label="Theme"
            >
              {(["light", "dark"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  className="dl-control"
                  style={{
                    padding: "6px 14px",
                    background: theme === t ? "var(--dl-accent)" : "transparent",
                    color: theme === t ? "var(--dl-accent-label)" : "var(--dl-muted)",
                    border: 0,
                    cursor: "pointer",
                  }}
                >
                  {t === "light" ? "Day" : "Night"}
                </button>
              ))}
            </div>
          </div>

          <h1 className="dl-d1 dl-display" style={{ margin: "64px 0 0" }}>
            Signal. Grid.<br />
            <span style={{ color: "var(--dl-link)" }}>Klein.</span>
          </h1>

          {/* The motif, stated once: one impulse, a decaying wave train,
              plotted on a graticule. The corner readouts are sub-display
              mono on the grid, so each sits on a solid shield plate. */}
          <div
            className="dl-grid"
            style={{ position: "relative", height: 200, marginTop: 48, border: "1px solid var(--dl-hairline)" }}
          >
            <SignalWave w={1200} h={200} amp={72} lambda={72} tau={240} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
            <span className="dl-micro dl-shield" style={{ position: "absolute", top: 10, left: 12, color: "var(--dl-muted)", padding: "3px 7px" }}>
              FIG. 01 — RIPPLE, CROSS-SECTION
            </span>
            <span className="dl-micro dl-shield" style={{ position: "absolute", bottom: 10, right: 12, color: "var(--dl-muted)", padding: "3px 7px" }}>
              STATIC · 0 LOOPS
            </span>
          </div>

          <div style={{ display: "flex", gap: 24, marginTop: 40, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ width: 120, height: 120, background: "var(--dl-accent)", flexShrink: 0, display: "flex", alignItems: "flex-end", padding: 10 }}>
              {/* The hex is READ OUT of globals.css, not typed here. */}
              <span className="dl-micro" style={{ color: "var(--dl-accent-label)" }}>IKB<br />{palette.accent}</span>
            </div>
            <p className="dl-body dl-muted-t" style={{ maxWidth: 460, margin: 0 }}>
              One pigment, hairline structure, a warm bone ground under cool ink
              type. The system is an instrument, not a poster: a Swiss
              timetable, a signal readout, and a 147-row planner all speak the
              same language. Texture is a graticule — structure, never noise —
              and it never sits under working text.
            </p>
          </div>
        </div>
      </header>

      <main className="dl-shell">
        {/* ============ 01 COLOR ============ */}
        <section className="dl-section" style={{ borderTop: 0 }}>
          <SectionHead
            idx="01"
            title="Color"
            note="Every ratio printed below is measured (WCAG 2.x). Klein is the only voice with an opinion; everything else is ground, surface, ink, chalk."
          />
          {/* Each panel carries the app's own theme class, so it renders the
              REAL Day and Night token block side by side whichever mode the
              page is in. The chips, and every ratio printed on them, are parsed
              out of app/globals.css on the server (./palette.ts). */}
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            <div className="dl-theme-panel dl-tokens light">
              <div className="dl-micro dl-muted-t" style={{ marginBottom: 16 }}>Day — light</div>
              <div className="dl-swatchgrid">
                {palette.light.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
            <div className="dl-theme-panel dl-tokens dark">
              <div className="dl-micro dl-muted-t" style={{ marginBottom: 16 }}>Night — dark, its own identity</div>
              <div className="dl-swatchgrid">
                {palette.dark.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
          </div>

          {/* The data-viz ramp. It is here because V2.1 spent all eight slots on
              lightness steps of ONE navy, so every dashboard rendered
              monochrome; the hue names and the "graphic only" notes below are
              DERIVED from the values, so a ramp that collapses back into the
              blue family says so on this page instead of looking fine. */}
          <h3 className="dl-h3" style={{ margin: "40px 0 4px" }}>Data-viz series — --chart-1..8</h3>
          <p className="dl-sm dl-muted-t" style={{ maxWidth: 720, margin: "0 0 20px" }}>
            Klein anchors slot 1; the other seven are genuine, separable hues, not
            lightness steps. Every step clears 3:1 on its ground, so all eight are
            legal as graphic marks; the ones marked graphic only are below 4.5:1
            and may fill a bar but must never label one.
          </p>
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            <div className="dl-theme-panel dl-tokens light">
              <div className="dl-micro dl-muted-t" style={{ marginBottom: 16 }}>Day</div>
              <div className="dl-swatchgrid">
                {palette.chartsLight.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
            <div className="dl-theme-panel dl-tokens dark">
              <div className="dl-micro dl-muted-t" style={{ marginBottom: 16 }}>Night</div>
              <div className="dl-swatchgrid">
                {palette.chartsDark.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
          </div>

          <p className="dl-sm dl-muted-t" style={{ maxWidth: 720, marginTop: 24 }}>
            Why true IKB over the brighter #2B2BE8: that blue is a gradient
            color — every 2026 SaaS lives next door to it. {palette.accent} is a
            fixed reference point, a pigment with a patent; on a warm bone ground
            it reads as a plotted signal, not a wash. It also buys headroom
            behind a white button label. In the dark it keeps its fill on buttons
            and lifts to {palette.accentLifted} only where it must be read — the
            measured numbers are on the chips above, not retyped here.
          </p>
        </section>

        {/* ============ 02 TYPE ============ */}
        <section className="dl-section">
          <SectionHead
            idx="02"
            title="Type"
            note="Inter for everything spoken; Geist Mono for everything counted. Display sizes tighten as they grow — Inter Display optics via tracking until the display cut ships."
          />
          <div style={{ display: "flex", flexDirection: "column" }}>
            {TYPE_SCALE.map((t) => (
              <div
                key={t.label}
                style={{ display: "flex", gap: 24, alignItems: "baseline", padding: "18px 0", borderBottom: "1px solid var(--dl-hairline)", flexWrap: "wrap" }}
              >
                <span className="dl-micro dl-faint-t" style={{ width: 88, flexShrink: 0 }}>{t.label}</span>
                <span className={t.cls} style={{ minWidth: 0, overflowWrap: "anywhere" }}>{t.sample}</span>
                <span className="dl-micro dl-faint-t" style={{ marginLeft: "auto" }}>{t.spec}</span>
              </div>
            ))}
            <div style={{ display: "flex", gap: 24, alignItems: "baseline", padding: "18px 0", borderBottom: "1px solid var(--dl-hairline)", flexWrap: "wrap" }}>
              <span className="dl-micro dl-faint-t" style={{ width: 88, flexShrink: 0 }}>mono-data</span>
              <span className="dl-num" style={{ fontSize: 20 }}>1,240,588 views · $2,450.00 · 09:30</span>
              <span className="dl-micro dl-faint-t" style={{ marginLeft: "auto" }}>tabular-nums, always</span>
            </div>
            <div style={{ display: "flex", gap: 24, alignItems: "baseline", padding: "18px 0", borderBottom: "1px solid var(--dl-hairline)", flexWrap: "wrap" }}>
              <span className="dl-micro dl-faint-t" style={{ width: 88, flexShrink: 0 }}>control</span>
              <span className="dl-control">Mark read · Dismiss · Ping Discord</span>
              <span className="dl-micro dl-faint-t" style={{ marginLeft: "auto" }}>12 / sentence case / controls only</span>
            </div>
            <div style={{ display: "flex", gap: 24, alignItems: "baseline", padding: "18px 0", flexWrap: "wrap" }}>
              <span className="dl-micro dl-faint-t" style={{ width: 88, flexShrink: 0 }}>micro</span>
              <span className="dl-micro">Scheduled · Instagram · 60-day token</span>
              <span className="dl-micro dl-faint-t" style={{ marginLeft: "auto" }}>11 / caps / +8% / labels only</span>
            </div>
            <p className="dl-sm dl-muted-t" style={{ margin: "20px 0 0", maxWidth: 720 }}>
              The scale reads <strong>heading &gt; content &gt; control &gt; label</strong>. Micro-caps
              are for quiet, non-interactive labels — eyebrows, section labels, column heads. A
              control (button, tab, segmented filter, menu item) is never set in caps and never
              out-sizes the content it acts on; the Day/Night switch above is the reference.
            </p>
          </div>
        </section>

        {/* ============ 03 GRID · SPACE · EDGE ============ */}
        <section className="dl-section">
          <SectionHead
            idx="03"
            title="Grid, space, edge"
            note="4px base. Radius is 0; 2px only on elements under 24px tall (tags, checks). Depth is structural — a stronger border, then a second hairline frame — never a blur, never an offset."
          />
          <div className="dl-spacerow">
            {[4, 8, 12, 16, 24, 32, 48, 64].map((s) => (
              <div key={s} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}>
                <div className="dl-spacebar" style={{ height: s }} />
                <span className="dl-micro dl-faint-t">{s}</span>
              </div>
            ))}
            <div style={{ marginLeft: "auto", display: "flex", gap: 20, alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ textAlign: "center" }}>
                <div style={{ width: 64, height: 40, border: "1px solid var(--dl-border)", borderRadius: 0 }} />
                <span className="dl-micro dl-faint-t">r-0</span>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ width: 64, height: 20, border: "1px solid var(--dl-border)", borderRadius: "var(--radius-badge)" }} />
                <span className="dl-micro dl-faint-t">r-2</span>
              </div>
              <div style={{ textAlign: "center" }}>
                <div className="dl-frame" style={{ width: 64, height: 40, background: "var(--dl-raised)", margin: 5 }} />
                <span className="dl-micro dl-faint-t">frame</span>
              </div>
            </div>
          </div>
        </section>

        {/* ============ 04 CONTROLS ============ */}
        <section className="dl-section">
          <SectionHead
            idx="04"
            title="Controls"
            note="One primary per view. Hover on the primary emits the echo — a single square wavefront. Focus is a 2px Klein ring, always."
          />
          <div style={{ display: "grid", gap: 40, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <div className="dl-micro dl-faint-t">Buttons</div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className="dl-btn dl-btn-primary">
                  Schedule post
                  <span className="dl-echo" aria-hidden="true" />
                </button>
                <button type="button" className="dl-btn dl-btn-secondary">Save draft</button>
                <button type="button" className="dl-btn dl-btn-ghost">Cancel</button>
                <button type="button" className="dl-btn dl-btn-danger">Delete</button>
              </div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className="dl-btn dl-btn-primary" disabled>Schedule post</button>
                <button type="button" className="dl-btn dl-btn-primary">
                  <RippleLoader color="current" hideLabel size={14} />
                  Scheduling
                </button>
                <button type="button" className="dl-btn dl-btn-secondary dl-focus-demo">Focused</button>
              </div>
              <p className="dl-sm dl-faint-t" style={{ margin: 0 }}>
                The loading state is the existing RippleLoader — it already
                speaks the motif; here it simply inherits Klein.
              </p>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 380 }}>
              <div className="dl-micro dl-faint-t">Inputs</div>
              <div className="dl-field">
                <label className="dl-micro dl-label" htmlFor="dl-in-1">Post caption</label>
                <input id="dl-in-1" className="dl-input" placeholder="Write a caption…" />
              </div>
              <div className="dl-field">
                <label className="dl-micro dl-label" htmlFor="dl-in-2">Schedule for</label>
                <select id="dl-in-2" className="dl-select" defaultValue="best">
                  <option value="best">Best time — Aug 04, 09:30</option>
                  <option value="custom">Pick a time…</option>
                </select>
              </div>
              <div className="dl-field">
                <label className="dl-micro dl-label" htmlFor="dl-in-3">Account</label>
                <input id="dl-in-3" className="dl-input dl-input-error" defaultValue="@rachel.fit" aria-invalid="true" aria-describedby="dl-err-3" />
                <span id="dl-err-3" className="dl-sm dl-error-msg">This account needs to be reconnected.</span>
              </div>
              <div style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
                <label className="dl-check">
                  <input type="checkbox" defaultChecked />
                  <span className="dl-checkbox" aria-hidden="true">
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                      <path d="M2 6.5L4.7 9L10 3.5" stroke="var(--dl-accent-label)" strokeWidth="1.8" />
                    </svg>
                  </span>
                  <span className="dl-sm">Also post to TikTok</span>
                </label>
                <button
                  type="button"
                  role="switch"
                  aria-checked={switchOn}
                  className="dl-switch"
                  aria-label="Auto-post"
                  onClick={() => setSwitchOn(!switchOn)}
                  style={{ padding: 0 }}
                />
                <span className="dl-sm dl-muted-t">Auto-post</span>
              </div>
            </div>
          </div>
        </section>

        {/* ============ 05 STATUS ============ */}
        <section className="dl-section">
          <SectionHead
            idx="05"
            title="Status"
            note="Typographic, not pill-shaped. A square dot and a mono label — status is information, not decoration."
          />
          <div style={{ display: "flex", gap: 28, flexWrap: "wrap", alignItems: "center" }}>
            {(Object.keys(STATUS_COLOR) as Array<keyof typeof STATUS_COLOR>).map((k) => (
              <Status key={k} kind={k} />
            ))}
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 24 }}>
            <span className="dl-tag dl-micro" style={{ color: "var(--dl-link)", borderColor: "currentcolor" }}>
              <i style={{ width: 7, height: 7, background: "currentcolor", display: "inline-block" }} aria-hidden="true" />
              Campaign · Summer glow
            </span>
            <span className="dl-tag dl-micro" style={{ color: "var(--dl-muted)", borderColor: "var(--dl-hairline)" }}>
              Filter · This week
            </span>
          </div>
        </section>

        {/* ============ 06 THE PLANNER TEST ============ */}
        <section className="dl-section">
          <SectionHead
            idx="06"
            title="The planner test"
            note="147 rows, hours of staring. No texture, no gradients, no zebra — the bravery here is a Swiss timetable: hairlines, mono numerals, Klein spent only on selection and the primary action."
          />
          <div className="dl-tablewrap">
            <table className="dl-table">
              <thead>
                <tr>
                  <th className="dl-micro">Post</th>
                  <th className="dl-micro">Account</th>
                  <th className="dl-micro">Ch</th>
                  <th className="dl-micro">Scheduled</th>
                  <th className="dl-micro" style={{ textAlign: "right" }}>Views</th>
                  <th className="dl-micro">Status</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.title} className={r.selected ? "dl-row-sel" : undefined}>
                    <td style={{ fontWeight: 500 }}>{r.title}</td>
                    <td className="dl-num dl-muted-t">{r.handle}</td>
                    <td className="dl-num dl-muted-t">{r.platform}</td>
                    <td className="dl-num">{r.when}</td>
                    <td className="dl-num" style={{ textAlign: "right" }}>{r.views}</td>
                    <td><Status kind={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="dl-sm dl-faint-t" style={{ marginTop: 12 }}>
            Row 3 is selected: Klein at 8% with a 2px Klein edge — the only
            color spent on 147 rows. On a phone this table scrolls sideways
            inside its own frame; the page never does.
          </p>
        </section>

        {/* ============ 07 CARDS · MODAL ============ */}
        <section className="dl-section">
          <SectionHead
            idx="07"
            title="Cards and the modal"
            note="Flat by default. Interactive cards sharpen their border and take a 2px Klein edge on hover. The modal is a double frame — a full border plus an offset hairline; in the dark it sits on ink, the elevated surface."
          />
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
            <div className="dl-card dl-card-hover" style={{ cursor: "pointer" }}>
              <div className="dl-micro dl-faint-t" style={{ marginBottom: 12 }}>Campaign</div>
              <h3 className="dl-h3" style={{ margin: 0 }}>Summer glow launch</h3>
              <p className="dl-sm dl-muted-t" style={{ margin: "8px 0 16px" }}>
                12 creators · 48 posts · ends Aug 30
              </p>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <span className="dl-num" style={{ fontSize: 22 }}>1.24M</span>
                <span className="dl-micro dl-faint-t">views</span>
              </div>
            </div>
            <div className="dl-modal-stage" style={{ gridColumn: "span 1" }}>
              <div className="dl-modal-scrim" aria-hidden="true" />
              <div className="dl-modal" role="dialog" aria-modal="true" aria-labelledby="dl-modal-title">
                <div style={{ padding: "20px 20px 0" }}>
                  <h3 id="dl-modal-title" className="dl-h3" style={{ margin: 0 }}>Delete this post?</h3>
                  <p className="dl-sm dl-muted-t" style={{ margin: "8px 0 20px" }}>
                    It will be removed from the planner. Published versions stay live.
                  </p>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 12, padding: "0 20px 20px" }}>
                  <button type="button" className="dl-btn dl-btn-ghost">Keep it</button>
                  <button type="button" className="dl-btn dl-btn-danger">Delete</button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ============ 08 DISPLAY SURFACES ============ */}
        <section className="dl-section">
          <SectionHead
            idx="08"
            title="Display surfaces"
            note="Empty states, onboarding, marketing: the display fill, the graticule, the signal at full amplitude. A moment, not an ambience — and body copy on the grid sits on a solid shield."
          />
          <div
            className="dl-scope dl-grid dl-tokens dark"
            style={{ padding: "64px 24px 160px", textAlign: "center", overflow: "hidden", border: "1px solid var(--dl-loud-hairline)" }}
          >
            {/* The trace is a readout band along the bottom of the panel —
                it never runs behind the copy, so nothing needs to cut it. */}
            <SignalWave
              w={800}
              h={120}
              amp={38}
              lambda={56}
              tau={170}
              trace="var(--dl-link)"
              style={{ position: "absolute", left: 0, right: 0, bottom: 0, width: "100%", height: 120, opacity: 0.7 }}
            />
            <div style={{ position: "relative" }}>
              <h3 className="dl-d2 dl-display" style={{ margin: 0, color: "var(--dl-loud-text)" }}>Nothing scheduled yet</h3>
              <p
                className="dl-body dl-shield"
                style={{ margin: "12px auto 28px", maxWidth: 380, padding: "10px 14px", color: "var(--dl-loud-muted)" }}
              >
                Drop one video in. Ripple takes care of everywhere it lands.
              </p>
              <button type="button" className="dl-btn dl-btn-primary" style={{ borderColor: "var(--dl-accent-border)" }}>
                Schedule your first post
                <span className="dl-echo" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>

        {/* ============ 09 MOTIF · MOTION ============ */}
        <section className="dl-section">
          <SectionHead
            idx="09"
            title="Motif and motion"
            note="One impulse, a decaying wave train — the ripple as signal, not water. It appears as the loader, the echo, and the cross-section. Motion is an event, never an ambience; reduced-motion stops everything dead."
          />
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
            <div className="dl-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <span className="dl-micro dl-faint-t">The signal — ripple, cross-sectioned</span>
              <SignalWave w={280} h={80} amp={26} lambda={36} tau={64} style={{ width: "100%", height: 72 }} />
              <span className="dl-sm dl-faint-t">Amplitude decays; the grid holds still.</span>
            </div>
            <div className="dl-card" style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "flex-start" }}>
              <span className="dl-micro dl-faint-t">Waiting — RippleLoader (kept)</span>
              <div style={{ display: "flex", gap: 24, alignItems: "center", padding: "12px 0" }}>
                <RippleLoader label="LOADING" size={18} />
                <RippleLoader hideLabel label="Loading" size={28} />
              </div>
            </div>
            <div className="dl-card" style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "flex-start" }}>
              <span className="dl-micro dl-faint-t">Feedback — the echo, on hover</span>
              <button type="button" className="dl-btn dl-btn-primary" style={{ marginTop: 12 }}>
                Hover me
                <span className="dl-echo" aria-hidden="true" />
              </button>
              <span className="dl-sm dl-faint-t">600ms, one square wavefront, then still.</span>
            </div>
            <div className="dl-card">
              <span className="dl-micro dl-faint-t">Timings</span>
              <ul style={{ listStyle: "none", margin: "12px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                <li className="dl-sm"><span className="dl-num">120ms</span> <span className="dl-muted-t">— state: hover, press, check</span></li>
                <li className="dl-sm"><span className="dl-num">200ms</span> <span className="dl-muted-t">— reveal: modal, slide-out</span></li>
                <li className="dl-sm"><span className="dl-num">600ms</span> <span className="dl-muted-t">— echo: one-shot, on intent</span></li>
                <li className="dl-sm"><span className="dl-num">0ms</span> <span className="dl-muted-t">— prefers-reduced-motion</span></li>
              </ul>
            </div>
          </div>
        </section>

        {/* ============ 10 KEPT · TRANSLATED · KILLED ============ */}
        <section className="dl-section">
          <SectionHead idx="10" title="From the Fable field" note="app/fable/ proved this codebase can carry a language. V2.1 keeps the discipline and swaps the metaphor: instrument, not water; signal, not substance." />
          <div className="dl-killgrid">
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-ok)" }}>Kept</span>
              <ul>
                <li className="dl-sm">Route-scoped language (fonts + CSS on one root, zero leakage)</li>
                <li className="dl-sm">Mono numerals as a first-class voice</li>
                <li className="dl-sm">Hairline structure, radius 0, one accent</li>
                <li className="dl-sm">Near-black ground for dark mode</li>
                <li className="dl-sm">RippleLoader — already the motif, untouched</li>
              </ul>
            </div>
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-warn)" }}>Translated</span>
              <ul>
                <li className="dl-sm">Water as substance → the signal: one impulse, a decaying wave train</li>
                <li className="dl-sm">Grain as film → the graticule: texture is structure, never noise</li>
                <li className="dl-sm">Ink on paper → cool ink type on a warm instrument ground</li>
                <li className="dl-sm">WebGL caustics → static SVG geometry (marketing may keep canvases)</li>
              </ul>
            </div>
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-danger)" }}>Killed</span>
              <ul>
                <li className="dl-sm">Warm paper ground + grain overlays</li>
                <li className="dl-sm">Concentric-ring fields on saturated indigo</li>
                <li className="dl-sm">Brick red + earthy green status pairing</li>
                <li className="dl-sm">Offset plate shadows — depth is a frame now</li>
                <li className="dl-sm">Teal #4AE8C8, pills, glass, blur, ambience</li>
              </ul>
            </div>
          </div>
        </section>

        {/* ============ 11 SHARED PRIMITIVES ============ */}
        <section className="dl-section">
          <SectionHead
            idx="11"
            title="Shared primitives"
            note="components/ui/* — the real components, not a redraw. Wave 0 builds them; Waves 2–6 adopt them. StatCard, PageHeader and Avatar ship with no callers migrated; EmptyState and Tabs replaced what already existed and their consumers are already on them."
          />
          <PrimitiveSpecimens theme={theme} />
        </section>
      </main>

      {/* ============ FOOT — the status bar ============ */}
      <footer className="dl-scope dl-tokens dark" style={{ marginTop: 32, borderTop: "1px solid var(--dl-loud-hairline)" }}>
        <div
          className="dl-shell"
          style={{ padding: "24px 20px", display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}
        >
          <span className="dl-micro" style={{ color: "var(--dl-loud-muted)" }}>
            Ripple V2.2 · spec at docs/design/ripple-v2-visual-spec.md
          </span>
          <span className="dl-micro" style={{ color: "var(--dl-loud-muted)" }}>
            WCAG AA — ratios measured
          </span>
          <span className="dl-micro" style={{ color: "var(--dl-loud-muted)" }}>
            Signal · Grid · Klein {palette.accent}
          </span>
        </div>
      </footer>
    </div>
  );
}

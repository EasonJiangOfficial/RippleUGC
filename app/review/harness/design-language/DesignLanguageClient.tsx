"use client";

import { useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * RIPPLE V2 — PAPER · INK · KLEIN
 *
 * One language, carried by structure (type, hairlines, one pigment), not by
 * decoration. Loud surfaces (ink fills) get grain and the interference motif;
 * working surfaces get the same system expressed as typography and rule
 * lines. Every color pairing below is WCAG-measured — the ratios printed on
 * the swatches are computed, not eyeballed.
 */

type Theme = "light" | "dark";

/* ------------------------------------------------------------------ */
/* CSS — scoped to .dl-root, FABLE_CSS-style. Nothing leaks.           */
/* ------------------------------------------------------------------ */

const CSS = `
.dl-root {
  /* PAPER (light) */
  --dl-bg: #F2F1EE;
  --dl-raised: #FAF9F6;
  --dl-text: #1B2A4A;
  --dl-muted: #4E5A72;
  --dl-faint: #5E6883;
  --dl-accent: #002FA7;          /* International Klein Blue. The one accent. */
  --dl-accent-hover: #00278C;
  --dl-accent-label: #FFFFFF;
  --dl-accent-border: transparent;
  --dl-link: #002FA7;
  --dl-focus: #002FA7;
  --dl-hairline: rgba(27, 42, 74, 0.14);
  --dl-border: rgba(27, 42, 74, 0.55);
  --dl-loud: #1B2A4A;            /* ink — large fills, empty states, masthead */
  --dl-loud-text: #E9E9E4;
  --dl-loud-muted: #A3AABF;
  --dl-loud-hairline: rgba(233, 233, 228, 0.16);
  --dl-sel: rgba(0, 47, 167, 0.08);
  --dl-hover-row: rgba(27, 42, 74, 0.04);
  --dl-ok: #0E7A46;
  --dl-warn: #8A5A00;
  --dl-danger: #C0311A;
  --dl-danger-label: #FFFFFF;
  --dl-scrim: rgba(27, 42, 74, 0.45);
  --dl-plate: rgba(27, 42, 74, 0.10);  /* hard offset plate shadow */
  --color-primary: #002FA7;      /* RippleLoader reads this */

  background: var(--dl-bg);
  color: var(--dl-text);
  font-family: var(--font-inter), ui-sans-serif, system-ui, sans-serif;
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  min-height: 100vh;
}
.dl-root.dark {
  /* NIGHT (dark) — its own identity: near-black ground, chalk type,
     ink as the elevated surface, Klein lifted only where it must read. */
  --dl-bg: #07090F;
  --dl-raised: #0D1220;
  --dl-text: #E9E9E4;
  --dl-muted: #A3AABF;
  --dl-faint: #818BA6;
  --dl-accent: #002FA7;          /* the pigment does not change in the dark */
  --dl-accent-hover: #003BD1;
  --dl-accent-label: #FFFFFF;
  --dl-accent-border: rgba(124, 150, 255, 0.45);
  --dl-link: #7C96FF;            /* Klein, lifted to read on night */
  --dl-focus: #7C96FF;
  --dl-hairline: rgba(233, 233, 228, 0.13);
  --dl-border: rgba(233, 233, 228, 0.42);
  --dl-loud: #1B2A4A;
  --dl-loud-text: #E9E9E4;
  --dl-loud-muted: #A3AABF;
  --dl-loud-hairline: rgba(233, 233, 228, 0.16);
  --dl-sel: rgba(124, 150, 255, 0.14);
  --dl-hover-row: rgba(233, 233, 228, 0.05);
  --dl-ok: #4CC38A;
  --dl-warn: #E2B93B;
  --dl-danger: #F07862;
  --dl-danger-label: #FFFFFF;
  --dl-scrim: rgba(0, 0, 0, 0.60);
  --dl-plate: rgba(0, 0, 0, 0.45);
  --color-primary: #7C96FF;
}

.dl-root ::selection { background: rgba(0, 47, 167, 0.85); color: #FFFFFF; }
.dl-root.dark ::selection { background: rgba(124, 150, 255, 0.35); color: #E9E9E4; }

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

/* -- texture: grain lives ONLY on loud fills ----------------------- */
.dl-loud-surface { position: relative; background: var(--dl-loud); color: var(--dl-loud-text); overflow: hidden; }
/*
 * Grain sits BEHIND content, never on top of it.
 *
 * This was a real bug, not a nicety: an absolutely-positioned ::after with no
 * z-index paints ABOVE in-flow siblings, so the noise tile was landing on the
 * glyphs rather than the fill. At 8% overlay on a ~15px lede that is precisely
 * the "unreadable, misreads as a dirty screen" failure this spec's own texture
 * rule names — and the spec page was demonstrating it while forbidding it.
 */
.dl-grain::after {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  z-index: 0;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)'/%3E%3C/svg%3E");
  background-size: 140px 140px;
  opacity: 0.08; mix-blend-mode: overlay;
}
.dl-loud-surface > * { position: relative; z-index: 1; }
/*
 * Occlude the grain behind sub-display copy.
 *
 * The rule is "never under text blocks smaller than display sizes". Fixing the
 * stacking above already restores legibility, but the rule is written as an
 * absolute and the page has to be able to be read literally — an implementer
 * copying this file should not find grain under 15px text anywhere in it. A
 * solid plate in the surface's own fill colour is invisible as a shape and
 * removes the texture exactly where the rule says it must not be.
 */
.dl-degrain { background: var(--dl-loud); }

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
.dl-btn-danger { background: var(--dl-danger-fill, var(--dl-danger)); color: var(--dl-danger-label); }
.dl-root.dark .dl-btn-danger { background: #C0311A; }
.dl-btn-danger:hover { filter: brightness(0.92); }
.dl-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
.dl-btn[disabled]:active { transform: none; }
.dl-focus-demo { outline: 2px solid var(--dl-focus); outline-offset: 2px; }

/* the echo — one action, a consequence that propagates */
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
.dl-switch[aria-checked="true"]::after { transform: translateX(16px); background: #FFFFFF; }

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

/* -- cards / modal ------------------------------------------------- */
.dl-card { background: var(--dl-raised); border: 1px solid var(--dl-hairline); padding: 20px; }
.dl-card-hover { transition: transform 160ms cubic-bezier(0.2, 0, 0, 1), box-shadow 160ms cubic-bezier(0.2, 0, 0, 1), border-color 160ms; }
.dl-card-hover:hover { transform: translate(-2px, -2px); box-shadow: 6px 6px 0 0 var(--dl-plate); border-color: var(--dl-border); }
.dl-modal-stage { position: relative; min-height: 400px; background: var(--dl-bg); border: 1px solid var(--dl-hairline); overflow: hidden; }
.dl-modal-scrim { position: absolute; inset: 0; background: var(--dl-scrim); }
.dl-modal { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(440px, calc(100% - 40px)); background: var(--dl-raised); border: 1px solid var(--dl-hairline); box-shadow: 8px 8px 0 0 var(--dl-plate); }
.dl-root.dark .dl-modal { background: var(--dl-loud); border-color: var(--dl-loud-hairline); }
.dl-root.dark .dl-modal .dl-muted-t { color: var(--dl-loud-muted); }

/* -- swatches ------------------------------------------------------ */
.dl-swatchgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 12px; }
.dl-swatch-chip { height: 96px; padding: 10px 12px; display: flex; flex-direction: column; justify-content: space-between; border: 1px solid var(--dl-hairline); }
.dl-theme-panel { padding: 24px; border: 1px solid var(--dl-hairline); }

/* -- spacing / grid demo ------------------------------------------- */
.dl-spacerow { display: flex; align-items: flex-end; gap: 20px; flex-wrap: wrap; }
.dl-spacebar { background: var(--dl-accent); width: 24px; }
.dl-root.dark .dl-spacebar { background: var(--dl-link); }

/* -- motif ---------------------------------------------------------
 *
 * STATIC. This class previously ran "dl-drift 14s infinite alternate" — a
 * (NB: no backticks anywhere in this block — the whole stylesheet is a JS
 * template literal, so one backtick in a comment ends it and 500s the page.)
 * permanent, slow scale on the masthead ring field. It was guarded for
 * reduced-motion, so it was not an accessibility failure; it was a rule
 * failure, and a louder one. The motion section of this spec says, in its own
 * words: "Motion is an event, never an ambience... no infinite loops outside
 * the loader." A 14-second breathing background is the definition of ambience,
 * and the page asserting the rule was the page breaking it.
 *
 * The field reads better still, too: interference is a frozen diagram of a
 * moment, not a thing that idles.
 */
.dl-rings-slow { transform-origin: center; }

/* -- kill list ----------------------------------------------------- */
.dl-killgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1px; background: var(--dl-hairline); border: 1px solid var(--dl-hairline); }
.dl-killcol { background: var(--dl-raised); padding: 20px; }
.dl-killcol ul { margin: 12px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }

/* -- reduced motion: an interference pattern is exactly what triggers
     vestibular discomfort. Everything decorative stops dead. -------- */
@media (prefers-reduced-motion: reduce) {
  .dl-root .dl-echo, .dl-root .dl-rings-slow { animation: none !important; }
  .dl-root .dl-btn, .dl-root .dl-card-hover, .dl-root .dl-switch::after,
  .dl-root .dl-table tbody tr, .dl-root .dl-input, .dl-root .dl-select { transition: none !important; }
  .dl-root .dl-card-hover:hover { transform: none; }
  .dl-root .dl-btn:active { transform: none; }
}
`;

/* ------------------------------------------------------------------ */
/* Motif geometry — flat, printable interference. No WebGL.            */
/* ------------------------------------------------------------------ */

function Rings({
  cx,
  cy,
  count,
  step,
  start = 10,
  stroke,
  strokeWidth = 1,
  opacity = 1,
}: {
  cx: number;
  cy: number;
  count: number;
  step: number;
  start?: number;
  stroke: string;
  strokeWidth?: number;
  opacity?: number;
}) {
  const circles = [];
  for (let i = 0; i < count; i++) {
    circles.push(
      <circle
        key={i}
        cx={cx}
        cy={cy}
        r={start + i * step}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        opacity={opacity * (1 - (i / count) * 0.55)}
      />,
    );
  }
  return <g>{circles}</g>;
}

/** Two drop-points; their wave trains cross. The product's name, drawn. */
function Interference({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 640 420"
      className={className}
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <Rings cx={205} cy={230} count={11} step={30} stroke="currentColor" opacity={0.5} />
      <Rings cx={475} cy={150} count={9} step={30} stroke="currentColor" opacity={0.35} />
      <circle cx={205} cy={230} r={3.5} fill="currentColor" />
      <circle cx={475} cy={150} r={3.5} fill="currentColor" />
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

type SwatchDef = {
  hex: string;
  name: string;
  role: string;
  fg: string;
  ratio?: string;
};

function Swatch({ s }: { s: SwatchDef }) {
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

const LIGHT_SWATCHES: SwatchDef[] = [
  { hex: "#F2F1EE", name: "paper", role: "ground", fg: "#1B2A4A" },
  { hex: "#FAF9F6", name: "paper-raised", role: "cards · tables", fg: "#1B2A4A" },
  { hex: "#1B2A4A", name: "ink", role: "text · loud fills", fg: "#E9E9E4", ratio: "12.59:1" },
  { hex: "#4E5A72", name: "ink-muted", role: "secondary text", fg: "#FFFFFF", ratio: "6.14:1" },
  { hex: "#5E6883", name: "ink-faint", role: "captions", fg: "#FFFFFF", ratio: "4.91:1" },
  { hex: "#002FA7", name: "klein", role: "the one accent", fg: "#FFFFFF", ratio: "9.46:1 · lbl 10.69:1" },
  { hex: "#0E7A46", name: "ok", role: "posted · paid", fg: "#FFFFFF", ratio: "4.78:1" },
  { hex: "#8A5A00", name: "warn", role: "review · expiring", fg: "#FFFFFF", ratio: "5.25:1" },
  { hex: "#C0311A", name: "danger", role: "failed · riso red", fg: "#FFFFFF", ratio: "5.03:1 · lbl 5.68:1" },
];

const DARK_SWATCHES: SwatchDef[] = [
  { hex: "#07090F", name: "night", role: "ground", fg: "#E9E9E4" },
  { hex: "#0D1220", name: "night-raised", role: "cards · tables", fg: "#E9E9E4" },
  { hex: "#1B2A4A", name: "ink", role: "elevated: modals · popovers", fg: "#E9E9E4", ratio: "11.68:1" },
  { hex: "#E9E9E4", name: "chalk", role: "text", fg: "#07090F", ratio: "16.34:1" },
  { hex: "#A3AABF", name: "chalk-muted", role: "secondary text", fg: "#07090F", ratio: "8.59:1" },
  { hex: "#7C96FF", name: "klein-lift", role: "links · focus · active", fg: "#07090F", ratio: "7.26:1" },
  { hex: "#002FA7", name: "klein", role: "button fill (bordered)", fg: "#FFFFFF", ratio: "lbl 10.69:1" },
  { hex: "#4CC38A", name: "ok", role: "posted · paid", fg: "#07090F", ratio: "8.99:1" },
  { hex: "#F07862", name: "danger", role: "failed", fg: "#07090F", ratio: "7.17:1" },
];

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
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function DesignLanguageClient({ initialTheme }: { initialTheme: Theme }) {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [switchOn, setSwitchOn] = useState(true);

  return (
    <div className={`dl-root${theme === "dark" ? " dark" : ""}`}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* ============ MASTHEAD — a loud surface, used correctly ============ */}
      <header className="dl-loud-surface dl-grain">
        <div
          aria-hidden="true"
          style={{ position: "absolute", inset: 0, color: "var(--dl-loud-text)", opacity: 0.17 }}
        >
          <Interference className="dl-rings-slow" />
        </div>
        <div className="dl-shell" style={{ position: "relative", padding: "28px 20px 56px" }}>
          {/* Both the eyebrow and the INACTIVE theme toggle are 11px micro on a
              grained fill — the two the first plating pass missed, because it
              plated the blocks that looked like body copy instead of measuring.
              The eyebrow gets its own plate; the toggle group gets one below
              (its active button already had a fill, which is why only "Night"
              showed up in the audit). */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
            <span
              className="dl-micro dl-degrain"
              style={{ color: "var(--dl-loud-muted)", padding: "5px 9px" }}
            >
              RIPPLE — VISUAL LANGUAGE V2
            </span>
            <div
              className="dl-degrain"
              style={{ display: "flex", gap: 1, border: "1px solid var(--dl-loud-hairline)" }}
              role="group"
              aria-label="Theme"
            >
              {(["light", "dark"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  className="dl-micro"
                  style={{
                    padding: "6px 14px",
                    background: theme === t ? "var(--dl-accent)" : "transparent",
                    color: theme === t ? "#FFFFFF" : "var(--dl-loud-muted)",
                    border: 0,
                    cursor: "pointer",
                  }}
                >
                  {t === "light" ? "Paper" : "Night"}
                </button>
              ))}
            </div>
          </div>

          <h1 className="dl-d1 dl-display" style={{ margin: "72px 0 0", color: "var(--dl-loud-text)" }}>
            Paper. Ink.<br />
            {/* On the loud ink ground, Klein must lift to read in BOTH themes:
                #7C96FF on #1B2A4A measures 5.19:1; raw #002FA7 would vanish. */}
            <span style={{ color: "#7C96FF" }}>Klein.</span>
          </h1>

          <div style={{ display: "flex", gap: 24, marginTop: 40, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ width: 120, height: 120, background: "#002FA7", flexShrink: 0, display: "flex", alignItems: "flex-end", padding: 10 }}>
              <span className="dl-micro" style={{ color: "#FFFFFF" }}>IKB<br />#002FA7</span>
            </div>
            {/* `dl-degrain`: this paragraph is sub-display copy sitting on a
                grained fill, which the texture rule forbids. The plate keeps
                the sentence below literally true of the element saying it. */}
            <p
              className="dl-body dl-degrain"
              style={{ maxWidth: 460, margin: 0, padding: "14px 16px", color: "var(--dl-loud-muted)" }}
            >
              One pigment, hard edges, ink on warm paper. The bravery is the
              system — a Swiss timetable, a riso poster, and a 147-row planner
              can all speak it. Grain lives on surfaces like this one; it never
              sits under body copy — including this paragraph, which sits on its
              own plate so the rule holds where it is stated.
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
            note="Every ratio printed below is measured (WCAG 2.x). Klein is the only voice with an opinion; everything else is ink, paper, chalk, night."
          />
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            <div
              className="dl-theme-panel"
              style={{ background: "#F2F1EE", color: "#1B2A4A", "--dl-hairline": "rgba(27,42,74,0.16)" } as React.CSSProperties}
            >
              <div className="dl-micro" style={{ marginBottom: 16, color: "#4E5A72" }}>Paper — light</div>
              <div className="dl-swatchgrid">
                {LIGHT_SWATCHES.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
            <div
              className="dl-theme-panel"
              style={{ background: "#07090F", color: "#E9E9E4", borderColor: "rgba(233,233,228,0.13)", "--dl-hairline": "rgba(233,233,228,0.15)" } as React.CSSProperties}
            >
              <div className="dl-micro" style={{ marginBottom: 16, color: "#A3AABF" }}>Night — dark, its own identity</div>
              <div className="dl-swatchgrid">
                {DARK_SWATCHES.map((s) => (
                  <Swatch key={s.name} s={s} />
                ))}
              </div>
            </div>
          </div>
          <p className="dl-sm dl-muted-t" style={{ maxWidth: 720, marginTop: 24 }}>
            Why true IKB over #2B2BE8: the brighter blue is a screen color —
            every 2026 SaaS gradient lives next door to it. #002FA7 is a
            pigment with a patent and a history; on warm paper it reads as
            printed ink, which is what the moodboard (riso, cyanotype) actually
            shows. It also buys headroom: 10.69:1 behind white button labels,
            9.46:1 as link text. In the dark it keeps its fill on buttons and
            lifts to #7C96FF only where it must be read.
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
            <div style={{ display: "flex", gap: 24, alignItems: "baseline", padding: "18px 0", flexWrap: "wrap" }}>
              <span className="dl-micro dl-faint-t" style={{ width: 88, flexShrink: 0 }}>micro</span>
              <span className="dl-micro">Scheduled · Instagram · 60-day token</span>
              <span className="dl-micro dl-faint-t" style={{ marginLeft: "auto" }}>11 / caps / +8% tracking</span>
            </div>
          </div>
        </section>

        {/* ============ 03 GRID · SPACE · EDGE ============ */}
        <section className="dl-section">
          <SectionHead
            idx="03"
            title="Grid, space, edge"
            note="4px base. Radius is 0; 2px only on elements under 24px tall (tags, checks). Depth is a printed plate offset, never a blur."
          />
          <div className="dl-spacerow">
            {[4, 8, 12, 16, 24, 32, 48, 64].map((s) => (
              <div key={s} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}>
                <div className="dl-spacebar" style={{ height: s }} />
                <span className="dl-micro dl-faint-t">{s}</span>
              </div>
            ))}
            <div style={{ marginLeft: "auto", display: "flex", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
              <div style={{ textAlign: "center" }}>
                <div style={{ width: 64, height: 40, border: "1px solid var(--dl-border)", borderRadius: 0 }} />
                <span className="dl-micro dl-faint-t">r-0</span>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ width: 64, height: 20, border: "1px solid var(--dl-border)", borderRadius: 2 }} />
                <span className="dl-micro dl-faint-t">r-2</span>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ width: 64, height: 40, background: "var(--dl-raised)", border: "1px solid var(--dl-hairline)", boxShadow: "5px 5px 0 0 var(--dl-plate)" }} />
                <span className="dl-micro dl-faint-t">plate</span>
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
                      <path d="M2 6.5L4.7 9L10 3.5" stroke="#FFFFFF" strokeWidth="1.8" />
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
            note="147 rows, hours of staring. No grain, no gradients, no zebra — the bravery here is a Swiss timetable: hairlines, mono numerals, Klein spent only on selection and the primary action."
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
            note="Flat by default. Interactive cards lift onto a printed plate — a hard offset, never a blur. The modal is the plate at full weight; in the dark it sits on ink, the elevated surface."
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

        {/* ============ 08 LOUD SURFACES ============ */}
        <section className="dl-section">
          <SectionHead
            idx="08"
            title="Loud surfaces"
            note="Empty states, onboarding, marketing: ink fill, grain, the motif at full size. This is where the poster lives inside the product — a moment, not an ambience."
          />
          <div className="dl-loud-surface dl-grain" style={{ padding: "72px 24px", textAlign: "center" }}>
            <div aria-hidden="true" style={{ position: "absolute", inset: 0, color: "var(--dl-loud-text)", opacity: 0.12, display: "flex", justifyContent: "center" }}>
              <svg viewBox="0 0 640 420" style={{ height: "100%", width: "auto" }} preserveAspectRatio="xMidYMid meet">
                <Rings cx={320} cy={210} count={10} step={26} stroke="currentColor" />
                <circle cx={320} cy={210} r={3.5} fill="currentColor" />
              </svg>
            </div>
            <div style={{ position: "relative" }}>
              <h3 className="dl-d2 dl-display" style={{ margin: 0, color: "var(--dl-loud-text)" }}>Nothing scheduled yet</h3>
              <p
                className="dl-body dl-degrain"
                style={{ margin: "12px auto 28px", maxWidth: 380, padding: "10px 14px", color: "var(--dl-loud-muted)" }}
              >
                Drop one video in. Ripple takes care of everywhere it lands.
              </p>
              <button type="button" className="dl-btn dl-btn-primary" style={{ borderColor: "rgba(124,150,255,0.45)" }}>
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
            note="One action, many consequences: concentric rings for waiting, arrival, and emphasis. Motion is an event, never an ambience — and reduced-motion stops every ring dead."
          />
          <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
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
              <span className="dl-sm dl-faint-t">600ms, one wavefront, then still.</span>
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
          <SectionHead idx="10" title="From the Fable field" note="app/fable/ proved this codebase can carry a language. What crosses over, and what stays in the water." />
          <div className="dl-killgrid">
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-ok)" }}>Kept</span>
              <ul>
                <li className="dl-sm">Route-scoped language (fonts + CSS on one root, zero leakage)</li>
                <li className="dl-sm">Grain as film — but demoted to loud fills only</li>
                <li className="dl-sm">Mono numerals as a first-class voice</li>
                <li className="dl-sm">Near-black ground for dark mode</li>
                <li className="dl-sm">RippleLoader — already the motif, untouched</li>
              </ul>
            </div>
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-warn)" }}>Translated</span>
              <ul>
                <li className="dl-sm">Water as substance → ripple as diagram: flat, printable interference</li>
                <li className="dl-sm">WebGL caustics → static SVG geometry (marketing may keep canvases)</li>
                <li className="dl-sm">Immersive dark world → Night, a working theme with the same soul</li>
              </ul>
            </div>
            <div className="dl-killcol">
              <span className="dl-micro" style={{ color: "var(--dl-danger)" }}>Killed</span>
              <ul>
                <li className="dl-sm">Teal #4AE8C8 — one accent means one; Klein doesn't share</li>
                <li className="dl-sm">12px radii and pill buttons</li>
                <li className="dl-sm">Cool grey #F7F7F8 ground</li>
                <li className="dl-sm">Blur shadows, glass, ambient gradients</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      {/* ============ FOOT ============ */}
      <footer className="dl-loud-surface dl-grain" style={{ marginTop: 32 }}>
        {/* `dl-degrain` on the plate: micro is the SMALLEST type in the system,
            so it is the last place grain may sit. Applied to the row rather
            than each span so the two labels share one continuous plate. */}
        <div
          className="dl-shell dl-degrain"
          style={{ position: "relative", padding: "40px 20px", display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}
        >
          <span className="dl-micro" style={{ color: "var(--dl-loud-muted)" }}>
            Ripple V2 · spec at docs/design/ripple-v2-visual-spec.md
          </span>
          <span className="dl-micro" style={{ color: "var(--dl-loud-muted)" }}>
            Paper · Ink · Klein #002FA7
          </span>
        </div>
      </footer>
    </div>
  );
}

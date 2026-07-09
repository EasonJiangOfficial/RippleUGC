/**
 * Generative 2D drawers for THE CHANNEL mini-canvases (React wrapper lives
 * in ChannelCanvas.tsx). Aqua on ink only. Every frame is a pure function of
 * time: reduced motion paints one representative frame (FINAL_T) and stops,
 * and each loop opens at a developed state (START_T), never an empty stage.
 */

import { accentAlpha, inkLineAlpha, FABLE } from "./tokens";

export type ChannelVariant = "stone" | "grid" | "broadcast" | "chart";

export type ChannelDrawer = (
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  monoFont: string,
) => void;

export const FINAL_T: Record<ChannelVariant, number> = {
  stone: 2.1,
  grid: 6.2,
  broadcast: 2.7,
  chart: 5.2,
};

export const START_T: Record<ChannelVariant, number> = {
  stone: 0,
  grid: 2.6,
  broadcast: 0.6,
  chart: 1.6,
};

function hash(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function drawStone(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const ct = t % 3.8;
  const cx = w * 0.5;
  const impactY = h * 0.6;

  // Water line, wobbling gently after impact.
  c.strokeStyle = inkLineAlpha(0.12);
  c.lineWidth = 1;
  c.beginPath();
  for (let x = 0; x <= w; x += 4) {
    const wob =
      ct > 0.9 ? Math.sin(x * 0.05 - (ct - 0.9) * 6) * 2.4 * Math.exp(-(ct - 0.9)) : 0;
    const y = impactY + wob * Math.exp(-Math.abs(x - cx) / (w * 0.25));
    if (x === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.stroke();

  // The stone: falls for 0.9s with ease-in, then is gone beneath.
  if (ct < 0.9) {
    const p = ct / 0.9;
    const y = h * 0.08 + (impactY - h * 0.08) * p * p;
    c.fillStyle = accentAlpha(0.9);
    c.beginPath();
    c.arc(cx, y, 4.5, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = accentAlpha(0.18);
    c.beginPath();
    c.arc(cx, y - 14 * (1 - p), 2.5, 0, Math.PI * 2);
    c.fill();
  }

  // Rings after impact.
  for (let j = 0; j < 3; j++) {
    const age = ct - 0.9 - j * 0.34;
    if (age <= 0) continue;
    const r = age * w * 0.2;
    const alpha = Math.max(0, 1 - age / 2.0) * 0.5;
    if (alpha <= 0) continue;
    c.strokeStyle = accentAlpha(alpha);
    c.lineWidth = 1.4;
    c.beginPath();
    c.ellipse(cx, impactY, r, r * 0.32, 0, 0, Math.PI * 2);
    c.stroke();
  }

  // Sinking specks below the surface.
  for (let i = 0; i < 7; i++) {
    const age = ct - 0.9;
    if (age <= 0) continue;
    const a = hash(i + 40) * Math.PI - Math.PI / 2;
    const speed = 12 + hash(i + 80) * 26;
    const x = cx + Math.cos(a) * age * speed;
    const y = impactY + 6 + age * (14 + hash(i) * 20);
    const alpha = Math.max(0, 1 - age / 1.9) * 0.55;
    if (y > h - 4 || alpha <= 0) continue;
    c.fillStyle = accentAlpha(alpha);
    c.beginPath();
    c.arc(x, y, 1.6, 0, Math.PI * 2);
    c.fill();
  }
}

/** Posting hours down the left rail of the week grid. */
const GRID_HOURS = ["08", "12", "16", "20"] as const;
const GRID_COLS = 7;
const GRID_ROWS = GRID_HOURS.length;
const GRID_SLOTS = GRID_COLS * GRID_ROWS;

function drawGrid(
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  monoFont: string,
) {
  const progress = Math.min(((t % 7.4) / 7.4) * 1.22, 1);
  const filled = Math.floor(progress * GRID_SLOTS);

  // A real week: left gutter for hour labels, top gutter for weekday ticks.
  const left = Math.max(w * 0.13, 40);
  const top = Math.max(h * 0.14, 30);
  const right = w * 0.08;
  const bottom = h * 0.12;
  const gw = (w - left - right) / (GRID_COLS - 1);
  const gh = (h - top - bottom) / (GRID_ROWS - 1);

  // 7-column rhythm: ultra-faint day columns, weekday tick at each head.
  for (let col = 0; col < GRID_COLS; col++) {
    const x = left + col * gw;
    c.strokeStyle = inkLineAlpha(0.05);
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, top - 6);
    c.lineTo(x, h - bottom + 8);
    c.stroke();
    c.strokeStyle = inkLineAlpha(0.28);
    c.beginPath();
    c.moveTo(x, top - 14);
    c.lineTo(x, top - 8);
    c.stroke();
  }

  // Hour labels down the left, tabular mono.
  c.font = `500 10px ${monoFont}`;
  c.textAlign = "right";
  c.textBaseline = "middle";
  c.fillStyle = inkLineAlpha(0.4);
  for (let row = 0; row < GRID_ROWS; row++) {
    c.fillText(GRID_HOURS[row], left - 14, top + row * gh);
  }

  // Slots fill day by day, hour by hour: a week scheduling itself in order.
  for (let i = 0; i < GRID_SLOTS; i++) {
    const col = Math.floor(i / GRID_ROWS);
    const row = i % GRID_ROWS;
    const x = left + col * gw;
    const y = top + row * gh;
    const isFilled = i < filled;
    const isLatest = i === filled - 1;
    if (isFilled) {
      const r = isLatest ? 5.0 + Math.sin(t * 6) * 1.1 : 4.2;
      c.fillStyle = accentAlpha(isLatest ? 1 : 0.72);
      if (isLatest) {
        c.shadowColor = FABLE.accent;
        c.shadowBlur = 10;
      }
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
      c.shadowBlur = 0;
    } else {
      c.fillStyle = inkLineAlpha(0.13);
      c.beginPath();
      c.arc(x, y, 2.6, 0, Math.PI * 2);
      c.fill();
    }
  }
}

function drawBroadcast(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const src = { x: w * 0.16, y: h * 0.5 };
  const nodes = [
    { x: w * 0.76, y: h * 0.14 },
    { x: w * 0.86, y: h * 0.38 },
    { x: w * 0.86, y: h * 0.62 },
    { x: w * 0.76, y: h * 0.86 },
  ];

  // Faint connection curves.
  c.strokeStyle = inkLineAlpha(0.07);
  c.lineWidth = 1;
  for (const n of nodes) {
    c.beginPath();
    c.moveTo(src.x, src.y);
    c.quadraticCurveTo((src.x + n.x) / 2, src.y + (n.y - src.y) * 0.15, n.x, n.y);
    c.stroke();
  }

  // Expanding rings from the source, one every 1.3s.
  const speed = w * 0.3;
  const ringAges = [t % 1.3, (t % 1.3) + 1.3, (t % 1.3) + 2.6];
  for (const age of ringAges) {
    const r = age * speed;
    const maxR = w * 0.95;
    if (r > maxR) continue;
    c.strokeStyle = accentAlpha(Math.max(0, 1 - r / maxR) * 0.45);
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(src.x, src.y, r, -Math.PI / 2.2, Math.PI / 2.2);
    c.stroke();
  }

  // Source node.
  c.fillStyle = accentAlpha(1);
  c.shadowColor = FABLE.accent;
  c.shadowBlur = 12;
  c.beginPath();
  c.arc(src.x, src.y, 5, 0, Math.PI * 2);
  c.fill();
  c.shadowBlur = 0;

  // Platform nodes flash as a ring front passes them.
  for (const n of nodes) {
    const d = Math.hypot(n.x - src.x, n.y - src.y);
    let flash = 0;
    for (const age of ringAges) {
      flash += Math.exp(-Math.abs(age * speed - d) / 14);
    }
    flash = Math.min(flash, 1);
    c.fillStyle = accentAlpha(0.35 + flash * 0.65);
    if (flash > 0.4) {
      c.shadowColor = FABLE.accent;
      c.shadowBlur = 14 * flash;
    }
    c.beginPath();
    c.arc(n.x, n.y, 3.6 + flash * 2.4, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;
  }
}

function drawChart(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const reveal = Math.min(((t % 7.6) / 7.6) * 1.55, 1);
  const pad = Math.min(w, h) * 0.13;
  const bw = w - pad * 2;
  const bh = h - pad * 2;
  const N = 48;

  // Baseline.
  c.strokeStyle = inkLineAlpha(0.12);
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(pad, h - pad);
  c.lineTo(w - pad, h - pad);
  c.stroke();

  const pts: Array<[number, number]> = [];
  const shown = Math.max(2, Math.floor(N * reveal));
  for (let i = 0; i < shown; i++) {
    const f = i / (N - 1);
    const v = 0.1 + 0.78 * Math.pow(f, 1.35) + (hash(i) - 0.5) * 0.07 * (1 - f * 0.4);
    pts.push([pad + f * bw, h - pad - v * bh]);
  }
  const grad = c.createLinearGradient(0, pad, 0, h - pad);
  grad.addColorStop(0, accentAlpha(0.22));
  grad.addColorStop(1, accentAlpha(0));
  c.fillStyle = grad;
  c.beginPath();
  c.moveTo(pts[0][0], h - pad);
  for (const [x, y] of pts) c.lineTo(x, y);
  c.lineTo(pts[pts.length - 1][0], h - pad);
  c.closePath();
  c.fill();
  c.strokeStyle = accentAlpha(0.9);
  c.lineWidth = 1.8;
  c.lineJoin = "round";
  c.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) c.moveTo(pts[i][0], pts[i][1]);
    else c.lineTo(pts[i][0], pts[i][1]);
  }
  c.stroke();

  // Endpoint pulse.
  const [ex, ey] = pts[pts.length - 1];
  c.fillStyle = accentAlpha(1);
  c.shadowColor = FABLE.accent;
  c.shadowBlur = 10;
  c.beginPath();
  c.arc(ex, ey, 3.4 + Math.sin(t * 5) * 0.8, 0, Math.PI * 2);
  c.fill();
  c.shadowBlur = 0;
}

export const DRAWERS: Record<ChannelVariant, ChannelDrawer> = {
  stone: drawStone,
  grid: drawGrid,
  broadcast: drawBroadcast,
  chart: drawChart,
};

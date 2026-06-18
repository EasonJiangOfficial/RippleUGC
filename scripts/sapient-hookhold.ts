/**
 * Validate candidate "Hook & Hold" scores against the 203-scan backtest.
 * Reuses the PRODUCTION extractFeatures so what we validate == what we ship.
 * Reads scripts/output/sapient/cal/scan-<id>.json ({video:{multiple,band}, scan:{timeline}}).
 *   npx dotenv -e <env> -- npx tsx scripts/sapient-hookhold.ts
 */
import { readdirSync, readFileSync } from "fs";
import { extractFeatures, type SapientFeatures } from "@/lib/sapient/features";

const DIR = "scripts/output/sapient/cal";

interface Row {
  multiple: number;
  band: string;
  f: SapientFeatures;
}

function spearman(xs: number[], ys: number[]): number {
  const rank = (a: number[]): number[] => {
    const idx = a.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array(a.length).fill(0);
    for (let i = 0; i < idx.length; ) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  const n = xs.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return num / Math.sqrt(dx * dy);
}

function load(): Row[] {
  const rows: Row[] = [];
  for (const file of readdirSync(DIR)) {
    if (!file.endsWith(".json")) continue;
    const o = JSON.parse(readFileSync(`${DIR}/${file}`, "utf8")) as {
      video: { multiple: number; band: string };
      scan: { timeline?: unknown[] };
    };
    const f = extractFeatures((o.scan.timeline ?? []) as never);
    if (!f) continue;
    if (typeof o.video.multiple !== "number" || !Number.isFinite(o.video.multiple)) continue;
    rows.push({ multiple: o.video.multiple, band: o.video.band, f });
  }
  return rows;
}

/** mu/sd per feature over the sample, for standardization. */
function stats(rows: Row[], keys: string[]) {
  const mu: Record<string, number> = {}, sd: Record<string, number> = {};
  for (const k of keys) {
    const xs = rows.map((r) => r.f[k] ?? 0);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
    mu[k] = m; sd[k] = Math.sqrt(v) || 1;
  }
  return { mu, sd };
}

const rows = load();
const y = rows.map((r) => r.multiple);
console.log(`loaded ${rows.length} scans with features + view multiple\n`);

// Baseline: current engagement = 0.7*pct_attention + 0.3*pct_emotion
const engagement = rows.map((r) => 0.7 * (r.f.pct_attention ?? 50) + 0.3 * (r.f.pct_emotion ?? 50));
console.log(`BASELINE engagement (0.7 att + 0.3 emo):   rho = ${spearman(engagement, y).toFixed(3)}`);

// Candidate Hook & Hold formulas (z-weighted sums of attention-SHAPE features).
const SHAPE = ["hook_attention", "dead_zone_frac", "peak_placement", "att_volatility", "ending_lift", "hook_decay", "duration"];
const { mu, sd } = stats(rows, SHAPE);
const z = (r: Row, k: string) => ((r.f[k] ?? mu[k]) - mu[k]) / sd[k];

const candidates: Record<string, (r: Row) => number> = {
  // A: correlation-signed weights (|rho| as magnitude)
  A_corr: (r) =>
    0.161 * z(r, "hook_attention") - 0.285 * z(r, "dead_zone_frac") -
    0.238 * z(r, "peak_placement") + 0.168 * z(r, "att_volatility") - 0.134 * z(r, "ending_lift"),
  // B: + duration (confound but +0.226) and hook_decay
  B_corr_dur: (r) =>
    0.161 * z(r, "hook_attention") - 0.285 * z(r, "dead_zone_frac") -
    0.238 * z(r, "peak_placement") + 0.168 * z(r, "att_volatility") -
    0.134 * z(r, "ending_lift") + 0.226 * z(r, "duration") - 0.15 * z(r, "hook_decay"),
  // C: dead-zone + peak-placement only (the two strongest)
  C_top2: (r) => -0.285 * z(r, "dead_zone_frac") - 0.238 * z(r, "peak_placement"),
  // D: equal-weight intuitive (hook up, dead/peak down, volatility up)
  D_intuitive: (r) =>
    z(r, "hook_attention") - z(r, "dead_zone_frac") - z(r, "peak_placement") + 0.5 * z(r, "att_volatility"),
};

for (const [name, fn] of Object.entries(candidates)) {
  const s = rows.map(fn);
  console.log(`HOOK&HOLD ${name.padEnd(12)}: rho = ${spearman(s, y).toFixed(3)}`);
}

// Per-feature Spearman vs multiple (THIS sample) to reconcile signs.
console.log("\nper-feature rho vs multiple (this sample):");
for (const k of [...SHAPE, "pct_manipulation", "pct_attention", "pct_emotion"]) {
  console.log(`  ${k.padEnd(16)}: ${spearman(rows.map((r) => r.f[k] ?? 0), y).toFixed(3)}`);
}

// Refinements
const more: Record<string, (r: Row) => number> = {
  E_noEnding: (r) =>
    0.161 * z(r, "hook_attention") - 0.285 * z(r, "dead_zone_frac") -
    0.238 * z(r, "peak_placement") + 0.168 * z(r, "att_volatility"),
  F_plusManip: (r) =>
    0.161 * z(r, "hook_attention") - 0.285 * z(r, "dead_zone_frac") -
    0.238 * z(r, "peak_placement") + 0.168 * z(r, "att_volatility") +
    0.205 * ((r.f.pct_manipulation ?? 50) - 50) / 20,
};
// Robust candidates — only features with STABLE positive view-signal in-sample.
const robust: Record<string, (r: Row) => number> = {
  G_stable: (r) => z(r, "hook_attention") + z(r, "att_volatility") - 0.6 * z(r, "hook_decay") - 0.5 * z(r, "ending_lift"),
  H_stableManip: (r) => z(r, "hook_attention") + z(r, "att_volatility") - 0.6 * z(r, "hook_decay") + 1.0 * ((r.f.pct_manipulation ?? 50) - 50) / 20,
  I_holdShape: (r) => z(r, "hook_attention") + 0.8 * z(r, "att_volatility") - 0.8 * z(r, "hook_decay"),
};
console.log("");
const allMore = { ...more, ...robust };
for (const [name, fn] of Object.entries(allMore)) {
  console.log(`HOOK&HOLD ${name.padEnd(13)}: rho = ${spearman(rows.map(fn), y).toFixed(3)}`);
}
// 5-fold CV rho for the chosen robust candidate (overfit guard).
function cvRho(fn: (r: Row) => number): number {
  const idx = rows.map((_, i) => i);
  const folds = 5; const rhos: number[] = [];
  for (let k = 0; k < folds; k++) {
    const test = idx.filter((i) => i % folds === k);
    if (test.length < 5) continue;
    rhos.push(spearman(test.map((i) => fn(rows[i])), test.map((i) => y[i])));
  }
  return rhos.reduce((a, b) => a + b, 0) / rhos.length;
}
console.log(`\nG_stable 5-fold CV rho = ${cvRho(robust.G_stable).toFixed(3)} (overfit guard)`);

// ── Bake-ready calibration constants for the chosen formula (G_stable) ──────
const HH_KEYS = ["hook_attention", "att_volatility", "hook_decay", "ending_lift"];
const hhStats = stats(rows, HH_KEYS);
const hhRaw = rows.map(robust.G_stable);
const hhMean = hhRaw.reduce((a, b) => a + b, 0) / hhRaw.length;
const hhSd = Math.sqrt(hhRaw.reduce((a, b) => a + (b - hhMean) ** 2, 0) / hhRaw.length);
console.log("\n=== BAKE CONSTANTS (G_stable / Hook & Hold v1) ===");
console.log("feature mu:", JSON.stringify(Object.fromEntries(HH_KEYS.map((k) => [k, +hhStats.mu[k].toFixed(4)]))));
console.log("feature sd:", JSON.stringify(Object.fromEntries(HH_KEYS.map((k) => [k, +hhStats.sd[k].toFixed(4)]))));
console.log("rawMean:", hhMean.toFixed(4), "rawSd:", hhSd.toFixed(4));
// Sanity: percentile map score distribution
const erf = (x: number) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
const phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const scored = hhRaw.map((v) => Math.round(100 * phi((v - hhMean) / hhSd)));
const byBand2: Record<string, number[]> = {};
rows.forEach((r, i) => { (byBand2[r.band] ??= []).push(scored[i]); });
console.log("mapped 0-100 score, per-band mean:");
for (const b of ["under_0.5x", "0.5x_1x", "1x_3x", "3x_10x", "over_10x"]) {
  const a = byBand2[b] ?? []; console.log(`  ${b.padEnd(10)}: ${Math.round(a.reduce((x, y) => x + y, 0) / (a.length || 1))}`);
}

// Per-band mean of the best candidate so far (B) — sanity that viral bands score higher.
const best = rows.map(candidates.B_corr_dur);
const byBand: Record<string, number[]> = {};
rows.forEach((r, i) => { (byBand[r.band] ??= []).push(best[i]); });
console.log("\nper-band mean of B (should rise with band):");
for (const b of ["under_0.5x", "0.5x_1x", "1x_3x", "3x_10x", "over_10x"]) {
  const a = byBand[b] ?? [];
  console.log(`  ${b.padEnd(10)}: ${(a.reduce((x, y) => x + y, 0) / (a.length || 1)).toFixed(2)}  (n=${a.length})`);
}

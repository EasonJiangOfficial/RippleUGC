/**
 * The flood's PHYSICS. A 2D position-based fluid (Macklin & Müller 2013),
 * deterministic, headless, and with no reference to the DOM — so it runs in a
 * unit test exactly as it runs in the browser.
 *
 * ── WHY A SIMULATION AND NOT A CURVE ──────────────────────────────────────
 * The first three attempts drew the flood as an analytic shape: a translating
 * SVG wave, then a bezier with foam blobs pinned along it. The owner, on the
 * last one: *"it still doesnt look good you did a lazy job and didnt make the
 * block actually look like it suddenly turned into water, if you looked at
 * this you would think this effect was cheap"*. He is right, and the reason is
 * structural rather than a matter of tuning. What he asked for —
 *
 *   *"i was thinking the effect was like water flowing down toward the bottom
 *   left and swishing around before it fills up"*
 *   *"the blue on the right should turn into liquid and swish around and level
 *   itself out until it fills to the top"*
 *
 * — is a list of things water does BECAUSE it conserves volume and carries
 * momentum. A curve has neither. You can fake a slosh with an easing function,
 * but you cannot fake the thing that sells it: that the water arriving at the
 * left wall is the SAME water that left the right panel, that it piles up
 * where it lands, and that the return wave is smaller than the first and
 * arrives late. Those are emergent, and the cheapest honest way to get them is
 * to actually solve the constraint.
 *
 * PBF is the right solver for this: it is stable at a large fixed timestep (an
 * explicit SPH pressure force needs ~10x more steps not to explode), it
 * enforces incompressibility as a projection rather than a force, and it is
 * about eighty lines. ~900 particles cost well under a millisecond a step.
 *
 * ── DETERMINISM IS A REQUIREMENT, NOT A NICETY ────────────────────────────
 * The flood is driven by SCROLL, so the visitor can run it backwards, stop
 * halfway, and run it forwards again — and it must be the same water each time
 * or the section flickers. So: no `Math.random` after construction (the
 * initial jitter comes from a seeded LCG), no wall-clock time anywhere, a
 * fixed `DT`, and a neighbour search whose iteration order is fixed by a
 * counting sort rather than by hash-bucket insertion order.
 *
 * That buys the scrub for free. `stateAt(progress)` maps progress to a step
 * index, restores the newest KEYFRAME at or before it, and integrates forward
 * at most `KEYFRAME_STRIDE - 1` steps. Scrubbing backwards is therefore O(1),
 * not O(n) — and because the restore is exact (positions AND velocities), the
 * replayed frames are bit-identical to the ones the visitor already saw.
 */

/** Simulated steps across the whole 0..1 progress track. 300 @ 60Hz = 5s. */
export const TOTAL_STEPS = 300;
/** Steps between cached keyframes. 6/300 = 2% — the brief's scrub granularity. */
export const KEYFRAME_STRIDE = 6;
/** Fixed timestep. Never derived from the frame clock: see determinism above. */
const DT = 1 / 60;
/** px/s². Well above earth scale because the "room" is only ~900px tall and
 *  the fall has to read as fast; tuned against the pour, not against physics. */
const GRAVITY = 2900;
/** Density-constraint solver iterations. 3 is the usual PBF sweet spot. */
const ITERATIONS = 4;
/**
 * CFM relaxation, as a FRACTION of the neighbourhood's typical |∇C|². It has
 * to be relative: |∇C|² scales like 1/(rho0·h)², so a literal constant lifted
 * from a paper written in metres silently becomes either a no-op or a total
 * clamp when h is fifty CSS pixels. Measured once from the initial lattice.
 */
const CFM_FRACTION = 0.2;
/** Artificial pressure (s_corr): the standard Macklin constants. They are what
 *  stop particles collapsing into strings, i.e. what makes the surface hold
 *  together as a SHEET as the block pours over the seam. */
const SCORR_K = 0.1;
const SCORR_N = 4;
const SCORR_DQ = 0.25;
/** Max cached neighbours per particle. h = 2*spacing gives ~12 in a packed
 *  lattice; 32 leaves headroom for a compressed splash front without letting
 *  one pathological frame allocate unboundedly. */
const MAX_NEIGHBOURS = 32;
/** XSPH viscosity, ramped across the settle. 0.022 is water: the slosh
 *  survives a few crossings. 0.3 is what flattens the last wobbles without
 *  stopping the bulk flow that levels the pool. */

/** Restitution against the boundaries. Water does not bounce, but a dead-flat
 *  0 makes the first impact on the left wall look absorbed rather than
 *  splashed, so it keeps a little. */
const WALL_DAMP = 0.16;
/** Contact margin as a fraction of h — one place, so the projection and the
 *  velocity damping agree about what "touching a wall" means. */
const MARGIN_H = 0.32;

/**
 * Speed ceiling as a fraction of one smoothing length per step — the CFL
 * condition, and it is a CORRECTNESS bound rather than a stylistic one.
 *
 * ⚠️ A FLAT px/s CAP IS A BUG WAITING FOR A SMALL VIEWPORT. The neighbour
 * lists are rebuilt once a step from a grid of cell size `h`, so a particle
 * that travels much further than `h` in one step arrives somewhere it was
 * never searched from: it is invisible to the fluid around it, the density
 * constraint stops holding it in, and the body comes apart. On a 1440 stage
 * `h` is ~46px and a 3400px/s cap is 57px a step — already over, which is
 * where the desktop's excess spray came from. On a 375 stage `h` is ~29px, the
 * same cap is TWO smoothing lengths a step, and the phone's water boiled into
 * a field of disconnected blobs with the ink contour showing between them.
 * Expressed against `h`, the bound scales with the viewport by construction.
 */
const CFL = 0.62;

/**
 * Per-step velocity retention. PBF alone conserves far too much energy for a
 * five-second shot: left to itself the slosh was still running at ~1000 px/s
 * when the fill phase started, so the water never "levelled itself out" the
 * way the owner asked. This ramps the damping up across the back half of the
 * slosh, which is the difference between a wave that dies and a wave that
 * keeps crossing until the section ends.
 */
const VISC_FREE = 0.055;
const VISC_SETTLED = 0.55;
const DAMP_FREE = 0.999;
const DAMP_SETTLED = 0.975;
const DAMP_RAMP_START = 0.4;
const DAMP_RAMP_END = 0.5;

/**
 * A sideways shove during the pour, as a fraction of gravity, decaying to
 * nothing by the time the slosh is under way. Owner: *"the effect was like
 * water flowing down toward the bottom left"* — a dam that simply opens lets
 * the block fall straight down and spread symmetrically, which reads as a
 * collapse rather than as a pour. Tipping the world briefly aims it.
 *
 * ⚠️ IT IS THE ONLY THING THAT MOVES THE STACKED LAYOUT. There, the blue band
 * already rests on the floor at rest density, so the dam has nothing to hold
 * back and gravity has nothing left to do: without a shove the block would sit
 * perfectly still until the fill phase. Hence the larger stacked value.
 *
 * ⚠️ AND IT IS A FRACTION OF GRAVITY, SO IT MOVES WHEN GRAVITY DOES. Raising
 * `GRAVITY` to speed the desktop collapse up silently tripled the stacked
 * shove as well, and at 1.15g sideways the phone's band of water tore itself
 * into loose blobs flung against the corners. Anything expressed against
 * gravity has to be re-checked on BOTH layouts when gravity changes.
 *
 * ⛔ AND THE STACKED VALUE ENDED UP SMALL, ON PURPOSE. "Flowing down toward
 * the bottom left" is a description of the SIDE-BY-SIDE layout, where there is
 * an empty white half to the left to flow into. Stacked, the white is ABOVE
 * and there is nowhere sideways to go: a 375px-wide tank is narrower than the
 * band of water is deep, so any real shove is a wave that reaches the far wall
 * in a third of a second and shatters. What is left is the part of the brief
 * that still applies on a phone — the block stops being rigid, ripples, and
 * then the level rises until everything is blue.
 */
const TILT_SIDE_BY_SIDE = 0.05;
const TILT_STACKED = 0.05;
const TILT_END = 0.24;

/** Phase boundaries, in progress units. The owner's three beats. */
export const PHASE_POUR_END = 0.15;
export const PHASE_SLOSH_END = 0.6;
/** The dam holds for a few steps, so the block is briefly seen going SOFT —
 *  settling in place — before it goes anywhere. That beat is what makes it
 *  read as "the rectangle turned into water" rather than "a rectangle was
 *  replaced by water". */
const WALL_HOLD_STEPS = 3;
/**
 * Progress by which the dam is GONE. Owner, on a version whose wall retreated
 * across the whole pour phase: *"if this is water how is water frozen on the
 * right side of the screen ... it should no longer be rigid on the right"*. A
 * gate that opens slowly meters the flow, so the column stays a column and
 * only the top drains — which is a waterfall, not a collapse. A dam break is
 * the wall CEASING TO EXIST: the whole column falls at once, its top surface
 * drops on the right as the mass surges left along the floor, and the right
 * half is never a rectangle again. Fifteen steps is fast enough to read as
 * "gave way" and slow enough not to teleport.
 */
const WALL_DROP_END = 0.06;

export type FluidConfig = {
  /** Frame width, css px. */
  width: number;
  /** Frame height, css px. */
  height: number;
  /**
   * Top-left corner of the blue rectangle, css px. The rectangle always runs
   * to `width`/`height`, so these two numbers are the whole of its geometry.
   *
   * ⚠️ NOT the contract's `seamX`/`seamY`, which are a pair of seam
   * COORDINATES with a layout-dependent unused member (`seamY === height`
   * side by side, `seamX === width` stacked). The mapping lives in the
   * component; the solver only ever wants a rectangle.
   */
  blockX: number;
  blockY: number;
  /** Stacked (narrow) layout: the blue band is the BOTTOM of the stage rather
   *  than its right half, so there is no dam to break and the pour is driven
   *  by the tilt instead. */
  stacked: boolean;
  /** Requested particle count. The lattice rounds it to cols*rows. */
  particleCount: number;
};

export type Fluid = {
  readonly cfg: FluidConfig;
  /** Actual particle count after lattice rounding. */
  readonly n: number;
  /** Committed positions (css px) and velocities (px/s). Length `n`. */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Kernel radius, css px. */
  readonly h: number;
  /** Lattice pitch, css px — the renderer sizes its metaballs from this. */
  readonly spacing: number;
  /** Rest density, measured from the initial lattice rather than assumed. */
  rho0: number;
  /** CFM epsilon, likewise measured. */
  cfm: number;
  /** Max speed, px/s. Derived from `h` — see CFL. */
  speedCap: number;
  /** Depth the mass settles to once spread across the full frame width. */
  readonly poolDepth: number;
  /** Step index the committed state corresponds to. */
  step: number;
  /** Steps integrated by the last `stateAt` call — the scrub-cost probe. */
  lastCost: number;
  /** Cached keyframes, one per `KEYFRAME_STRIDE` steps. */
  readonly keys: Array<Float32Array | null>;
  /** Highest keyframe index written so far. */
  keyHigh: number;
};

/* ── Scratch, allocated once per fluid ────────────────────────────────────
   Kept off the Fluid type because nothing outside this module may read it. */
type Scratch = {
  px: Float32Array;
  py: Float32Array;
  lambda: Float32Array;
  dx: Float32Array;
  dy: Float32Array;
  rho: Float32Array;
  cellStart: Int32Array;
  cursor: Int32Array;
  order: Int32Array;
  nbr: Int32Array;
  nbrCount: Int32Array;
  gsum2: Float32Array;
  cols: number;
  rows: number;
  cell: number;
};
const scratches = new WeakMap<Fluid, Scratch>();

/** Deterministic LCG — the only source of "randomness" in the whole flood. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Poly6, normalised so W(0,h) = 1. The absolute scale is irrelevant because
 *  rho0 is measured in the same units. */
function poly6(r2: number, h2: number): number {
  if (r2 >= h2) return 0;
  const t = 1 - r2 / h2;
  return t * t * t;
}

/**
 * The dam at the seam. Its TOP EDGE descends from above the block to below the
 * floor across the pour phase, so the block spills OVER it — a breaking dam,
 * not a door opening. Returns the y ABOVE which the seam is passable.
 */
export function wallTop(step: number, cfg: FluidConfig): number {
  if (cfg.stacked) return cfg.height + 1;
  const end = WALL_DROP_END * TOTAL_STEPS;
  // ⚠️ THE DAM STARTS AT THE TOP OF THE BLOCK, NOT ABOVE THE FRAME. Starting
  // it a full frame-height up meant the quadratic ease spent its first two
  // thirds bringing the edge back DOWN to y=0, so the seam stayed shut until
  // step 33 of 45 and the first eleven per cent of the scroll showed a block
  // sitting perfectly still. From the block's own top edge, water starts going
  // over within a few steps of the hold ending.
  const top = cfg.blockY;
  if (step <= WALL_HOLD_STEPS) return top;
  if (step >= end) return cfg.height + 1;
  // Linear, not eased: an eased edge spends its first half near the top of the
  // block, which is exactly the metering this is here to avoid.
  const u = (step - WALL_HOLD_STEPS) / (end - WALL_HOLD_STEPS);
  return top + (cfg.height + 1 - top) * u;
}

/**
 * The floor. Flat until the fill phase, then RISING — which is how the level
 * comes up without adding particles.
 *
 * ⚠️ THE RISING FLOOR IS NOT A CHEAT, IT IS THE CHEAP HALF OF A TRUE FILL.
 * "Everything is blue" needs twice the water the right panel held, and
 * doubling the particle count for the last 40% of the scroll would double the
 * solver cost for the stretch with the least going on. But every pixel BELOW
 * the surface is one flat colour — there is nothing to simulate down there. So
 * the sim keeps exactly one slab of water, the renderer paints solid blue
 * everywhere below the floor, and the slab rides up as the visible surface.
 * Identical on screen, constant cost.
 */
/** 0 while the water is free, 1 once it should be levelling. */
function settleRamp(step: number): number {
  return Math.min(
    1,
    Math.max(
      0,
      (step / TOTAL_STEPS - DAMP_RAMP_START) /
        (DAMP_RAMP_END - DAMP_RAMP_START),
    ),
  );
}

/** Leftward acceleration, px/s². See TILT_*. */
export function tiltAccel(step: number, cfg: FluidConfig): number {
  const p = step / TOTAL_STEPS;
  if (p >= TILT_END) return 0;
  const hold = WALL_HOLD_STEPS / TOTAL_STEPS;
  if (p <= hold) return 0;
  const u = (p - hold) / (TILT_END - hold);
  // Rises to full within the pour, then eases away as the slosh takes over.
  const shape = Math.sin(Math.PI * u) ** 1.4;
  return -(cfg.stacked ? TILT_STACKED : TILT_SIDE_BY_SIDE) * GRAVITY * shape;
}

export function floorY(
  step: number,
  cfg: FluidConfig,
  poolDepth: number,
): number {
  const start = PHASE_SLOSH_END * TOTAL_STEPS;
  if (step <= start) return cfg.height;
  const u = Math.min(1, (step - start) / (TOTAL_STEPS - start));
  // Ease-in-out: the level starts creeping and finishes creeping, which is
  // what a tank filling at a constant rate looks like against a viewport.
  const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
  // End state: the slab's TOP (floor - depth) sits CLEAR of the frame, not
  // level with it. The surface is still wavy when the fill finishes, and a
  // target of `poolDepth - 26` left one trough of that wave dipping back below
  // y=0 — a notch of white panel at the top of an otherwise full-bleed blue,
  // in the last two per cent, right where the section hands off.
  const target = poolDepth - 90;
  return cfg.height + (target - cfg.height) * e;
}

export function createFluid(cfg: FluidConfig): Fluid {
  const W = Math.max(1, cfg.width - cfg.blockX);
  const H = Math.max(1, cfg.height - cfg.blockY);
  const s = Math.sqrt((W * H) / Math.max(16, cfg.particleCount));
  const cols = Math.max(3, Math.round(W / s));
  const rows = Math.max(3, Math.round(H / s));
  const n = cols * rows;
  const sx = W / cols;
  const sy = H / rows;

  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const rand = lcg(0x5eed1a2b);
  const jitter = 0.08 * Math.min(sx, sy);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      x[k] = cfg.blockX + (i + 0.5) * sx + (rand() - 0.5) * jitter;
      y[k] = cfg.blockY + (j + 0.5) * sy + (rand() - 0.5) * jitter;
    }
  }

  const h = 2.0 * Math.sqrt(sx * sy);
  const cell = h;
  const gcols = Math.ceil(cfg.width / cell) + 5;
  const grows = Math.ceil((cfg.height * 2.2) / cell) + 5;

  const f: Fluid = {
    cfg,
    n,
    x,
    y,
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    h,
    spacing: Math.sqrt(sx * sy),
    rho0: 1,
    cfm: 1e-9,
    speedCap: (h * CFL) / DT,
    poolDepth: (W * H) / cfg.width,
    step: 0,
    lastCost: 0,
    keys: new Array<Float32Array | null>(
      Math.floor(TOTAL_STEPS / KEYFRAME_STRIDE) + 1,
    ).fill(null),
    keyHigh: 0,
  };

  scratches.set(f, {
    px: new Float32Array(n),
    py: new Float32Array(n),
    lambda: new Float32Array(n),
    dx: new Float32Array(n),
    dy: new Float32Array(n),
    rho: new Float32Array(n),
    cellStart: new Int32Array(gcols * grows + 1),
    cursor: new Int32Array(gcols * grows + 1),
    order: new Int32Array(n),
    nbr: new Int32Array(n * MAX_NEIGHBOURS),
    nbrCount: new Int32Array(n),
    gsum2: new Float32Array(n),
    cols: gcols,
    rows: grows,
    cell,
  });

  // rho0 and the CFM epsilon are MEASURED from the packing we just built, so
  // the block is at rest at step 0 by construction and does not breathe on
  // frame 1 — and so the solver behaves the same whatever the viewport size
  // made `h`.
  const sc = scratches.get(f)!;
  sc.px.set(x);
  sc.py.set(y);
  buildGrid(f, sc);
  buildNeighbours(f, sc);
  computeDensity(f, sc);
  let rhoSum = 0;
  let gSum = 0;
  let count = 0;
  // Interior only: edge particles are half-surrounded and would drag the mean
  // down, leaving the block permanently over-dense so that it blows outward on
  // the very first step.
  for (let j = 1; j < rows - 1; j++) {
    for (let i = 1; i < cols - 1; i++) {
      const k = j * cols + i;
      rhoSum += sc.rho[k];
      gSum += sc.gsum2[k];
      count++;
    }
  }
  if (count > 0) {
    f.rho0 = rhoSum / count;
    f.cfm = Math.max(1e-12, (gSum / count) * CFM_FRACTION);
  }
  f.keys[0] = snapshot(f);
  return f;
}

function snapshot(f: Fluid): Float32Array {
  const buf = new Float32Array(f.n * 4);
  buf.set(f.x, 0);
  buf.set(f.y, f.n);
  buf.set(f.vx, f.n * 2);
  buf.set(f.vy, f.n * 3);
  return buf;
}

function restore(f: Fluid, buf: Float32Array, step: number): void {
  f.x.set(buf.subarray(0, f.n));
  f.y.set(buf.subarray(f.n, f.n * 2));
  f.vx.set(buf.subarray(f.n * 2, f.n * 3));
  f.vy.set(buf.subarray(f.n * 3, f.n * 4));
  f.step = step;
}

function cellIndex(sc: Scratch, x: number, y: number): number {
  const cx = Math.min(sc.cols - 1, Math.max(0, Math.floor(x / sc.cell) + 2));
  const cy = Math.min(sc.rows - 1, Math.max(0, Math.floor(y / sc.cell) + 2));
  return cy * sc.cols + cx;
}

/** Counting sort into a uniform grid over the PREDICTED positions. Order is
 *  fully determined by (cell index, particle index), so neighbour iteration is
 *  reproducible run to run. */
function buildGrid(f: Fluid, sc: Scratch): void {
  const cells = sc.cols * sc.rows;
  sc.cursor.fill(0, 0, cells + 1);
  for (let i = 0; i < f.n; i++) sc.cursor[cellIndex(sc, sc.px[i], sc.py[i])]++;
  let acc = 0;
  for (let c = 0; c < cells; c++) {
    const count = sc.cursor[c];
    sc.cellStart[c] = acc;
    sc.cursor[c] = acc;
    acc += count;
  }
  sc.cellStart[cells] = acc;
  for (let i = 0; i < f.n; i++) {
    sc.order[sc.cursor[cellIndex(sc, sc.px[i], sc.py[i])]++] = i;
  }
}

/**
 * Build the neighbour lists ONCE per step, from the predicted positions, and
 * reuse them across every solver iteration.
 *
 * ⚠️ THIS IS THE ONLY REASON THE STEP FITS IN A FRAME. Re-walking the 3x3 cell
 * block inside each of the three iterations meant ~36 candidate pairs examined
 * where ~12 are real, nine times a step: measured at 8.3 ms/step on this
 * machine, i.e. half a frame budget for the physics alone. Positions move by
 * well under a particle radius across the iterations of one step, so the
 * neighbour SET is stable even though the distances are not — which is the
 * standard PBF concession and costs nothing visible.
 */
function buildNeighbours(f: Fluid, sc: Scratch): void {
  const h2 = f.h * f.h;
  const cells = sc.cols * sc.rows;
  for (let i = 0; i < f.n; i++) {
    const xi = sc.px[i];
    const yi = sc.py[i];
    const c0 = cellIndex(sc, xi, yi);
    const base = i * MAX_NEIGHBOURS;
    let k = 0;
    for (let oy = -1; oy <= 1; oy++) {
      const row = c0 + oy * sc.cols;
      if (row < 0 || row >= cells) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const c = row + ox;
        if (c < 0 || c >= cells) continue;
        const end = sc.cellStart[c + 1];
        for (let t = sc.cellStart[c]; t < end; t++) {
          const j = sc.order[t];
          if (j === i) continue;
          const rx = xi - sc.px[j];
          const ry = yi - sc.py[j];
          if (rx * rx + ry * ry >= h2) continue;
          if (k >= MAX_NEIGHBOURS) continue;
          sc.nbr[base + k++] = j;
        }
      }
    }
    sc.nbrCount[i] = k;
  }
}

/**
 * Density and |∇C|² in ONE sweep — both are per-particle sums over the same
 * neighbours, and splitting them doubled the work for nothing.
 */
function computeDensity(f: Fluid, sc: Scratch): void {
  const h = f.h;
  const h2 = h * h;
  const invRho = 1 / f.rho0;
  for (let i = 0; i < f.n; i++) {
    const xi = sc.px[i];
    const yi = sc.py[i];
    const base = i * MAX_NEIGHBOURS;
    const count = sc.nbrCount[i];
    // Self term: W(0) = 1 on this normalisation.
    let rho = 1;
    let gx = 0;
    let gy = 0;
    let g2 = 0;
    for (let t = 0; t < count; t++) {
      const j = sc.nbr[base + t];
      const rx = xi - sc.px[j];
      const ry = yi - sc.py[j];
      const r2 = rx * rx + ry * ry;
      if (r2 >= h2) continue;
      const q = 1 - r2 / h2;
      rho += q * q * q;
      const r = Math.sqrt(r2);
      if (r <= 1e-6) continue;
      const t2 = 1 - r / h;
      const g = ((-3 * t2 * t2) / h) * invRho / r;
      const ax = g * rx;
      const ay = g * ry;
      gx += ax;
      gy += ay;
      g2 += ax * ax + ay * ay;
    }
    sc.rho[i] = rho;
    sc.gsum2[i] = g2 + gx * gx + gy * gy;
  }
}

/**
 * Boundary projection. Frame edges, the rising floor, and the dam.
 *
 * ⚠️ THE DAM IS RESOLVED AGAINST THE COMMITTED POSITION, NOT AGAINST THE SIDE
 * THE PARTICLE IS CURRENTLY NEAREST. A nearest-side test looks equivalent and
 * is not: once water has poured over the top and fallen into the left half it
 * is BELOW the dam's edge, and a nearest-side test teleports it back to the
 * right the moment pressure nudges it. `f.x[i]` is where the particle
 * genuinely was at the start of the step, so this is continuous collision on
 * the only axis the dam has, and water that got across stays across.
 */
function project(f: Fluid, sc: Scratch, i: number, wt: number, fy: number) {
  const cfg = f.cfg;
  const m = f.h * MARGIN_H;
  if (sc.px[i] < m) sc.px[i] = m;
  else if (sc.px[i] > cfg.width - m) sc.px[i] = cfg.width - m;
  if (sc.py[i] > fy - m) sc.py[i] = fy - m;
  if (sc.py[i] < -cfg.height) sc.py[i] = -cfg.height;
  if (wt <= cfg.height && sc.py[i] > wt) {
    if (f.x[i] >= cfg.blockX) {
      if (sc.px[i] < cfg.blockX + m) sc.px[i] = cfg.blockX + m;
    } else if (sc.px[i] > cfg.blockX - m) {
      sc.px[i] = cfg.blockX - m;
    }
  }
}

/** One fixed timestep. `step` is the index being ENTERED. */
function integrate(f: Fluid, step: number): void {
  const sc = scratches.get(f)!;
  const h = f.h;
  const h2 = h * h;
  const invRho = 1 / f.rho0;
  const wt = wallTop(step, f.cfg);
  const fy = floorY(step, f.cfg, f.poolDepth);
  const wq = poly6(SCORR_DQ * SCORR_DQ * h2, h2) || 1e-6;

  const tilt = tiltAccel(step, f.cfg);
  for (let i = 0; i < f.n; i++) {
    f.vy[i] += GRAVITY * DT;
    f.vx[i] += tilt * DT;
    sc.px[i] = f.x[i] + f.vx[i] * DT;
    sc.py[i] = f.y[i] + f.vy[i] * DT;
    project(f, sc, i, wt, fy);
  }

  buildGrid(f, sc);
  buildNeighbours(f, sc);

  for (let it = 0; it < ITERATIONS; it++) {
    computeDensity(f, sc);

    for (let i = 0; i < f.n; i++) {
      // ⚠️ THE CLAMP AT ZERO IS WHAT KEEPS THE FREE SURFACE ALIVE. Unclamped,
      // a particle on the surface is half-surrounded, reads as UNDER-dense,
      // and gets a positive lambda that pulls its neighbours inward. Every
      // surface particle doing that at once collapses the body, which then
      // rebounds; the first build did exactly this and reached a mean speed of
      // 2.9 km/s within six steps. Real PBF avoids it with a layer of static
      // boundary particles standing in for the missing fluid. Clamping is the
      // same fix for a tenth of the code: the constraint now resists
      // compression only, and cohesion comes from s_corr, where it is a
      // deliberate look rather than an artefact.
      const C = sc.rho[i] * invRho - 1;
      sc.lambda[i] = C <= 0 ? 0 : -C / (sc.gsum2[i] + f.cfm);
    }

    for (let i = 0; i < f.n; i++) {
      const xi = sc.px[i];
      const yi = sc.py[i];
      const base = i * MAX_NEIGHBOURS;
      const count = sc.nbrCount[i];
      const li = sc.lambda[i];
      let ax = 0;
      let ay = 0;
      for (let t = 0; t < count; t++) {
        const j = sc.nbr[base + t];
        const rx = xi - sc.px[j];
        const ry = yi - sc.py[j];
        const r2 = rx * rx + ry * ry;
        if (r2 >= h2) continue;
        const r = Math.sqrt(r2);
        if (r <= 1e-6) continue;
        const ratio = poly6(r2, h2) / wq;
        const r2p = ratio * ratio;
        const scorr = -SCORR_K * r2p * r2p;
        const t2 = 1 - r / h;
        const m = ((li + sc.lambda[j] + scorr) * ((-3 * t2 * t2) / h)) * invRho;
        ax += (m * rx) / r;
        ay += (m * ry) / r;
      }
      sc.dx[i] = ax;
      sc.dy[i] = ay;
    }

    for (let i = 0; i < f.n; i++) {
      sc.px[i] += sc.dx[i];
      sc.py[i] += sc.dy[i];
      project(f, sc, i, wt, fy);
    }
  }

  // Commit.
  const invDt = 1 / DT;
  const m = h * MARGIN_H;
  for (let i = 0; i < f.n; i++) {
    let nvx = (sc.px[i] - f.x[i]) * invDt;
    let nvy = (sc.py[i] - f.y[i]) * invDt;
    const sp = Math.hypot(nvx, nvy);
    if (sp > f.speedCap) {
      nvx = (nvx / sp) * f.speedCap;
      nvy = (nvy / sp) * f.speedCap;
    }
    // Bleed into the walls: a slab arriving at the left edge should slap and
    // climb, not stick.
    if (sc.px[i] <= m + 0.02 && nvx < 0) nvx *= -WALL_DAMP;
    else if (sc.px[i] >= f.cfg.width - m - 0.02 && nvx > 0) nvx *= -WALL_DAMP;
    if (sc.py[i] >= fy - m - 0.02 && nvy > 0) nvy *= -WALL_DAMP;
    f.vx[i] = nvx;
    f.vy[i] = nvy;
    f.x[i] = sc.px[i];
    f.y[i] = sc.py[i];
  }

  // XSPH viscosity, on the committed state and the same neighbour lists.
  //
  // ⚠️ THE SETTLE IS DONE WITH VISCOSITY, NOT WITH VELOCITY DAMPING. Scaling
  // every velocity toward zero does stop the sloshing — by freezing the water
  // wherever it happens to be. It left a tall column standing against the left
  // wall with the centre of mass 170px left of centre and no energy to come
  // back, which is the one thing the surface must not do: the owner asked for
  // it to "level itself out". XSPH only removes the difference between a
  // particle and its neighbours, so bulk flow under gravity survives and the
  // wobbles do not. The global damping stays, but barely.
  const visc = VISC_FREE + (VISC_SETTLED - VISC_FREE) * settleRamp(step);
  for (let i = 0; i < f.n; i++) {
    const xi = f.x[i];
    const yi = f.y[i];
    const base = i * MAX_NEIGHBOURS;
    const count = sc.nbrCount[i];
    let ax = 0;
    let ay = 0;
    let wsum = 0;
    for (let t = 0; t < count; t++) {
      const j = sc.nbr[base + t];
      const rx = xi - f.x[j];
      const ry = yi - f.y[j];
      const w = poly6(rx * rx + ry * ry, h2);
      if (w <= 0) continue;
      ax += (f.vx[j] - f.vx[i]) * w;
      ay += (f.vy[j] - f.vy[i]) * w;
      wsum += w;
    }
    sc.dx[i] = wsum > 0 ? (visc * ax) / wsum : 0;
    sc.dy[i] = wsum > 0 ? (visc * ay) / wsum : 0;
  }
  const damp = DAMP_FREE + (DAMP_SETTLED - DAMP_FREE) * settleRamp(step);
  for (let i = 0; i < f.n; i++) {
    f.vx[i] = (f.vx[i] + sc.dx[i]) * damp;
    f.vy[i] = (f.vy[i] + sc.dy[i]) * damp;
  }

  f.step = step;
}

function advance(f: Fluid, target: number): void {
  while (f.step < target) {
    const next = f.step + 1;
    integrate(f, next);
    f.lastCost++;
    if (next % KEYFRAME_STRIDE === 0) {
      const k = next / KEYFRAME_STRIDE;
      if (!f.keys[k]) {
        f.keys[k] = snapshot(f);
        if (k > f.keyHigh) f.keyHigh = k;
      }
    }
  }
}

/**
 * Bring the fluid to the state for `progress` and return it.
 *
 * Cost is bounded by `KEYFRAME_STRIDE` once the keyframe covering that
 * progress exists, which is what makes a backwards scrub free. Before it
 * exists — a visitor who flings the scrollbar to 90% on a cold section — the
 * sim has to be integrated there once, and `warm()` exists so that never
 * happens on a frame anyone is watching.
 */
export function stateAt(f: Fluid, progress: number): Fluid {
  const p = Math.min(1, Math.max(0, progress));
  const target = Math.round(p * TOTAL_STEPS);
  f.lastCost = 0;
  // ⚠️ RESTORE WHENEVER A KEYFRAME BEATS WHERE WE ARE, NOT ONLY WHEN SCRUBBING
  // BACK. Restoring only on `target < step` looks right and is half the
  // answer: after the idle warm-up leaves the committed state at step 0 with
  // every keyframe cached, a jump FORWARD to 97% integrated 291 steps on one
  // frame — with a full cache sitting there unused. The condition is which
  // starting point is nearer, in either direction.
  let k = Math.floor(target / KEYFRAME_STRIDE);
  while (k > 0 && !f.keys[k]) k--;
  const buf = f.keys[k];
  const keyStep = k * KEYFRAME_STRIDE;
  if (buf && (target < f.step || keyStep > f.step)) restore(f, buf, keyStep);
  advance(f, target);
  return f;
}

/**
 * Integrate up to `budgetSteps` more steps of keyframe coverage, then put the
 * visible state back exactly where it was. Called from idle time on mount so
 * the whole 0..1 track is cached before the visitor scrolls into it.
 */
export function warm(f: Fluid, budgetSteps: number): boolean {
  const covered = f.keyHigh * KEYFRAME_STRIDE;
  if (covered >= TOTAL_STEPS) return true;
  const resume = f.step;
  if (f.step !== covered) {
    const buf = f.keys[f.keyHigh];
    if (buf) restore(f, buf, covered);
  }
  advance(f, Math.min(TOTAL_STEPS, covered + budgetSteps));
  stateAt(f, resume / TOTAL_STEPS);
  return f.keyHigh * KEYFRAME_STRIDE >= TOTAL_STEPS;
}

/**
 * Fraction of a `cols x rows` grid over the frame that the liquid covers, as
 * the RENDERER sees it: a cell counts as covered when it is below the floor
 * (solid blue) or within `radius` of a particle. This is the headless stand-in
 * for reading pixels back off a canvas, and it is what the frame-0 and frame-1
 * tests assert against.
 */
export function coverage(
  f: Fluid,
  cols: number,
  rows: number,
  radius: number,
): Float32Array {
  const out = new Float32Array(cols * rows);
  const cw = f.cfg.width / cols;
  const ch = f.cfg.height / rows;
  const fy = floorY(f.step, f.cfg, f.poolDepth);
  for (let j = 0; j < rows; j++) {
    if ((j + 0.5) * ch >= fy) out.fill(1, j * cols, j * cols + cols);
  }
  const r2 = radius * radius;
  for (let k = 0; k < f.n; k++) {
    const i0 = Math.max(0, Math.floor((f.x[k] - radius) / cw));
    const i1 = Math.min(cols - 1, Math.floor((f.x[k] + radius) / cw));
    const j0 = Math.max(0, Math.floor((f.y[k] - radius) / ch));
    const j1 = Math.min(rows - 1, Math.floor((f.y[k] + radius) / ch));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * cw - f.x[k];
        const dy = (j + 0.5) * ch - f.y[k];
        if (dx * dx + dy * dy <= r2) out[j * cols + i] = 1;
      }
    }
  }
  return out;
}

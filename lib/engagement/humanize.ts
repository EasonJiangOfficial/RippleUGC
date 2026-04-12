/**
 * Human-like mouse / click / scroll helpers for the warmup bot.
 *
 * What bots do (detectable):
 *   - Click exact element center at constant speed
 *   - Move mouse in straight line
 *   - Scroll fixed distance at fixed interval
 *
 * What humans do (what these helpers emulate):
 *   - Click off-center (30-70% of element bounds)
 *   - Move mouse along curved Bezier path with variable speed
 *   - Scroll variable distance with occasional over-scroll + correction
 *   - Pause before clicking (reaction time, 80-250ms)
 *   - Pause after clicking (dwell time, 500-2000ms)
 *
 * These helpers are typed against the Page interface from Playwright (also
 * compatible with Patchright, which re-exports the same types).
 */
import type { Page } from "playwright";

// ─── Small utilities ─────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randInt(min: number, max: number): number {
  return Math.floor(randBetween(min, max + 1));
}

/** Cubic Bezier interpolation between p0 and p3 via p1, p2. */
function cubicBezier(
  t: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number
): number {
  const oneMinusT = 1 - t;
  return (
    oneMinusT * oneMinusT * oneMinusT * p0 +
    3 * oneMinusT * oneMinusT * t * p1 +
    3 * oneMinusT * t * t * p2 +
    t * t * t * p3
  );
}

// ─── Public API ──────────────────────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Compute a point inside a bounding box, biased toward the center but
 * randomized within the inner 40-70% region (avoiding exact center).
 */
export function pointInBox(box: Box): Point {
  const xOffset = randBetween(0.3, 0.7);
  const yOffset = randBetween(0.3, 0.7);
  return {
    x: box.x + box.width * xOffset,
    y: box.y + box.height * yOffset,
  };
}

/**
 * Move the mouse from its current position (or a given from point) to a
 * target along a cubic Bezier curve with ~20 small steps. Speeds up toward
 * the middle of the path and slows at the end (natural acceleration).
 */
export async function humanMouseMove(
  page: Page,
  to: Point,
  from?: Point
): Promise<void> {
  // If no start, pick a random starting offset near the target so the first
  // movement isn't teleporting.
  const start = from ?? {
    x: to.x + randBetween(-120, 120),
    y: to.y + randBetween(-80, 80),
  };

  // Two control points offset perpendicular to the straight line to create
  // a gentle S-curve path.
  const dx = to.x - start.x;
  const dy = to.y - start.y;
  const perpX = -dy;
  const perpY = dx;
  const perpLen = Math.hypot(perpX, perpY) || 1;
  const curveAmt = randBetween(20, 60);
  const ctrl1 = {
    x: start.x + dx * 0.3 + (perpX / perpLen) * curveAmt,
    y: start.y + dy * 0.3 + (perpY / perpLen) * curveAmt,
  };
  const ctrl2 = {
    x: start.x + dx * 0.7 - (perpX / perpLen) * curveAmt,
    y: start.y + dy * 0.7 - (perpY / perpLen) * curveAmt,
  };

  const steps = randInt(15, 25);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // Ease-in-out: slow start/end, fast middle
    const easedT = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = cubicBezier(easedT, start.x, ctrl1.x, ctrl2.x, to.x);
    const y = cubicBezier(easedT, start.y, ctrl1.y, ctrl2.y, to.y);
    await page.mouse.move(x, y);
    // Tiny variable delay between steps (~5-15ms) — faster than a naive loop
    // but not instantaneous like a teleport.
    await sleep(randBetween(5, 15));
  }
}

/**
 * Click an element humanly: move to an off-center point via curved path,
 * pause briefly (reaction time), click, then dwell.
 *
 * Returns true if click succeeded, false if the element wasn't clickable.
 */
export async function humanClick(
  page: Page,
  selector: string,
  opts: { timeout?: number; force?: boolean } = {}
): Promise<boolean> {
  const timeout = opts.timeout ?? 2_000;
  try {
    const el = page.locator(selector).first();
    if (!(await el.isVisible({ timeout }).catch(() => false))) return false;
    const box = await el.boundingBox({ timeout });
    if (!box) {
      // Fall back to Playwright click if we can't compute a point.
      await el.click({ force: opts.force, timeout });
      return true;
    }
    const target = pointInBox(box);
    await humanMouseMove(page, target);
    // Reaction-time pause before click
    await sleep(randBetween(80, 250));
    await page.mouse.click(target.x, target.y);
    // Post-click dwell
    await sleep(randBetween(500, 1200));
    return true;
  } catch {
    return false;
  }
}

/**
 * Type text with human-like keystroke timing. Average ~120-220ms per key
 * with occasional longer pauses (thinking/finding the next key).
 */
export async function humanType(
  page: Page,
  text: string,
  opts: { avgDelayMs?: number } = {}
): Promise<void> {
  const avg = opts.avgDelayMs ?? 170;
  for (const ch of text) {
    await page.keyboard.type(ch);
    // Most keys: avg ± 50ms; every ~8 chars, longer pause
    const base = randBetween(avg - 50, avg + 50);
    const longPause = Math.random() < 0.12 ? randBetween(150, 500) : 0;
    await sleep(base + longPause);
  }
}

/**
 * Scroll with variable distance. For mouse-wheel style scrolling (Instagram
 * Reels). Base is the "target" distance; actual scroll will be base ± 20%,
 * with a 12% chance of an over-scroll-then-correct motion.
 */
export async function humanScrollWheel(
  page: Page,
  base: number
): Promise<void> {
  // Jitter start position slightly
  const anchorX = randBetween(180, 260);
  const anchorY = randBetween(380, 500);
  await page.mouse.move(anchorX, anchorY);

  const distance = Math.round(base * randBetween(0.8, 1.2));

  // ~12% of the time: over-scroll slightly, then scroll back up partially.
  // This is what a real user's finger does on touch scrolling.
  if (Math.random() < 0.12) {
    const overshoot = Math.round(distance * randBetween(1.1, 1.3));
    await page.mouse.wheel(0, overshoot);
    await sleep(randBetween(200, 400));
    await page.mouse.wheel(0, -Math.round(distance * randBetween(0.05, 0.15)));
  } else {
    await page.mouse.wheel(0, distance);
  }
}

/**
 * Scroll via arrow key with a variable pre-press pause and a small chance
 * of a double-tap (over-scroll). Used for TikTok desktop.
 */
export async function humanScrollKey(page: Page): Promise<void> {
  // Occasional double-tap to over-scroll past a video, then back up once.
  // Real users sometimes tap twice in quick succession.
  const double = Math.random() < 0.08;
  await page.keyboard.press("ArrowDown");
  if (double) {
    await sleep(randBetween(200, 400));
    await page.keyboard.press("ArrowDown");
    await sleep(randBetween(400, 800));
    await page.keyboard.press("ArrowUp");
  }
}

// ─── Jitter helpers ──────────────────────────────────────────────────────────

/**
 * Tracks when each action type was last performed per session. Used to add
 * extra spacing between consecutive same-type actions so the warmup doesn't
 * emit "like, like, like" bursts faster than a human's tap cadence.
 */
export class ActionJitter {
  private lastActionAt: Map<string, number> = new Map();

  /**
   * Returns true if enough time has passed since the last same-type action.
   * If not, sleeps until it has.
   *
   * minGapMs = minimum gap between consecutive same-type actions (default 4s)
   * jitterMs = additional random gap up to this amount (default 3s)
   */
  async waitFor(
    actionType: string,
    opts: { minGapMs?: number; jitterMs?: number } = {}
  ): Promise<void> {
    const minGap = opts.minGapMs ?? 4_000;
    const jitter = opts.jitterMs ?? 3_000;
    const last = this.lastActionAt.get(actionType);
    if (last !== undefined) {
      const elapsed = Date.now() - last;
      const required = minGap + Math.random() * jitter;
      if (elapsed < required) {
        await sleep(required - elapsed);
      }
    }
  }

  record(actionType: string): void {
    this.lastActionAt.set(actionType, Date.now());
  }
}

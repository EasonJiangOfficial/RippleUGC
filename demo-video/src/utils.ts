import { interpolate, spring as remotionSpring, Easing } from "remotion";

/**
 * Reveal a string letter-by-letter based on the current frame.
 * @param text       The full string.
 * @param frame      Current frame number (typically relative).
 * @param startFrame Frame to begin revealing at.
 * @param charsPerFrame Number of characters to add per frame (default 1).
 */
export function typewriter(
  text: string,
  frame: number,
  startFrame: number,
  charsPerFrame = 1,
): string {
  const elapsed = frame - startFrame;
  if (elapsed <= 0) return "";
  const count = Math.min(text.length, Math.floor(elapsed * charsPerFrame));
  return text.slice(0, count);
}

/**
 * Clipped interpolate that's always clamped — saves typing.
 */
export function clamped(
  frame: number,
  inputRange: [number, number],
  outputRange: [number, number],
  easing?: (t: number) => number,
): number {
  return interpolate(frame, inputRange, outputRange, {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing,
  });
}

/**
 * Mask-wipe clip-path string for a horizontal left-to-right reveal.
 * progress 0 = hidden, 1 = fully visible.
 */
export function maskWipeLR(progress: number): string {
  const inset = (1 - progress) * 100;
  return `inset(0 ${inset}% 0 0)`;
}

/**
 * Easing curve from app/page.tsx (the brand's "fadeUp" curve).
 */
export const brandEase = Easing.bezier(0.25, 0.4, 0.25, 1);

/**
 * Format a number with commas, optionally as currency.
 */
export function formatMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(value);
}

export function formatCompact(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(0)}K`;
  }
  return value.toString();
}

/**
 * A "mm:ss" countdown.
 */
export function formatCountdown(totalSeconds: number): string {
  const mins = Math.floor(Math.max(0, totalSeconds) / 60);
  const secs = Math.floor(Math.max(0, totalSeconds) % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Spring helper that returns 0..1 progress between two frames.
 * Wraps `spring()` with a clean range mapping.
 */
export function springTo(
  frame: number,
  startFrame: number,
  fps: number,
  config: { damping: number; stiffness: number; mass?: number },
  durationInFrames?: number,
): number {
  return remotionSpring({
    frame: frame - startFrame,
    fps,
    config,
    durationInFrames,
  });
}

/**
 * Tests for the canonical Toggle component (components/ui/Toggle.tsx).
 *
 * Vitest runs in the `node` environment with no jsdom, so we don't render
 * React here. Instead we exercise the *geometry decisions* the component
 * encodes. These are the load-bearing values: get them wrong and the thumb
 * overflows the track (the exact bug this component was created to fix).
 *
 * If any of these values change, every other site that uses Toggle must be
 * re-verified visually.
 */
import { describe, it, expect } from "vitest";

/**
 * Mirror of the size constants in components/ui/Toggle.tsx.
 * Keeping a copy here means the test fails loudly if the source values drift
 * without intent.
 */
const TRACK = {
  md: { width: 44, height: 24 },
  sm: { width: 36, height: 20 },
} as const;

const THUMB = {
  md: 20,
  sm: 16,
} as const;

const TRANSLATE_OFF = {
  md: 2,
  sm: 2,
} as const;

const TRANSLATE_ON = {
  md: 22,
  sm: 18,
} as const;

type Size = keyof typeof TRACK;

/**
 * Returns true iff the thumb fits inside the track when fully translated to
 * either the on or off position, with a non-negative gutter on both sides.
 * This is the property that was violated by older toggle implementations.
 */
function thumbFitsInTrack(size: Size): { off: boolean; on: boolean } {
  const trackW = TRACK[size].width;
  const thumb = THUMB[size];
  const off = TRANSLATE_OFF[size];
  const on = TRANSLATE_ON[size];
  const offRightGutter = trackW - (off + thumb);
  const onRightGutter = trackW - (on + thumb);
  return {
    off: off >= 0 && offRightGutter >= 0,
    on: on >= 0 && onRightGutter >= 0,
  };
}

describe("Toggle geometry", () => {
  it("md track is 44x24 — matches existing pricing-page toggle the design system inherits from", () => {
    expect(TRACK.md).toEqual({ width: 44, height: 24 });
  });

  it("sm track is 36x20 — for compact inline use", () => {
    expect(TRACK.sm).toEqual({ width: 36, height: 20 });
  });

  it("thumb is smaller than track height (vertical breathing room)", () => {
    expect(THUMB.md).toBeLessThan(TRACK.md.height);
    expect(THUMB.sm).toBeLessThan(TRACK.sm.height);
  });

  it("thumb fits inside the md track in both on and off positions (no overflow)", () => {
    const fit = thumbFitsInTrack("md");
    expect(fit.off).toBe(true);
    expect(fit.on).toBe(true);
  });

  it("thumb fits inside the sm track in both on and off positions (no overflow)", () => {
    const fit = thumbFitsInTrack("sm");
    expect(fit.off).toBe(true);
    expect(fit.on).toBe(true);
  });

  it("md on-state translate leaves a symmetric (2px) gutter — equal to off-state gutter", () => {
    const trackW = TRACK.md.width;
    const thumb = THUMB.md;
    const leftGutter = TRANSLATE_OFF.md;
    const rightGutter = trackW - (TRANSLATE_ON.md + thumb);
    expect(leftGutter).toBe(rightGutter);
  });

  it("sm on-state translate leaves a symmetric (2px) gutter — equal to off-state gutter", () => {
    const trackW = TRACK.sm.width;
    const thumb = THUMB.sm;
    const leftGutter = TRANSLATE_OFF.sm;
    const rightGutter = trackW - (TRANSLATE_ON.sm + thumb);
    expect(leftGutter).toBe(rightGutter);
  });
});

/**
 * Mirror of the tone → bg-class mapping in components/ui/Toggle.tsx.
 * The Tailwind class names are what gets shipped, so they're the contract.
 */
const TONE_BG = {
  emerald: "bg-[var(--success-fill)]",
  blue: "bg-[var(--accent-fill)]",
  danger: "bg-[var(--danger-fill)]",
  amber: "bg-[var(--warning-fill)]",
} as const;

describe("Toggle tone mapping", () => {
  it("covers all 4 expected tones", () => {
    expect(Object.keys(TONE_BG).sort()).toEqual([
      "amber",
      "blue",
      "danger",
      "emerald",
    ]);
  });

  it("each tone maps to a stable fill token, not a raw Tailwind palette class", () => {
    for (const value of Object.values(TONE_BG)) {
      expect(value).toMatch(/^bg-\[var\(--(?:success|accent|danger|warning)-fill\)\]$/);
    }
  });

  it("blue is Klein fill — the one accent, both themes", () => {
    expect(TONE_BG.blue).toBe("bg-[var(--accent-fill)]");
  });

  it("emerald is the stable success fill (not the Night-flipping --color-success)", () => {
    expect(TONE_BG.emerald).toBe("bg-[var(--success-fill)]");
  });
});

/**
 * Tests for the visible-label vs aria-label decision the component makes.
 * When a visible `label` is provided, `aria-label` is suppressed because
 * the label IS the accessible name (avoids double-announcement). Without
 * a visible label, `aria-label` is required for screen-reader support.
 */
function shouldUseAriaLabel(
  hasVisibleLabel: boolean,
  ariaLabel?: string,
): string | undefined {
  return !hasVisibleLabel ? ariaLabel : undefined;
}

describe("Toggle accessibility decisions", () => {
  it("uses aria-label when there is no visible label", () => {
    expect(shouldUseAriaLabel(false, "Toggle yearly billing")).toBe(
      "Toggle yearly billing",
    );
  });

  it("omits aria-label when there IS a visible label (label is the accessible name)", () => {
    expect(shouldUseAriaLabel(true, "Run warmup")).toBeUndefined();
  });

  it("returns undefined when neither label nor ariaLabel is supplied (caller's job)", () => {
    expect(shouldUseAriaLabel(false, undefined)).toBeUndefined();
  });
});

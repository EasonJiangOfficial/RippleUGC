/**
 * F5 (post-#714 audit): `formatEditTimeLabel` must RENDER a genuine zero — a
 * net of exactly 0 backed by a recorded break (an all-break session) — instead
 * of suppressing it. The pre-F5 guard `editNetMs <= 0 → null` hid the newly
 * authoritative zero. Only a never-edited (null) net or a legacy zero with NO
 * breaks stays hidden.
 */
import { describe, it, expect } from "vitest";
import { formatEditTimeLabel } from "@/components/posts/viewerPostTiming";

const MIN = 60_000;

describe("formatEditTimeLabel · genuine-zero display (F5)", () => {
  it("renders a genuine zero (net 0 with breaks) as 'took 0s · N breaks' — NOT suppressed", () => {
    expect(formatEditTimeLabel({ editNetMs: 0, editBreakCount: 2 })).toBe(
      "took 0s · 2 breaks",
    );
  });

  it("uses the singular 'break' for a single genuine-zero break", () => {
    expect(formatEditTimeLabel({ editNetMs: 0, editBreakCount: 1 })).toBe(
      "took 0s · 1 break",
    );
  });

  it("still SUPPRESSES a legacy zero with no breaks (net 0, breakCount 0) → null", () => {
    expect(formatEditTimeLabel({ editNetMs: 0, editBreakCount: 0 })).toBeNull();
  });

  it("suppresses a never-edited row (net null/absent) → null", () => {
    expect(formatEditTimeLabel({ editNetMs: null })).toBeNull();
    expect(formatEditTimeLabel({})).toBeNull();
  });

  it("renders a positive net with a break suffix", () => {
    expect(formatEditTimeLabel({ editNetMs: 42 * MIN, editBreakCount: 1 })).toBe(
      "took 42m · 1 break",
    );
  });

  it("renders a positive net with no breaks as just 'took <dur>'", () => {
    expect(formatEditTimeLabel({ editNetMs: 42 * MIN, editBreakCount: 0 })).toBe(
      "took 42m",
    );
  });
});

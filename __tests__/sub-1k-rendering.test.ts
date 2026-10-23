/**
 * Sub-1K rendering across the compact-number surfaces: the invariant that says
 * "leave them alone".
 *
 * WHY THIS FILE EXISTS. The 31-file compact-number sweep (#1559, #1562,
 * #1563–#1566) preserved each surface's sub-1K branch verbatim, and handed the
 * question back as an owner decision: some surfaces print `String(n)`, some
 * `n.toLocaleString()`, some `Math.round(n).toLocaleString()`. Five spellings
 * across ~31 wrappers looks like an inconsistency waiting to be unified.
 *
 * IT IS NOT ONE. Below 1,000 there is no thousands separator in any of them,
 * so for every NON-NEGATIVE INTEGER the five spellings are byte-identical —
 * and a non-negative integer is the only thing these surfaces receive. They
 * render `PlatformPost.viewCount` / `likeCount` / `commentCount` /
 * `shareCount` / `savedCount` (Prisma `Int`, write-guarded positive), integer
 * sums of those, video counts, and the campaign CPM thresholds
 * (`cpmViewUnit` / `cpmCapViews` / `basePayMinViews`, also `Int`). Unifying
 * them would change nothing a user has ever seen, while touching ~31 files.
 *
 * WHERE THEY REALLY DO DIVERGE, THE DIVERGENCE IS THE POINT. Two input
 * classes separate the spellings, and each reaches exactly the surfaces that
 * document a deliberate choice about it:
 *
 *   - FRACTIONS. `components/inspiration/format.ts` rounds to a whole count
 *     ("1000", not "999.6") and `fmtCurrencyCompact` rounds to whole dollars.
 *     Both are axis/tile contracts, not accidents.
 *   - NEGATIVES AT OR BEYOND 1,000. `n < 1_000` is TRUE for -1,200, so a
 *     wrapper WITH a sub-1K branch sends it to `toLocaleString()` while one
 *     WITHOUT falls through to `formatCompactCount`. That is why the dashboard
 *     "Net Followers" tile reads "-1,200" (exact and signed, by its own
 *     docstring) and a leaderboard delta reads "-1.2K" (compact, by its own
 *     docstring). Those two contracts are supposed to differ.
 *
 * So: nothing to change. This file pins BOTH halves — the agreement, so a
 * future "unify the sub-1K branches" refactor can prove it is a no-op, and the
 * disagreement, so the same refactor cannot quietly flatten two documented
 * contracts into one.
 *
 * The carry half lives in `__tests__/compact-ladder-carry.test.ts`; the
 * structural half in `__tests__/no-private-compact-ladder.guard.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { formatCompactCount } from "@/lib/format-views";
import { formatNumber } from "@/lib/format";
import { fmtCompact as fmtDashboard } from "@/app/dashboard/format";
import { fmtCompact as fmtLeaderboard } from "@/components/leaderboard/format";
import { formatCompact as fmtInspiration } from "@/components/inspiration/format";
import { fmtViews as fmtWizard } from "@/components/campaigns/wizard/create-wizard-core";
import { fmtCurrencyCompact } from "@/app/community/dashboard/charts/chart-kit";

/**
 * One live representative of every sub-1K spelling in the repo, imported —
 * never re-implemented, so the test moves if a surface moves.
 *
 *   n.toLocaleString()            → app/dashboard/format.ts        (17 wrappers)
 *   no branch → String(n)         → lib/format.ts                   (9 wrappers)
 *   no branch + ".0" strip        → create-wizard-core.ts     (of those 9, 4)
 *   Math.round(Math.abs(n))       → components/leaderboard/format.ts     (1)
 *   String(Math.round(n))         → components/inspiration/format.ts     (1)
 *
 * `Math.round(n).toLocaleString()` (MemberLeaderboardClient,
 * CampaignCreatorLeaderboard) is the composition of the first and the last and
 * needs no separate representative. `fmtCurrencyCompact` is checked apart
 * because it carries a `$`.
 */
const SPELLINGS = {
  "String(n) — formatCompactCount fallback": formatCompactCount,
  "n.toLocaleString() — app/dashboard/format.ts": fmtDashboard,
  "no branch — lib/format.ts": formatNumber,
  'no branch + ".0" strip — create-wizard-core.ts': fmtWizard,
  "abs+round — components/leaderboard/format.ts": fmtLeaderboard,
  "String(Math.round(n)) — components/inspiration/format.ts": fmtInspiration,
} as const;

describe("sub-1K rendering", () => {
  it("every spelling agrees on every non-negative integer below 1,000", () => {
    // The whole range, not samples: the claim is that unifying is a NO-OP, and
    // a sampled range would not carry it. 0 and 999 are the ends that matter.
    const disagreements: string[] = [];
    for (let n = 0; n < 1_000; n++) {
      for (const [name, fn] of Object.entries(SPELLINGS)) {
        const got = fn(n);
        if (got !== String(n)) disagreements.push(`${name}: ${n} → "${got}"`);
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("the $ axis agrees too, once its prefix is accounted for", () => {
    for (const n of [0, 1, 42, 500, 999]) {
      expect(fmtCurrencyCompact(n)).toBe(`$${n}`);
    }
  });

  it("1,000 itself is the first compact value on every spelling", () => {
    // Nothing straddles the boundary: `formatCompactCount` opens its K unit at
    // 999.95, and 1,000 is the smallest integer at or above it.
    expect(fmtDashboard(1_000)).toBe("1.0K");
    expect(formatNumber(1_000)).toBe("1.0K");
    expect(fmtWizard(1_000)).toBe("1K"); // strips the ".0"
    expect(fmtLeaderboard(1_000)).toBe("1.0K");
    expect(fmtInspiration(1_000)).toBe("1.0K");
    expect(fmtCurrencyCompact(1_000)).toBe("$1.0K");
  });

  it("fractions divide the spellings, and only where that is deliberate", () => {
    // Rounded-to-a-whole-count contracts…
    expect(fmtInspiration(999.6)).toBe("1000");
    expect(fmtCurrencyCompact(999.6)).toBe("$1000");
    // …versus the exact ones. Do not "unify" these: an inspiration card counts
    // whole videos, a stat tile shows the number it was given.
    expect(fmtDashboard(999.6)).toBe("999.6");
    expect(formatNumber(999.6)).toBe("999.6");
  });

  it("a negative past 1,000 keeps THREE deliberate contracts apart", () => {
    // `n < 1_000` is true for -1,200, which is what splits these.
    // Exact and signed — the dashboard "Net Followers" tile, by its docstring.
    expect(fmtDashboard(-1_200)).toBe("-1,200");
    // Compact and signed — a leaderboard delta, by its docstring.
    expect(fmtLeaderboard(-1_200)).toBe("-1.2K");
    // Ungrouped — a no-branch wrapper falling through to String(n). Reached
    // only by surfaces that never render a negative; pinned so that stays true
    // by test rather than by luck.
    expect(formatNumber(-1_200)).toBe("-1200");
  });
});

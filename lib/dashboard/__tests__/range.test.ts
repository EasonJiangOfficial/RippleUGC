/**
 * lib/dashboard/range — the page-level analytics range vocabulary.
 *
 * Pinned:
 *  - Presets resolve to TRAILING windows ending at `now` (1d/1w/2w/1m =
 *    1/7/14/30 days — the Top-videos resolveRangeWindow convention).
 *  - All time resolves to NO window (null → no params → the API's exact
 *    historical behavior), and custom resolves only once BOTH bounds exist.
 *  - The URL codec round-trips every selection (?range=… presets, ?from&to
 *    canonical complete custom, ?range=custom while a bound is missing) and
 *    preserves unrelated params (?demo=true).
 *  - viaRippleLabel keeps "(7d)" for all-time (the stat's all-time semantic)
 *    and reflects the active range otherwise.
 */
import { describe, it, expect } from "vitest";
import {
  DASHBOARD_RANGE_TABS,
  earningsSpanLabel,
  encodeDashboardRangeParams,
  parseDashboardRangeParams,
  resolveDashboardWindow,
  viaRippleLabel,
} from "@/lib/dashboard/range";

const NOW = new Date("2026-07-21T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

describe("DASHBOARD_RANGE_TABS", () => {
  it("offers exactly the owner-specified options, in order", () => {
    expect(DASHBOARD_RANGE_TABS.map((t) => t.value)).toEqual([
      "1d",
      "1w",
      "2w",
      "1m",
      "all",
      "custom",
    ]);
    expect(DASHBOARD_RANGE_TABS.map((t) => t.label)).toEqual([
      "1d",
      "1w",
      "2w",
      "1m",
      "All time",
      "Custom",
    ]);
  });
});

describe("resolveDashboardWindow", () => {
  it.each([
    ["1d", 1],
    ["1w", 7],
    ["2w", 14],
    ["1m", 30],
  ] as const)("%s → trailing %i-day window ending at now", (key, days) => {
    const win = resolveDashboardWindow(key, { now: NOW });
    expect(win).not.toBeNull();
    expect(win!.to).toBe(NOW.toISOString());
    expect(Date.parse(win!.to) - Date.parse(win!.from)).toBe(days * DAY_MS);
  });

  it("all → null (no window params — the API's all-time default)", () => {
    expect(resolveDashboardWindow("all", { now: NOW })).toBeNull();
  });

  it("custom passes the picked YYYY-MM-DD bounds through verbatim", () => {
    expect(
      resolveDashboardWindow("custom", {
        customStart: "2026-01-01",
        customEnd: "2026-01-31",
      }),
    ).toEqual({ from: "2026-01-01", to: "2026-01-31" });
  });

  it("custom with a missing bound → null (keep previous data, no refetch)", () => {
    expect(
      resolveDashboardWindow("custom", { customStart: "2026-01-01" }),
    ).toBeNull();
    expect(
      resolveDashboardWindow("custom", { customEnd: "2026-01-31" }),
    ).toBeNull();
    expect(resolveDashboardWindow("custom", {})).toBeNull();
  });
});

describe("URL codec (parse ⇄ encode)", () => {
  it("absent params → all-time default", () => {
    expect(parseDashboardRangeParams(new URLSearchParams())).toEqual({
      range: "all",
      customStart: "",
      customEnd: "",
    });
  });

  it("?range=1w → the preset; junk ranges fall back to all", () => {
    expect(
      parseDashboardRangeParams(new URLSearchParams("range=1w")).range,
    ).toBe("1w");
    expect(
      parseDashboardRangeParams(new URLSearchParams("range=99x")).range,
    ).toBe("all");
  });

  it("?from&to (valid, ordered) → a complete custom range without ?range", () => {
    expect(
      parseDashboardRangeParams(
        new URLSearchParams("from=2026-01-01&to=2026-01-31"),
      ),
    ).toEqual({
      range: "custom",
      customStart: "2026-01-01",
      customEnd: "2026-01-31",
    });
  });

  it("inverted or malformed from/to are NOT a custom range", () => {
    expect(
      parseDashboardRangeParams(
        new URLSearchParams("from=2026-02-01&to=2026-01-01"),
      ).range,
    ).toBe("all");
    expect(
      parseDashboardRangeParams(
        new URLSearchParams("from=notadate&to=2026-01-31"),
      ).range,
    ).toBe("all");
  });

  it("?range=custom with a partial bound keeps the picker open on reload", () => {
    expect(
      parseDashboardRangeParams(
        new URLSearchParams("range=custom&from=2026-01-01"),
      ),
    ).toEqual({ range: "custom", customStart: "2026-01-01", customEnd: "" });
  });

  it("encode: presets write ?range, all clears everything, complete custom writes canonical ?from&to", () => {
    const base = new URLSearchParams("demo=true");
    expect(
      encodeDashboardRangeParams(base, {
        range: "2w",
        customStart: "",
        customEnd: "",
      }).toString(),
    ).toBe("demo=true&range=2w");
    expect(
      encodeDashboardRangeParams(new URLSearchParams("range=2w"), {
        range: "all",
        customStart: "",
        customEnd: "",
      }).toString(),
    ).toBe("");
    expect(
      encodeDashboardRangeParams(new URLSearchParams(), {
        range: "custom",
        customStart: "2026-01-01",
        customEnd: "2026-01-31",
      }).toString(),
    ).toBe("from=2026-01-01&to=2026-01-31");
    // Partial custom keeps the explicit range marker.
    expect(
      encodeDashboardRangeParams(new URLSearchParams(), {
        range: "custom",
        customStart: "2026-01-01",
        customEnd: "",
      }).toString(),
    ).toBe("range=custom&from=2026-01-01");
  });

  it("round-trips every selection", () => {
    for (const state of [
      { range: "1d", customStart: "", customEnd: "" },
      { range: "1m", customStart: "", customEnd: "" },
      { range: "all", customStart: "", customEnd: "" },
      { range: "custom", customStart: "2026-01-01", customEnd: "2026-01-31" },
      { range: "custom", customStart: "", customEnd: "" },
    ] as const) {
      const encoded = encodeDashboardRangeParams(new URLSearchParams(), state);
      expect(parseDashboardRangeParams(encoded)).toEqual(state);
    }
  });
});

describe("viaRippleLabel (label honesty)", () => {
  it("keeps the historical (7d) for all-time and reflects active ranges", () => {
    expect(viaRippleLabel("all")).toBe("Via Ripple (7d)");
    expect(viaRippleLabel("1d")).toBe("Via Ripple (1d)");
    expect(viaRippleLabel("1w")).toBe("Via Ripple (1w)");
    expect(viaRippleLabel("2w")).toBe("Via Ripple (2w)");
    expect(viaRippleLabel("1m")).toBe("Via Ripple (1m)");
    expect(viaRippleLabel("custom")).toBe("Via Ripple (custom)");
  });
});

describe("earningsSpanLabel (CreatorAnalyticsBands' Earnings-card subtitle)", () => {
  it("reflects each preset's actual trailing window, distinctly per preset", () => {
    expect(earningsSpanLabel("1d")).toBe("last 24 hours");
    expect(earningsSpanLabel("1w")).toBe("last 7 days");
    expect(earningsSpanLabel("2w")).toBe("last 14 days");
    expect(earningsSpanLabel("1m")).toBe("last 30 days");
    expect(earningsSpanLabel("custom")).toBe("custom range");
  });

  it("all-time says all time — it is NOT a 30-day window", () => {
    // The defect the owner reported: the selector read "All time" while the
    // card read "last 30 days", because the label AND the fetch had both
    // quietly settled on 30 days.
    const all = earningsSpanLabel("all");
    expect(all).not.toBe("last 30 days");
    expect(all).toBe("all-time range");
    // Grammatical in the template that still consumes it. The card subtitle
    // `Accrued per day · ${all}` was DELETED on 2026-09-01 (owner: *"accured
    // pay and earnings over time yeah get rid of it"*), so the empty state is
    // now the only sentence this label has to fit.
    expect(`No views in the ${all}`).toBe("No views in the all-time range");
  });

  it("an unrecognised key claims no duration — it does NOT inherit all-time's or 30 days'", () => {
    // `default:` used to share a return with "all". An unknown key silently
    // asserting a window nobody picked is how the reported bug started.
    const unknown = earningsSpanLabel("7y" as never);
    expect(unknown).toBe("selected range");
    expect(unknown).not.toBe(earningsSpanLabel("all"));
    expect(unknown).not.toBe("last 30 days");
  });
});

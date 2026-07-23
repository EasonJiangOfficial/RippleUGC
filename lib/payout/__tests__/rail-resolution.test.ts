/**
 * Per-creator payout rail resolution (pure core).
 *
 * Mutation-strong contract:
 *  - rail override WINS over the brand default (both directions);
 *  - null/absent override INHERITS the brand default;
 *  - EFFECTIVE auto payout OFF (override ?? brand default) forces LEGACY_MANUAL
 *    BEFORE any rail prerequisite is evaluated;
 *  - a rail whose lane is NOT ready (kill switch off / prerequisite unmet)
 *    forces LEGACY_MANUAL for exactly the payments on that rail — never the
 *    other lane, never a silent fallback to the other rail;
 *  - the derived cycle route is MIXED only when BOTH lanes have >=1 creator,
 *    the single lane's route when only one is active, and the brand-default
 *    lane's resolution (today's exact behaviour) when no payable creator lands
 *    on an auto lane.
 */
import { describe, it, expect } from "vitest";
import {
  resolveCreatorRail,
  partitionCreatorsByRail,
  deriveCycleRoute,
  type RailFacts,
  type CreatorRailPrefs,
} from "@/lib/payout/rail-resolution";

const bothReady: RailFacts = {
  brandDefault: "STRIPE_CONNECT",
  autoPayoutDefault: true,
  connectLaneReady: true,
  wiseLaneReady: true,
};

describe("resolveCreatorRail — rail override ?? brand default", () => {
  it("null prefs inherit the brand default (STRIPE_CONNECT)", () => {
    expect(resolveCreatorRail(null, bothReady)).toBe("CONNECT");
  });

  it("undefined prefs inherit the brand default (WISE)", () => {
    expect(
      resolveCreatorRail(undefined, { ...bothReady, brandDefault: "WISE" }),
    ).toBe("WISE_BATCH");
  });

  it("a null rail field inherits the brand default", () => {
    expect(resolveCreatorRail({ rail: null }, bothReady)).toBe("CONNECT");
  });

  it("WISE override wins over a STRIPE_CONNECT default", () => {
    expect(resolveCreatorRail({ rail: "WISE" }, bothReady)).toBe("WISE_BATCH");
  });

  it("STRIPE_CONNECT override wins over a WISE default", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT" },
        { ...bothReady, brandDefault: "WISE" },
      ),
    ).toBe("CONNECT");
  });

  it("a not-ready Connect lane forces LEGACY_MANUAL for a Connect-rail creator", () => {
    expect(
      resolveCreatorRail(null, { ...bothReady, connectLaneReady: false }),
    ).toBe("LEGACY_MANUAL");
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT" },
        { ...bothReady, connectLaneReady: false },
      ),
    ).toBe("LEGACY_MANUAL");
  });

  it("a not-ready Wise lane forces LEGACY_MANUAL for a Wise-rail creator", () => {
    expect(
      resolveCreatorRail({ rail: "WISE" }, { ...bothReady, wiseLaneReady: false }),
    ).toBe("LEGACY_MANUAL");
    expect(
      resolveCreatorRail(null, {
        ...bothReady,
        brandDefault: "WISE",
        wiseLaneReady: false,
      }),
    ).toBe("LEGACY_MANUAL");
  });

  it("a disabled lane NEVER reroutes to the other rail", () => {
    expect(
      resolveCreatorRail({ rail: "WISE" }, { ...bothReady, wiseLaneReady: false }),
    ).not.toBe("CONNECT");
    expect(
      resolveCreatorRail(null, { ...bothReady, connectLaneReady: false }),
    ).not.toBe("WISE_BATCH");
  });
});

describe("resolveCreatorRail — auto payout (override ?? brand default)", () => {
  it("effective OFF forces LEGACY_MANUAL even when the rail is fully ready", () => {
    expect(resolveCreatorRail({ autoPayout: false }, bothReady)).toBe(
      "LEGACY_MANUAL",
    );
    expect(
      resolveCreatorRail({ rail: "WISE", autoPayout: false }, bothReady),
    ).toBe("LEGACY_MANUAL");
  });

  it("brand default OFF applies to creators without an override", () => {
    expect(
      resolveCreatorRail(null, { ...bothReady, autoPayoutDefault: false }),
    ).toBe("LEGACY_MANUAL");
  });

  it("a per-creator ON override wins over a brand default OFF", () => {
    expect(
      resolveCreatorRail(
        { autoPayout: true },
        { ...bothReady, autoPayoutDefault: false },
      ),
    ).toBe("CONNECT");
  });

  it("a null autoPayout override inherits the brand default", () => {
    expect(
      resolveCreatorRail(
        { autoPayout: null },
        { ...bothReady, autoPayoutDefault: false },
      ),
    ).toBe("LEGACY_MANUAL");
    expect(resolveCreatorRail({ autoPayout: null }, bothReady)).toBe("CONNECT");
  });
});

describe("partitionCreatorsByRail", () => {
  it("splits creators by rail override ?? default, gated per lane", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["b", { rail: "WISE" }],
      ["c", { rail: "WISE" }],
      ["d", { rail: "STRIPE_CONNECT" }],
    ]);
    const partition = partitionCreatorsByRail(
      ["a", "b", "c", "d", "e"],
      prefs,
      bothReady,
    );
    expect(partition.connect).toEqual(["a", "d", "e"]);
    expect(partition.wise).toEqual(["b", "c"]);
    expect(partition.manual).toEqual([]);
    expect(partition.autoOff).toEqual([]);
  });

  it("routes an unready lane's creators to manual without touching the other lane", () => {
    const prefs = new Map<string, CreatorRailPrefs>([["b", { rail: "WISE" }]]);
    const partition = partitionCreatorsByRail(["a", "b"], prefs, {
      ...bothReady,
      wiseLaneReady: false,
    });
    expect(partition.connect).toEqual(["a"]);
    expect(partition.wise).toEqual([]);
    expect(partition.manual).toEqual(["b"]);
  });

  it("auto-payout-off creators land in autoOff — excluded from BOTH lanes, before rail gating", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["a", { autoPayout: false }],
      ["b", { rail: "WISE", autoPayout: false }],
    ]);
    const partition = partitionCreatorsByRail(["a", "b", "c"], prefs, bothReady);
    expect(partition.autoOff).toEqual(["a", "b"]);
    expect(partition.connect).toEqual(["c"]);
    expect(partition.wise).toEqual([]);
    expect(partition.manual).toEqual([]);
  });

  it("brand default OFF sends every non-overridden creator to autoOff; an ON override escapes", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["b", { autoPayout: true }],
    ]);
    const partition = partitionCreatorsByRail(["a", "b"], prefs, {
      ...bothReady,
      autoPayoutDefault: false,
    });
    expect(partition.autoOff).toEqual(["a"]);
    expect(partition.connect).toEqual(["b"]);
  });

  it("keeps input order inside each lane and never drops/duplicates a creator", () => {
    const partition = partitionCreatorsByRail(
      ["z", "a", "m"],
      new Map<string, CreatorRailPrefs>([["a", { rail: "WISE" }]]),
      bothReady,
    );
    expect(partition.connect).toEqual(["z", "m"]);
    expect(partition.wise).toEqual(["a"]);
    expect(
      partition.connect.length +
        partition.wise.length +
        partition.manual.length +
        partition.autoOff.length,
    ).toBe(3);
  });
});

describe("deriveCycleRoute", () => {
  const p = (connect: string[], wise: string[]) => ({ connect, wise });

  it("MIXED only when BOTH lanes have creators", () => {
    expect(deriveCycleRoute(p(["a"], ["b"]), bothReady)).toBe("MIXED");
  });

  it("single-lane cycles keep the single-rail route", () => {
    expect(deriveCycleRoute(p(["a", "b"], []), bothReady)).toBe("CONNECT");
    expect(deriveCycleRoute(p([], ["a"]), bothReady)).toBe("WISE_BATCH");
  });

  it("no auto-lane creators: falls back to the brand default's lane resolution (empty-cycle back-compat)", () => {
    expect(deriveCycleRoute(p([], []), bothReady)).toBe("CONNECT");
    expect(
      deriveCycleRoute(p([], []), { ...bothReady, brandDefault: "WISE" }),
    ).toBe("WISE_BATCH");
    expect(
      deriveCycleRoute(p([], []), { ...bothReady, connectLaneReady: false }),
    ).toBe("LEGACY_MANUAL");
  });

  it("brand-level auto payout OFF with no auto-lane creators derives LEGACY_MANUAL", () => {
    expect(
      deriveCycleRoute(p([], []), { ...bothReady, autoPayoutDefault: false }),
    ).toBe("LEGACY_MANUAL");
  });
});

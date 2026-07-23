/**
 * Per-creator payout rail resolution (pure core).
 *
 * Mutation-strong contract (owner ruling, 2026-07-23 — per-creator ONLY, no
 * brand-level default):
 *  - the creator's OWN rail setting wins, exactly — there is no brand default
 *    to fall back on;
 *  - a null/absent rail is ALWAYS manual (LEGACY_MANUAL / the `unset` bucket),
 *    regardless of auto payout;
 *  - EFFECTIVE auto payout is `autoPayout === true`, exactly — null AND false
 *    both mean NOT auto-paid, forcing LEGACY_MANUAL BEFORE any rail
 *    prerequisite is evaluated;
 *  - a rail whose lane is NOT ready (kill switch off / prerequisite unmet)
 *    forces LEGACY_MANUAL for exactly the payments on that rail — never the
 *    other lane, never a silent fallback to the other rail;
 *  - the derived cycle route is MIXED only when BOTH lanes have >=1 creator,
 *    the single lane's route when only one is active, and LEGACY_MANUAL
 *    UNCONDITIONALLY when no payable creator lands on an auto lane (there is
 *    no brand-level default lane to fall back to).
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
  connectLaneReady: true,
  wiseLaneReady: true,
};

describe("resolveCreatorRail — the creator's OWN setting wins, no brand fallback", () => {
  it("null prefs (no rail at all) is ALWAYS manual", () => {
    expect(resolveCreatorRail(null, bothReady)).toBe("LEGACY_MANUAL");
  });

  it("undefined prefs is ALWAYS manual", () => {
    expect(resolveCreatorRail(undefined, bothReady)).toBe("LEGACY_MANUAL");
  });

  it("a null rail field (autoPayout set but no rail) is ALWAYS manual — auto payout alone never routes", () => {
    expect(
      resolveCreatorRail({ rail: null, autoPayout: true }, bothReady),
    ).toBe("LEGACY_MANUAL");
  });

  it("WISE rail + auto payout ON + a ready Wise lane resolves WISE_BATCH", () => {
    expect(
      resolveCreatorRail({ rail: "WISE", autoPayout: true }, bothReady),
    ).toBe("WISE_BATCH");
  });

  it("STRIPE_CONNECT rail + auto payout ON + a ready Connect lane resolves CONNECT", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: true },
        bothReady,
      ),
    ).toBe("CONNECT");
  });

  it("a not-ready Connect lane forces LEGACY_MANUAL for a Connect-rail creator", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: true },
        { ...bothReady, connectLaneReady: false },
      ),
    ).toBe("LEGACY_MANUAL");
  });

  it("a not-ready Wise lane forces LEGACY_MANUAL for a Wise-rail creator", () => {
    expect(
      resolveCreatorRail(
        { rail: "WISE", autoPayout: true },
        { ...bothReady, wiseLaneReady: false },
      ),
    ).toBe("LEGACY_MANUAL");
  });

  it("a disabled lane NEVER reroutes to the other rail", () => {
    expect(
      resolveCreatorRail(
        { rail: "WISE", autoPayout: true },
        { ...bothReady, wiseLaneReady: false },
      ),
    ).not.toBe("CONNECT");
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: true },
        { ...bothReady, connectLaneReady: false },
      ),
    ).not.toBe("WISE_BATCH");
  });
});

describe("resolveCreatorRail — auto payout (own toggle only, no brand fallback)", () => {
  it("effective OFF (explicit false) forces LEGACY_MANUAL even when the rail is fully ready", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: false },
        bothReady,
      ),
    ).toBe("LEGACY_MANUAL");
    expect(
      resolveCreatorRail({ rail: "WISE", autoPayout: false }, bothReady),
    ).toBe("LEGACY_MANUAL");
  });

  it("MUTATION PIN: a null autoPayout is ALSO manual — null must NEVER inherit an ON default (fail-safe: unset can only mean LESS auto-pay, never more)", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: null },
        bothReady,
      ),
    ).toBe("LEGACY_MANUAL");
    expect(
      resolveCreatorRail({ rail: "WISE", autoPayout: undefined }, bothReady),
    ).toBe("LEGACY_MANUAL");
  });

  it("only an explicit TRUE auto payout can ever route to an active lane", () => {
    expect(
      resolveCreatorRail(
        { rail: "STRIPE_CONNECT", autoPayout: true },
        bothReady,
      ),
    ).toBe("CONNECT");
  });
});

describe("partitionCreatorsByRail", () => {
  it("splits creators by their OWN rail (auto payout ON), gated per lane", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["a", { rail: "STRIPE_CONNECT", autoPayout: true }],
      ["b", { rail: "WISE", autoPayout: true }],
      ["c", { rail: "WISE", autoPayout: true }],
      ["d", { rail: "STRIPE_CONNECT", autoPayout: true }],
      ["e", { rail: "STRIPE_CONNECT", autoPayout: true }],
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
    expect(partition.unset).toEqual([]);
  });

  it("MUTATION PIN: a creator absent from the prefs map (no BrandMembership row / never set) lands in `unset`, NEVER connect/wise", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["b", { rail: "WISE", autoPayout: true }],
    ]);
    const partition = partitionCreatorsByRail(["a", "b"], prefs, bothReady);
    expect(partition.unset).toEqual(["a"]);
    expect(partition.wise).toEqual(["b"]);
    expect(partition.connect).toEqual([]);
    expect(partition.manual).toEqual([]);
    expect(partition.autoOff).toEqual([]);
  });

  it("unset is checked BEFORE auto-payout-off — a creator with no rail lands in `unset` even if autoPayout is explicitly true", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["a", { rail: null, autoPayout: true }],
    ]);
    const partition = partitionCreatorsByRail(["a"], prefs, bothReady);
    expect(partition.unset).toEqual(["a"]);
    expect(partition.autoOff).toEqual([]);
    expect(partition.connect).toEqual([]);
  });

  it("routes an unready lane's creators to manual without touching the other lane", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["a", { rail: "STRIPE_CONNECT", autoPayout: true }],
      ["b", { rail: "WISE", autoPayout: true }],
    ]);
    const partition = partitionCreatorsByRail(["a", "b"], prefs, {
      ...bothReady,
      wiseLaneReady: false,
    });
    expect(partition.connect).toEqual(["a"]);
    expect(partition.wise).toEqual([]);
    expect(partition.manual).toEqual(["b"]);
  });

  it("auto-payout-off creators (rail SET, toggle off/null) land in autoOff — excluded from BOTH lanes, before rail gating", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      ["a", { rail: "STRIPE_CONNECT", autoPayout: false }],
      ["b", { rail: "WISE", autoPayout: null }],
      ["c", { rail: "STRIPE_CONNECT", autoPayout: true }],
    ]);
    const partition = partitionCreatorsByRail(["a", "b", "c"], prefs, bothReady);
    expect(partition.autoOff).toEqual(["a", "b"]);
    expect(partition.connect).toEqual(["c"]);
    expect(partition.wise).toEqual([]);
    expect(partition.manual).toEqual([]);
    expect(partition.unset).toEqual([]);
  });

  it("MIXED-CYCLE PARTITION with unset creators: unset, autoOff, manual (lane-unready), connect, and wise are all simultaneously populated and mutually exclusive", () => {
    const prefs = new Map<string, CreatorRailPrefs>([
      // "b" — no BrandMembership row at all → unset.
      ["c", { rail: null, autoPayout: true }], // explicit null rail → unset.
      ["d", { rail: "STRIPE_CONNECT", autoPayout: false }], // rail set, auto off.
      ["e", { rail: "WISE", autoPayout: null }], // rail set, auto never turned on.
      ["f", { rail: "WISE", autoPayout: true }], // Wise lane not ready below → manual.
      ["g", { rail: "STRIPE_CONNECT", autoPayout: true }], // Connect lane ready → connect.
      ["h", { rail: "WISE", autoPayout: true }], // never reached — Wise lane not ready.
    ]);
    const partition = partitionCreatorsByRail(
      ["b", "c", "d", "e", "f", "g", "h"],
      prefs,
      { connectLaneReady: true, wiseLaneReady: false },
    );
    expect(partition.unset.sort()).toEqual(["b", "c"]);
    expect(partition.autoOff.sort()).toEqual(["d", "e"]);
    expect(partition.manual.sort()).toEqual(["f", "h"]);
    expect(partition.connect).toEqual(["g"]);
    expect(partition.wise).toEqual([]);
    // Every input creator lands in EXACTLY one bucket — no drops, no duplicates.
    const all = [
      ...partition.connect,
      ...partition.wise,
      ...partition.manual,
      ...partition.autoOff,
      ...partition.unset,
    ];
    expect(all.sort()).toEqual(["b", "c", "d", "e", "f", "g", "h"]);
  });

  it("keeps input order inside each lane and never drops/duplicates a creator", () => {
    const partition = partitionCreatorsByRail(
      ["z", "a", "m"],
      new Map<string, CreatorRailPrefs>([
        ["a", { rail: "WISE", autoPayout: true }],
        ["z", { rail: "STRIPE_CONNECT", autoPayout: true }],
        ["m", { rail: "STRIPE_CONNECT", autoPayout: true }],
      ]),
      bothReady,
    );
    expect(partition.connect).toEqual(["z", "m"]);
    expect(partition.wise).toEqual(["a"]);
    expect(
      partition.connect.length +
        partition.wise.length +
        partition.manual.length +
        partition.autoOff.length +
        partition.unset.length,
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

  it("MUTATION PIN: no auto-lane creators ALWAYS derives LEGACY_MANUAL — there is no brand-level default lane to fall back to, regardless of lane readiness", () => {
    expect(deriveCycleRoute(p([], []), bothReady)).toBe("LEGACY_MANUAL");
    expect(
      deriveCycleRoute(p([], []), { connectLaneReady: false, wiseLaneReady: false }),
    ).toBe("LEGACY_MANUAL");
    // Even with BOTH lanes fully ready (e.g. every creator unset), an empty
    // partition still resolves LEGACY_MANUAL — readiness alone never routes.
    expect(
      deriveCycleRoute(p([], []), { connectLaneReady: true, wiseLaneReady: true }),
    ).toBe("LEGACY_MANUAL");
  });
});

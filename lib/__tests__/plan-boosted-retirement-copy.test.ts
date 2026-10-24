/**
 * Owner, 2026-10-21: "boosted posting no longer exists", "Old plans exactly".
 * Owner, 2026-10-23: Lite is a sold plan again, and plans offer editing, not
 * credits ("Just offer editing services for Pro and Max. Don't offer any
 * credits."). This pins the plan and pricing COPY against those rulings, and
 * the one derivation rule: an upgrade reason may only ever name a number that
 * goes UP.
 */
import { describe, expect, it } from "vitest";

import { trialEndingBody } from "@/app/trial-copy";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import { MAX_UPGRADE_REASONS, PRO_UPGRADE_REASONS } from "@/lib/plan/upgrade-offer";
import { MAX_ONLY_BENEFIT_LABELS } from "@/lib/plan/max-benefits";
import {
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_LINES,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PLAN_LANDING_NOT_INCLUDED_PRO,
  phonePostingLineIndex,
} from "@/lib/pricing-display";
import { boostedBeyondTrialReason } from "@/lib/trial-gate";

const RETIRED = /boost|premium|phone post|warm(ed|s)? up and post/i;

const ALL_COPY: [string, string][] = [
  ...PLAN_FEATURES.flatMap((f) => [
    [`PLAN_FEATURES ${f.name}`, f.name] as [string, string],
    ...(["lite", "pro", "max"] as const).map(
      (t) => [`PLAN_FEATURES ${f.name} ${t}`, String(f[t])] as [string, string],
    ),
  ]),
  ...Object.entries(PLAN_CARD_TAGLINES).map(([t, s]) => [`tagline ${t}`, s] as [string, string]),
  ...Object.entries(PLAN_CARD_HIGHLIGHTS).flatMap(([t, l]) => l.map((s) => [`highlight ${t}`, s] as [string, string])),
  ...Object.entries(PLAN_LANDING_INCLUDED).flatMap(([t, l]) => l.map((s) => [`included ${t}`, s] as [string, string])),
  ...Object.entries(PLAN_CARD_LINES).flatMap(([t, c]) =>
    [...c.get, ...c.not].map((s) => [`card line ${t}`, s] as [string, string]),
  ),
  ...PLAN_LANDING_NOT_INCLUDED_LITE.map((s) => ["not included lite", s] as [string, string]),
  ...PLAN_LANDING_NOT_INCLUDED_PRO.map((s) => ["not included pro", s] as [string, string]),
  ...MAX_ONLY_BENEFIT_LABELS.map((s) => ["max benefit", s] as [string, string]),
  ...PRO_UPGRADE_REASONS.map((s) => ["pro upgrade reason", s] as [string, string]),
  ...MAX_UPGRADE_REASONS.map((s) => ["max upgrade reason", s] as [string, string]),
  ["trial ending body", trialEndingBody(new Date("2026-11-01T00:00:00Z"))],
  ["beyond-trial refusal", boostedBeyondTrialReason()],
];

describe("no boosted, phone-posting or premium copy survives", () => {
  it.each(ALL_COPY)("%s", (_where, text) => {
    expect(text).not.toMatch(RETIRED);
  });

  it("no short plan card carries a phone-posting row any more", () => {
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(phonePostingLineIndex(tier, "get")).toBe(-1);
      expect(phonePostingLineIndex(tier, "not")).toBe(-1);
    }
  });
});

describe("plans offer editing, and no plan card sells credits", () => {
  // SPEC CHANGE 2026-10-23 (owner: "Just offer editing services for Pro and
  // Max. Don't offer any credits."): this case used to require that every
  // credit line on a sold tier mention editing, and that at least one exist.
  // Now NO plan line may name a credit at all, and Pro and Max both say
  // "Video editing done for you".
  it("no pricing line on any sold tier names a credit", () => {
    const lines = [
      ...Object.values(PLAN_CARD_TAGLINES),
      ...Object.values(PLAN_CARD_HIGHLIGHTS).flat(),
      ...Object.values(PLAN_LANDING_INCLUDED).flat(),
      ...Object.values(PLAN_CARD_LINES).flatMap((c) => [...c.get, ...c.not]),
      ...MAX_ONLY_BENEFIT_LABELS,
      ...PLAN_FEATURES.flatMap((f) => [f.name, String(f.lite), String(f.pro), String(f.max)]),
    ];
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l, l).not.toMatch(/credit/i);
  });

  it("Pro and Max both promise editing done for you", () => {
    for (const tier of ["pro", "max"] as const) {
      expect(PLAN_CARD_LINES[tier].get).toContain("Video editing done for you");
    }
  });

  // 2026-10-23 ruling: plans grant no credits, so the Lite -> Pro sell names
  // editing as a capability and carries no credit line at all.
  it("the Lite → Pro reasons name editing and never credits", () => {
    expect(PRO_UPGRADE_REASONS.filter((r) => /credit/i.test(r))).toEqual([]);
    expect(PRO_UPGRADE_REASONS).toContain("Video editing done for you");
  });
});

describe("Lite is on sale", () => {
  // SPEC CHANGE 2026-10-23 (owner: "make sure lite plan is still a thing"):
  // this case required the live-trial body to NEVER name Lite.
  it("the live-trial body offers Max, Pro or Lite", () => {
    const body = trialEndingBody(new Date("2026-11-01T00:00:00Z"));
    expect(body).toMatch(/Max/);
    expect(body).toMatch(/Pro/);
    expect(body).toMatch(/Lite/);
  });
});

describe("an upgrade reason only ever names a number that goes UP", () => {
  const ups = (reasons: readonly string[]) =>
    reasons
      .map((r) => r.match(/^(\d+) .*, up from (\d+)$/))
      .filter((m): m is RegExpMatchArray => m !== null);

  it.each([
    ["Lite → Pro", PRO_UPGRADE_REASONS],
    ["Pro → Max", MAX_UPGRADE_REASONS],
  ] as const)("%s", (_label, reasons) => {
    for (const [line, to, from] of ups(reasons)) {
      expect(Number(to), line).toBeGreaterThan(Number(from));
    }
  });

  // 2026-10-23 ruling: Lite is 1 deal / 5 a day, Pro 20 a day, so all three go up.
  it("Lite → Pro sells the real steps: posts, UGC deals and refreshes", () => {
    expect(PLAN_LIMITS.lite.postsPerDay).toBeLessThan(PLAN_LIMITS.pro.postsPerDay);
    expect(PRO_UPGRADE_REASONS).toEqual(
      expect.arrayContaining([
        "20 posts a day, up from 5",
        "3 UGC Deals, up from 1",
        "3 view refreshes a day, up from 1",
      ]),
    );
  });

  it("Pro → Max sells the restored volume steps", () => {
    expect(MAX_UPGRADE_REASONS).toEqual(
      expect.arrayContaining([
        // 2026-10-23 ruling: Pro posts 20 a day.
        "40 posts a day, up from 20",
        "10 UGC Deals, up from 3",
        "5 view refreshes a day, up from 3",
      ]),
    );
  });
});

/**
 * Owner, 2026-10-21: "boosted posting no longer exists", "Old plans exactly"
 * (Pro and Max), credits "Editing only". This pins the plan and pricing COPY
 * this unit owns against all three rulings, and the one derivation rule they
 * forced: an upgrade reason may only ever name a number that goes UP.
 */
import { describe, expect, it } from "vitest";

import { trialEndingBody } from "@/app/trial-copy";
import { PLAN_FEATURES, PLAN_LIMITS, PLAN_RAILS_SUMMARY, PLAN_RAILS_TIP } from "@/lib/plan-features";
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
  ["PLAN_RAILS_SUMMARY", PLAN_RAILS_SUMMARY],
  ["PLAN_RAILS_TIP", PLAN_RAILS_TIP],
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

describe("credits are for editing, and say so", () => {
  it("every pricing line that names credits on a sold tier ties them to editing", () => {
    const lines = [
      ...PLAN_CARD_HIGHLIGHTS.pro,
      ...PLAN_CARD_HIGHLIGHTS.max,
      ...PLAN_LANDING_INCLUDED.pro,
      ...PLAN_LANDING_INCLUDED.max,
      ...PLAN_CARD_LINES.pro.get,
      ...PLAN_CARD_LINES.max.get,
    ].filter((l) => /credit/i.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/edit/i);
  });

  it("the Lite → Pro credits reason names editing", () => {
    const credit = PRO_UPGRADE_REASONS.filter((r) => /credit/i.test(r));
    expect(credit).toHaveLength(1);
    expect(credit[0]).toMatch(/editing/);
  });
});

describe("Lite is off sale", () => {
  it("the live-trial body offers Max or Pro, never Lite", () => {
    const body = trialEndingBody(new Date("2026-11-01T00:00:00Z"));
    expect(body).toMatch(/Max/);
    expect(body).toMatch(/Pro/);
    expect(body).not.toMatch(/Lite/);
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

  it("Lite → Pro does not claim more posts a day: the off-sale Lite row has more", () => {
    expect(PLAN_LIMITS.lite.postsPerDay).toBeGreaterThan(PLAN_LIMITS.pro.postsPerDay);
    expect(PRO_UPGRADE_REASONS.join(" | ")).not.toMatch(/posts a day/);
    expect(PRO_UPGRADE_REASONS).toContain("3 view refreshes a day, up from 1");
  });

  it("Pro → Max sells the restored volume steps", () => {
    expect(MAX_UPGRADE_REASONS).toEqual(
      expect.arrayContaining([
        "40 posts a day, up from 10",
        "10 UGC Deals, up from 3",
        "5 view refreshes a day, up from 3",
      ]),
    );
  });
});

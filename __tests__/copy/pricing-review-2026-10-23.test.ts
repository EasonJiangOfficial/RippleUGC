/**
 * Review fixes on the 2026-10-23 Lite change (owner: "there should be a lite
 * plan for $29 ... get rid of credits"; earlier: "remove the typeform from
 * everywhere").
 *   UI-2  the three aligned cards state the daily cap in ONE unit, in all five locales;
 *   UI-3  the earnings badge, its model and its stamp are gone, not just unmounted;
 *   m5    no stale Lite price is left on a pricing source.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { landingPricing } from "@/lib/i18n/en/landing/pricing";
import { landing as hiLanding } from "@/lib/i18n/hi/landing";
import { landing as idLanding } from "@/lib/i18n/id/landing";
import { landing as tlLanding } from "@/lib/i18n/tl/landing";
import { landing as urLanding } from "@/lib/i18n/ur/landing";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const LOCALES: Record<string, Record<string, string>> = {
  en: landingPricing,
  hi: hiLanding as Record<string, string>,
  id: idLanding as Record<string, string>,
  tl: tlLanding as Record<string, string>,
  ur: urLanding as Record<string, string>,
};

describe("UI-2: Lite, Pro and Max say the daily cap the same way", () => {
  it.each(Object.keys(LOCALES))("%s", (loc) => {
    const c = LOCALES[loc];
    expect(c["plan.line.lite.0"]).toBe(c["plan.line.pro.0"]);
    expect(c["plan.line.max.0"]).toBe(c["plan.line.pro.0"]);
  });
});

describe("UI-3: the earnings badge is deleted, with its model and its stamp", () => {
  it("the component file is gone", () => {
    expect(existsSync(join(process.cwd(), "components/pricing/PlanEarningsBadge.tsx"))).toBe(false);
  });

  it("its personalised and deal-capacity projections are gone from the model", () => {
    const src = read("lib/landing/earnings-flow.ts");
    expect(src).not.toMatch(/export function computePersonalizedPlanProjection/);
    expect(src).not.toMatch(/export function computeDealCapacityProjection/);
  });

  it.each(Object.keys(LOCALES))("%s: no badge copy left", (loc) => {
    const keys = Object.keys(LOCALES[loc]);
    expect(keys.filter((k) => /^(badge\.|plan\.clip\.|plan\.sameAsPro$|flow\.capacity\.)/.test(k))).toEqual([]);
  });

  it("/api/user/plan neither returns nor stamps the typeform's completion", () => {
    const src = read("app/api/user/plan/route.ts");
    expect(src).not.toMatch(/export async function POST/);
    expect(src).not.toMatch(/earningsAnsweredAt\s*[,:]/);
    expect(src).not.toMatch(/userScope:/);
  });

  it("the schema no longer points at the deleted typeform files", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).not.toContain("components/pricing/EarningsFlow.tsx");
    expect(schema).not.toContain("app/__tests__/landing-typeform.test.ts");
  });
});

describe("m5: no stale Lite price on the FAQ source", () => {
  it("lib/landing/faq.ts names no $49", () => {
    expect(read("lib/landing/faq.ts")).not.toContain("$49");
  });
});

describe("UI-5: the three landing cards share one edge", () => {
  it("no card gets a thicker border than the others", () => {
    const src = read("app/LandingClient.tsx");
    const card = src.slice(src.indexOf('data-testid="plan-card"'), src.indexOf('data-testid="plan-card"') + 900);
    expect(card).not.toMatch(/border-2/);
    expect(card).toContain("relative border border-[var(--hairline)] bg-[var(--surface)]");
  });
});

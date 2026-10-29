// @vitest-environment jsdom
/**
 * Every pricing surface after the 2026-10-23 Lite change.
 *
 * Owner, 2026-10-23: *"there should be a lite plan for $29 they get 1 ugc deal
 * 5 posts a day, up the pro to 20 posts a day and get rid of credits"*, with a
 * capture of the trial-ended page that still read "56 credits a month",
 * "Posting is free on every plan. Credits are only for editing." and "You'd
 * make $9,000/mo on Pro". Earlier the same day: *"remove the typeform from
 * everywhere"*.
 *
 *   · /pricing renders Lite, Pro and Max at the new prices, with no earnings
 *     badge and no credits line;
 *   · the FAQ names the three plans in all five locales;
 *   · no dead typeform reference is left in the landing's CSS or docblocks.
 *
 * The landing cards and /pricing/decide are rendered by their own suites
 * (components/pricing/__tests__/landing-plan-cards.test.tsx,
 * app/pricing/decide/__tests__/decide-cohort-copy.component.test.tsx).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));

import PricingPage from "@/app/pricing/page";
import { landing as en } from "@/lib/i18n/en/landing";
import { landing as hi } from "@/lib/i18n/hi/landing";
import { landing as id } from "@/lib/i18n/id/landing";
import { landing as tl } from "@/lib/i18n/tl/landing";
import { landing as ur } from "@/lib/i18n/ur/landing";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("/pricing (owner, 2026-10-23)", () => {
  function cards() {
    return screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => ({ name: h.textContent ?? "", text: h.closest("div.flex-col")?.textContent ?? "" }));
  }

  it("sells Lite, Pro and Max at $29 / $69 / $99 a month and $24 / $49 / $79 billed yearly", async () => {
    render(<PricingPage />);
    await screen.findByText("Ripple Lite");
    // /pricing opens on yearly; the toggle flips it to monthly.
    const yearly = cards();
    expect(yearly.map((c) => c.name)).toEqual(["Ripple Lite", "Creator Pro", "Ripple Max"]);
    expect(yearly[0].text).toContain("$24/mo");
    expect(yearly[0].text).toContain("$288/year billed annually");
    expect(yearly[1].text).toContain("$49/mo");
    expect(yearly[1].text).toContain("$588/year billed annually");
    expect(yearly[2].text).toContain("$79/mo");
    expect(yearly[2].text).toContain("$948/year billed annually");
    fireEvent.click(screen.getByRole("switch"));
    const monthly = cards();
    expect(monthly[0].text).toContain("$29/mo");
    expect(monthly[1].text).toContain("$69/mo");
    expect(monthly[2].text).toContain("$99/mo");
  });

  it("states the 2026-10-23 limits: Lite 1 UGC deal and 5 a day, Pro 20 a day", async () => {
    render(<PricingPage />);
    await screen.findByText("Ripple Lite");
    const [lite, pro, max] = cards().map((c) => c.text);
    expect(lite).toMatch(/UGC Deals?: 1(?!\d)/);
    expect(lite).toContain("5 / day");
    expect(pro).toContain("20 / day");
    expect(max).toContain("40 / day");
  });

  it("prints no earnings badge and no credits line", async () => {
    render(<PricingPage />);
    await screen.findByText("Ripple Lite");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Make up to|You'd make/);
    expect(text).not.toMatch(/credits a month/i);
    expect(text).not.toMatch(/Credits are only for editing/i);
    expect(read("app/pricing/page.tsx")).not.toMatch(/import \{ PlanEarningsBadge \}|<PlanEarningsBadge/);
  });
});

describe("no plan surface carries a credits line or the posting-rails sentence", () => {
  it.each(["app/LandingClient.tsx", "app/pricing/page.tsx", "app/pricing/decide/page.tsx"])("%s", (file) => {
    const src = read(file);
    expect(src).not.toMatch(/credits a month/i);
    expect(src).not.toContain("Posting is free on every plan. Credits are only for editing.");
    expect(src).not.toMatch(/<PostingRailsNote|<CreditsTip|<PlanEarningsBadge/);
  });
});

describe("the FAQ names the three plans in every locale", () => {
  it.each([
    ["en", en, ["Lite", "Pro", "Max"], "There are three plans, Lite, Pro and Max"],
    ["hi", hi, ["Lite", "Pro", "Max"], "तीन प्लान हैं, Lite, Pro और Max"],
    ["id", id, ["Lite", "Pro", "Max"], "Ada tiga paket, Lite, Pro dan Max"],
    ["tl", tl, ["Lite", "Pro", "Max"], "May tatlong plan, Lite, Pro at Max"],
    ["ur", ur, ["Lite", "Pro", "Max"], "تین پلان ہیں، Lite، Pro اور Max"],
  ] as const)("%s", (_locale, catalogue, names, lead) => {
    const answer = (catalogue as Record<string, string>)["faq.plans.price.a"];
    expect(answer.startsWith(lead)).toBe(true);
    for (const name of names) expect(answer).toContain(name);
    expect(answer).not.toMatch(/credits? a month|credit(s)? per month/i);
  });

  it("the Lite card's UGC deal line is singular, in English and Urdu", () => {
    expect((en as Record<string, string>)["plan.line.lite.1"]).toBe("{deals} UGC deal");
    expect((ur as Record<string, string>)["plan.line.lite.1"]).toBe("{deals} UGC ڈیل");
  });
});

describe("no dead typeform reference is left", () => {
  it("LandingFaq styles no deleted [data-flow-ground] stage", () => {
    expect(read("components/landing/LandingFaq.tsx")).not.toContain("data-flow-ground");
  });

  it.each([
    "components/landing/WordStack.tsx",
    "components/landing/SmoothScroll.tsx",
    "components/landing/LandingFaq.tsx",
    "app/globals.css",
    "app/LandingClient.tsx",
    "lib/credits/packs.ts",
  ])("%s names no deleted typeform file", (file) => {
    const src = read(file);
    expect(src).not.toContain("EarningsFlow.tsx");
    expect(src).not.toContain("landing-typeform.test");
    expect(src).not.toContain("components/pricing/flow/recommend");
    expect(src).not.toMatch(/typeform stage/i);
  });
});

/**
 * Tests for lib/pay-overrides.ts — per-creator, per-FIELD payment override
 * inheritance (override.field ?? campaign.field). Pins the inheritance
 * matrix, the explicit-zero vs null-inherit distinction, and the Decimal
 * pass-through (no float round-trip on money columns).
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  resolveEffectivePayFields,
  overrideHasAnyField,
  type CampaignPayFields,
  type CreatorPayOverrideFields,
} from "@/lib/pay-overrides";

const campaign: CampaignPayFields = {
  paymentPerVideo: new Prisma.Decimal(25),
  basePayMinViews: 1000,
  viewBonuses: [{ views: 100000, bonus: 100 }] as unknown as Prisma.JsonValue,
  viewBonusMode: "REPLACE",
  cpmRate: new Prisma.Decimal(2),
  cpmViewUnit: 1000,
  cpmCapViews: 500_000,
  cpmTiers: [{ views: 500_000, ratePerUnit: 1.5 }] as unknown as Prisma.JsonValue,
};

const emptyOverride: CreatorPayOverrideFields = {
  paymentPerVideo: null,
  basePayMinViews: null,
  viewBonuses: null,
  viewBonusMode: null,
  cpmRate: null,
  cpmViewUnit: null,
  cpmCapViews: null,
  cpmTiers: null,
};

describe("resolveEffectivePayFields — per-field inheritance", () => {
  it("no override row → campaign values unchanged", () => {
    expect(resolveEffectivePayFields(campaign, null)).toEqual(campaign);
    expect(resolveEffectivePayFields(campaign, undefined)).toEqual(campaign);
  });

  it("an all-null override inherits EVERY field", () => {
    expect(resolveEffectivePayFields(campaign, emptyOverride)).toEqual(
      campaign,
    );
  });

  it("'just bump base pay for Alice' keeps the campaign's bonuses AND CPM", () => {
    const eff = resolveEffectivePayFields(campaign, {
      ...emptyOverride,
      paymentPerVideo: new Prisma.Decimal(40),
    });
    expect(eff.paymentPerVideo!.toNumber()).toBe(40);
    // Everything else inherited verbatim:
    expect(eff.basePayMinViews).toBe(1000);
    expect(eff.viewBonuses).toBe(campaign.viewBonuses);
    expect(eff.cpmRate!.toNumber()).toBe(2);
    expect(eff.cpmCapViews).toBe(500_000);
    expect(eff.cpmTiers).toBe(campaign.cpmTiers);
  });

  it("each field overrides independently (full matrix)", () => {
    const full: CreatorPayOverrideFields = {
      paymentPerVideo: new Prisma.Decimal(10),
      basePayMinViews: 5000,
      viewBonuses: [{ views: 1, bonus: 1 }] as unknown as Prisma.JsonValue,
      viewBonusMode: "ADD",
      cpmRate: new Prisma.Decimal(3),
      cpmViewUnit: 100,
      cpmCapViews: 9999,
      cpmTiers: [{ views: 2, ratePerUnit: 2 }] as unknown as Prisma.JsonValue,
    };
    // Flip exactly ONE field at a time and assert only it changes.
    for (const key of Object.keys(full) as (keyof CreatorPayOverrideFields)[]) {
      const single = { ...emptyOverride, [key]: full[key] };
      const eff = resolveEffectivePayFields(campaign, single);
      for (const k of Object.keys(full) as (keyof CreatorPayOverrideFields)[]) {
        if (k === key) {
          expect(eff[k]).toEqual(full[k]);
        } else {
          expect(eff[k]).toEqual(campaign[k]);
        }
      }
    }
  });

  it("explicit ZERO overrides (disable a component) are NOT treated as inherit", () => {
    const eff = resolveEffectivePayFields(campaign, {
      ...emptyOverride,
      paymentPerVideo: new Prisma.Decimal(0), // explicitly no base pay
      cpmRate: new Prisma.Decimal(0), // explicitly no flat CPM
      cpmCapViews: 0, // explicitly UNCAPPED (pay-cpm treats <=0 as no cap)
      basePayMinViews: 0, // explicitly no minimum
    });
    expect(eff.paymentPerVideo!.toNumber()).toBe(0);
    expect(eff.cpmRate!.toNumber()).toBe(0);
    expect(eff.cpmCapViews).toBe(0);
    expect(eff.basePayMinViews).toBe(0);
  });

  it("explicit EMPTY tier arrays disable bonuses/tiers (not inherit)", () => {
    const eff = resolveEffectivePayFields(campaign, {
      ...emptyOverride,
      viewBonuses: [] as unknown as Prisma.JsonValue,
      cpmTiers: [] as unknown as Prisma.JsonValue,
    });
    expect(eff.viewBonuses).toEqual([]);
    expect(eff.cpmTiers).toEqual([]);
  });

  it("Decimal money columns pass through by REFERENCE (no float round-trip)", () => {
    const dec = new Prisma.Decimal("13.37");
    const eff = resolveEffectivePayFields(campaign, {
      ...emptyOverride,
      paymentPerVideo: dec,
    });
    expect(eff.paymentPerVideo).toBe(dec);
  });

  it("returns a NEW object — never mutates the campaign input", () => {
    const before = { ...campaign };
    const eff = resolveEffectivePayFields(campaign, {
      ...emptyOverride,
      paymentPerVideo: new Prisma.Decimal(40),
    });
    expect(eff).not.toBe(campaign);
    expect(campaign).toEqual(before);
  });
});

describe("overrideHasAnyField", () => {
  it("false for an all-null row", () => {
    expect(overrideHasAnyField(emptyOverride)).toBe(false);
  });

  it("true when any single field is set — including explicit zeros", () => {
    expect(
      overrideHasAnyField({ ...emptyOverride, basePayMinViews: 0 }),
    ).toBe(true);
    expect(
      overrideHasAnyField({
        ...emptyOverride,
        cpmTiers: [] as unknown as Prisma.JsonValue,
      }),
    ).toBe(true);
    expect(
      overrideHasAnyField({ ...emptyOverride, viewBonusMode: "ADD" }),
    ).toBe(true);
  });
});

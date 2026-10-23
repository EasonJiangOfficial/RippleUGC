import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("cash-only referral contract", () => {
  it("uses $5 / $15 / $30 as new database defaults without rewriting history", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).toMatch(/referrerRewardLiteCents\s+Int\s+@default\(500\)/);
    expect(schema).toMatch(/referrerRewardProCents\s+Int\s+@default\(1500\)/);
    expect(schema).toMatch(/referrerRewardMaxCents\s+Int\s+@default\(3000\)/);
    const migration = read("prisma/migrations/20260913233000_referral_cash_only_defaults/migration.sql");
    expect(migration).not.toMatch(/\bUPDATE\s+"ReferralProgramSettings"/i);
  });

  it("does not advertise or configure referral checkout discounts", () => {
    expect(read("app/(dashboard)/referrals/page.tsx")).not.toMatch(/referral discount/i);
    expect(read("app/admin/components/AdminReferralsTab.tsx")).not.toMatch(/Stripe discount|Stripe Coupon ID|Promotion Code ID/);
  });
});

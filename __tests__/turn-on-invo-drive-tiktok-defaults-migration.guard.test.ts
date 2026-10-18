/**
 * prisma/migrations/20261018040000_turn_on_invo_drive_tiktok_defaults: a
 * SOURCE guard. One data-only UPDATE of ONE Drive folder that adds the deal's
 * live, schedulable PARTNER TikTok account with account defaults, and nothing else.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261018040000_turn_on_invo_drive_tiktok_defaults/migration.sql"), "utf8");
const S = SQL.split("\n").map(l => l.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ").trim();

describe("Invo Drive folder TikTok defaults", () => {
  it("is one UPDATE of one DriveWatchFolder row, with no DDL, deletes or post writes", () => {
    expect(S.match(/UPDATE /g)).toHaveLength(1);
    expect(S).toMatch(/^UPDATE "DriveWatchFolder" f SET "postToAccountIds" = array_append\(f\."postToAccountIds", a\.id\), "swelloUseAccountDefaults" = true, "updatedAt" = now\(\) FROM /);
    expect(S).toContain(`f.id = 'cmuszsj440001lb04pevnnm1k'`);
    expect(S).not.toMatch(/ALTER|DROP|DELETE|INSERT|"ScheduledPost"|"PostTarget"|"tiktokPrivacyLevel" =/i);
  });

  it("adds only the deal's one live, schedulable PARTNER TikTok, and only while consent is still off", () => {
    for (const clause of [
      `f."swelloUseAccountDefaults" = false`, `f."isActive" = true`, `f."tiktokSoundUrl" IS NULL`,
      `f."tiktokIsBrandOrganic" IS NOT TRUE`, `f."tiktokIsBrandedContent" IS NOT TRUE`,
      `(f."premiumRail" IS NULL OR f."premiumRail" = true)`, `NOT (a.id = ANY (f."postToAccountIds"))`,
      `a."campaignId" = f."campaignId"`, `a."userId" = f."userId"`, `a.platform = 'TIKTOK'`,
      `a.provider = 'PARTNER'`, `a."disconnectedAt" IS NULL`, `c.fulfilment = 'BOOSTED'`, `c."archivedAt" IS NULL`,
      `m.platform = 'TIKTOK'`, `m.schedulable = true`, `cm."revokedAt" IS NULL`,
      `cm."creatorUserId" = f."userId"`, `cm."campaignId" = f."campaignId"`,
    ]) expect(S).toContain(clause);
    expect(S).toMatch(/x\.platform = 'TIKTOK' AND x\.provider = 'PARTNER' AND x\."disconnectedAt" IS NULL\) = 1;$/);
  });
});

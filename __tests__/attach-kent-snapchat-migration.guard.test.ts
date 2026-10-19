/**
 * prisma/migrations/20261019100000_attach_kent_snapchat_krea: a SOURCE guard.
 * Data only: the same two rows adminAttachPartnerHandle writes for one Snapchat
 * handle on one Boosted deal, guarded so it can never steal or duplicate.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261019100000_attach_kent_snapchat_krea/migration.sql"), "utf8");
const S = SQL.split("\n").map(l => l.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ").trim();

describe("Kent Snapchat attach", () => {
  it("is two guarded INSERTs and nothing else", () => {
    expect(S.match(/INSERT INTO /g)).toHaveLength(2);
    expect(S.match(/ON CONFLICT DO NOTHING/g)).toHaveLength(2);
    expect(S).not.toMatch(/ALTER|DROP|DELETE|UPDATE |"ScheduledPost"|"PostTarget"|"SwelloAccountMapping"/i);
  });

  it("writes the admin attach shape: a PARTNER handle row with no token or provider id", () => {
    expect(S).toContain(`SELECT 'cmsnapkenthustleskrea0001', c."userId", 'SNAPCHAT', 'partner:kenthustles', 'kenthustles', '', 'PARTNER', NULL, c."id", now(), now()`);
  });

  it("only on the live Boosted Krea deal, never twice, never another deal's handle", () => {
    for (const clause of [
      `c."id" = 'cmurrtr6x03jdme0627u7otba'`, `c."fulfilment" = 'BOOSTED'`, `c."archivedAt" IS NULL`,
      `x."campaignId" = c."id" AND x."platform" = 'SNAPCHAT' AND x."disconnectedAt" IS NULL`,
      `y."platform" = 'SNAPCHAT' AND y."platformUserId" = 'partner:kenthustles'`,
      `JOIN "User" u ON u."id" = 'cmn3jgrxd0000wfow0hkv8m7e'`, `WHERE a."id" = 'cmsnapkenthustleskrea0001'`,
    ]) expect(S).toContain(clause);
  });
});

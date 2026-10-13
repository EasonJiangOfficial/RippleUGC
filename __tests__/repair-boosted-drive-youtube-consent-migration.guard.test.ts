/**
 * prisma/migrations/20261012230000_repair_boosted_drive_youtube_consent: a
 * SOURCE guard. One data-only UPDATE that sets PostTarget.swelloUseAccountDefaults
 * on unsent boosted Drive YouTube targets, and nothing else.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261012230000_repair_boosted_drive_youtube_consent/migration.sql"), "utf8");
const S = SQL.split("\n").map(l => l.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ").trim();

describe("boosted Drive YouTube consent repair", () => {
  it("is one UPDATE of PostTarget.swelloUseAccountDefaults, with no DDL or deletes", () => {
    expect(S.match(/UPDATE /g)).toHaveLength(1);
    expect(S).toMatch(/^UPDATE "PostTarget" t SET "swelloUseAccountDefaults" = true FROM /);
    expect(S).not.toMatch(/ALTER|DROP|DELETE|INSERT|"igFacebookCrosspost"|"youtubeTitle"/i);
  });

  it("only touches unsent boosted Drive YouTube targets Swello has not seen", () => {
    for (const clause of [
      `a.platform = 'YOUTUBE'`, `t."swelloUseAccountDefaults" IS NULL`, `t."youtubePrivacy" = 'public'`,
      `t."youtubeMadeForKids" = false`, `t.status = 'SCHEDULED'`, `t."providerPostId" IS NULL`,
      `t."platformPostId" IS NULL`, `t."publishedAt" IS NULL`, `p."premiumRail" = true`, `p.status = 'SCHEDULED'`,
      `p."publishTransport" = 'SWELLO_PENDING'`, `p."publishJobId" IS NULL`, `p."publishHandoff" IS NULL`,
      `v."driveFileId" IS NOT NULL`, `NOT EXISTS (SELECT 1 FROM "SwelloOperation" o WHERE o."scheduledPostId" = p.id)`,
    ]) expect(S).toContain(clause);
  });
});

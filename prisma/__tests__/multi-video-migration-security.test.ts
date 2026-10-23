import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sql = readFileSync(fileURLToPath(new URL(
  "../migrations/20260924120000_multi_video_edit_requests/migration.sql",
  import.meta.url,
)), "utf8");

describe("multi-video migration access and legacy safety", () => {
  it("keeps the new public-schema table private to the server", () => {
    expect(sql).toMatch(/ALTER TABLE "public"\."EditRequestDelivery" ENABLE ROW LEVEL SECURITY;/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."EditRequestDelivery" FROM PUBLIC;/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."EditRequestDelivery" FROM anon;/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE "public"\."EditRequestDelivery" FROM authenticated;/);
    expect(sql).not.toMatch(/CREATE POLICY|SECURITY DEFINER|REVOKE .* FROM service_role/i);
  });

  it("backfills delivered slots without repricing historical jobs", () => {
    expect(sql).toMatch(/UPDATE "EditRequest" SET "deliveredVideoCount" = 1 WHERE "deliveredAssetPath" IS NOT NULL;/);
    expect(sql).toMatch(/INSERT INTO "EditRequestDelivery"[\s\S]*FROM "EditRequest"\s+WHERE "deliveredAssetPath" IS NOT NULL;/);
    expect(sql).not.toMatch(/UPDATE\s+"(?:CreditLedgerEntry|EditorEarning)"/i);
  });

  it("keeps ordered planner slots immutable and refuses old app multi-output commits", () => {
    expect(sql).toMatch(/ADD COLUMN "plannedPostIds" JSONB/);
    expect(sql).toMatch(/ADD COLUMN "ingredientGroups" JSONB/);
    expect(sql).toMatch(/jsonb_array_length\("plannedPostIds"\) = "videoCount"/);
    expect(sql).toMatch(/NEW\."plannedPostIds" IS DISTINCT FROM OLD\."plannedPostIds"/);
    expect(sql).toMatch(/NEW\."ingredientGroups" IS DISTINCT FROM OLD\."ingredientGroups"/);
    expect(sql).toMatch(/CREATE CONSTRAINT TRIGGER "EditorEarning_multi_video_amount"[\s\S]*DEFERRABLE INITIALLY DEFERRED/);
    expect(sql).toMatch(/CREATE CONSTRAINT TRIGGER "EditRequest_multi_video_delivery_complete"[\s\S]*DEFERRABLE INITIALLY DEFERRED/);
  });
});

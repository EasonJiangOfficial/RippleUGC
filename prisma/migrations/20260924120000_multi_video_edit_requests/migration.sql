ALTER TABLE "EditRequest" ADD COLUMN "videoCount" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "EditRequest" ADD COLUMN "deliveredVideoCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EditRequest" ADD COLUMN "plannedPostIds" JSONB;
ALTER TABLE "EditRequest" ADD COLUMN "ingredientGroups" JSONB;
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_videoCount_range" CHECK ("videoCount" BETWEEN 1 AND 20);
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_deliveredVideoCount_range" CHECK ("deliveredVideoCount" BETWEEN 0 AND "videoCount");
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_plannedPostIds_shape" CHECK (
  "plannedPostIds" IS NULL OR
  (jsonb_typeof("plannedPostIds") = 'array' AND jsonb_array_length("plannedPostIds") = "videoCount")
);
ALTER TABLE "EditRequest" ADD CONSTRAINT "EditRequest_ingredientGroups_shape" CHECK (
  ("ingredientGroups" IS NULL AND "plannedPostIds" IS NULL) OR
  ("ingredientGroups" IS NOT NULL AND "plannedPostIds" IS NOT NULL AND
   jsonb_typeof("ingredientGroups") = 'array' AND
   jsonb_array_length("ingredientGroups") = "videoCount")
);
CREATE UNIQUE INDEX "EditRequest_paid_batch_source_unique"
ON "EditRequest" ("creatorUserId", "scheduledPostId")
WHERE "plannedPostIds" IS NOT NULL AND "status" <> 'CANCELLED';
ALTER TABLE "ScheduledPost" ADD COLUMN "batchEditRequestId" TEXT;
CREATE INDEX "ScheduledPost_batchEditRequestId_idx" ON "ScheduledPost"("batchEditRequestId");
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_batchEditRequestId_fkey"
FOREIGN KEY ("batchEditRequestId") REFERENCES "EditRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
UPDATE "EditRequest" SET "deliveredVideoCount" = 1 WHERE "deliveredAssetPath" IS NOT NULL;
CREATE FUNCTION "prevent_edit_request_video_count_change"() RETURNS trigger AS $$
BEGIN
  IF NEW."videoCount" IS DISTINCT FROM OLD."videoCount"
     OR NEW."plannedPostIds" IS DISTINCT FROM OLD."plannedPostIds"
     OR NEW."ingredientGroups" IS DISTINCT FROM OLD."ingredientGroups" THEN
    RAISE EXCEPTION 'EditRequest video count, planner slots, and ingredient groups are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "EditRequest_videoCount_immutable" BEFORE UPDATE ON "EditRequest"
FOR EACH ROW EXECUTE FUNCTION "prevent_edit_request_video_count_change"();
REVOKE ALL ON FUNCTION "prevent_edit_request_video_count_change"() FROM PUBLIC;

CREATE TABLE "EditRequestDelivery" (
  "id" TEXT NOT NULL,
  "editRequestId" TEXT NOT NULL,
  "index" INTEGER NOT NULL,
  "assetPath" TEXT NOT NULL,
  "deliveredAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EditRequestDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EditRequestDelivery_index_nonnegative" CHECK ("index" >= 0)
);
CREATE UNIQUE INDEX "EditRequestDelivery_editRequestId_index_key" ON "EditRequestDelivery"("editRequestId", "index");
CREATE UNIQUE INDEX "EditRequestDelivery_editRequestId_assetPath_key" ON "EditRequestDelivery"("editRequestId", "assetPath");
ALTER TABLE "EditRequestDelivery" ADD CONSTRAINT "EditRequestDelivery_editRequestId_fkey" FOREIGN KEY ("editRequestId") REFERENCES "EditRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditRequestRevision" ADD COLUMN "supersededAssetPaths" JSONB;

-- This is an internal Prisma table in Supabase's exposed public schema.
-- The table owner keeps server access; browser roles receive no grant or policy.
ALTER TABLE "public"."EditRequestDelivery" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."EditRequestDelivery" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "public"."EditRequestDelivery" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "public"."EditRequestDelivery" FROM authenticated;
  END IF;
END $$;

-- Historical delivered jobs keep their original amount and gain one addressable slot.
INSERT INTO "EditRequestDelivery" ("id", "editRequestId", "index", "assetPath", "deliveredAt")
SELECT 'legacy-' || "id", "id", 0, "deliveredAssetPath", COALESCE("deliveredAt", "updatedAt")
FROM "EditRequest"
WHERE "deliveredAssetPath" IS NOT NULL;

-- A rolling old app can still see the new row. Refuse an underpaid claim or
-- one-cut completion at commit; count-one jobs keep their historical rates.
CREATE FUNCTION "validate_multi_video_earning"() RETURNS trigger AS $$
DECLARE purchased INTEGER;
DECLARE unit_cents INTEGER;
BEGIN
  SELECT "videoCount" INTO purchased FROM "EditRequest" WHERE "id" = NEW."editRequestId";
  IF purchased > 1 THEN
    unit_cents := CASE NEW."rateVersion" WHEN 1 THEN 1500 WHEN 2 THEN 200 WHEN 3 THEN 350 ELSE NULL END;
    IF unit_cents IS NULL OR NEW."amountCents" <> unit_cents * purchased THEN
      RAISE EXCEPTION 'multi-video editor earning must cover every output';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "EditorEarning_multi_video_amount"
AFTER INSERT OR UPDATE OF "amountCents", "rateVersion", "editRequestId" ON "EditorEarning"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION "validate_multi_video_earning"();
REVOKE ALL ON FUNCTION "validate_multi_video_earning"() FROM PUBLIC;

CREATE FUNCTION "validate_multi_video_delivery"() RETURNS trigger AS $$
DECLARE slot_count INTEGER;
BEGIN
  IF NEW."videoCount" > 1 AND NEW."status" = 'DELIVERED' THEN
    SELECT count(*) INTO slot_count FROM "EditRequestDelivery" WHERE "editRequestId" = NEW."id";
    IF NEW."deliveredVideoCount" <> NEW."videoCount" OR slot_count <> NEW."videoCount" THEN
      RAISE EXCEPTION 'multi-video delivery must contain every output';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "EditRequest_multi_video_delivery_complete"
AFTER INSERT OR UPDATE OF "status", "deliveredVideoCount" ON "EditRequest"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION "validate_multi_video_delivery"();
REVOKE ALL ON FUNCTION "validate_multi_video_delivery"() FROM PUBLIC;

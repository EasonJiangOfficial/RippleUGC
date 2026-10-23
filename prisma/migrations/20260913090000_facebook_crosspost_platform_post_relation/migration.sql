ALTER TABLE "PlatformPost" ADD COLUMN "facebookCrosspostTargetId" TEXT;

CREATE UNIQUE INDEX "PlatformPost_facebookCrosspostTargetId_key"
ON "PlatformPost"("facebookCrosspostTargetId");

ALTER TABLE "PlatformPost"
ADD CONSTRAINT "PlatformPost_facebookCrosspostTargetId_fkey"
FOREIGN KEY ("facebookCrosspostTargetId") REFERENCES "PostTarget"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

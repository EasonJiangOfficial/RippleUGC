-- Add shareCount + savedCount to PlatformPost so campaign stats can
-- surface "shares" and "saved" alongside views/likes/comments. Insights
-- API (IG fetchMediaInsights, TikTok /v2/research) already returns these
-- per post — we just weren't storing them locally.
ALTER TABLE "PlatformPost" ADD COLUMN "shareCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PlatformPost" ADD COLUMN "savedCount" INTEGER NOT NULL DEFAULT 0;

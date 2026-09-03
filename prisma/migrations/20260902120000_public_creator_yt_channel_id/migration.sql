-- Additive, nullable: the permanent YouTube `UC…` channel id for a
-- PublicCreator row. See the column doc in prisma/schema.prisma — a YouTube
-- `username` is a channel TITLE, so the channel id is the only real identity
-- and is what lets lib/scrape/youtube-inspiration.ts refresh a row without
-- risking attaching one channel's videos to another's.
ALTER TABLE "PublicCreator" ADD COLUMN "ytChannelId" TEXT;

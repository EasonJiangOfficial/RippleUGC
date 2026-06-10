-- Shared feedback channel for the brand's messaging connection (Discord or
-- Slack row alike). When set, every rejection WITH a reason also posts a bot
-- message to this channel so the whole campaign community can learn from the
-- brand's feedback. Null (the default) = no community posting — existing
-- connections keep today's behaviour until the brand opts in.
-- Additive + nullable + drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "CampaignMessaging" ADD COLUMN IF NOT EXISTS "feedbackChannelId" TEXT;
ALTER TABLE "CampaignMessaging" ADD COLUMN IF NOT EXISTS "feedbackChannelName" TEXT;

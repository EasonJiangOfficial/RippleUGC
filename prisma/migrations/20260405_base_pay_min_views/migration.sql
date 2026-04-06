-- Add minimum view threshold for base pay
ALTER TABLE "Campaign" ADD COLUMN "basePayMinViews" INTEGER NOT NULL DEFAULT 0;

-- Phase 1: unified refresh orchestrator hour (nullable — legacy columns stay authoritative when null)
ALTER TABLE "SiteSettings" ADD COLUMN "refreshOrchestratorHour" INTEGER;

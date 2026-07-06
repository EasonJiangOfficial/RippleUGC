-- Add ERROR creative phase for partial publish outcomes.
-- NOTE: enum value must be committed before it can be used in UPDATE statements.
-- Backfill lives in 20260706121000_creative_phase_error_backfill.
ALTER TYPE "CreativePhase" ADD VALUE IF NOT EXISTS 'ERROR';

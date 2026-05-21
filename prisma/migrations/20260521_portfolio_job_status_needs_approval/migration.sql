-- Add the NEEDS_APPROVAL value to PortfolioJobStatus.
-- It was missing from the initial enum (the old String-column comment was
-- stale); the regenerate route writes it when a portfolio exceeds the
-- self-serve regeneration cap and needs admin review.
ALTER TYPE "PortfolioJobStatus" ADD VALUE IF NOT EXISTS 'NEEDS_APPROVAL';

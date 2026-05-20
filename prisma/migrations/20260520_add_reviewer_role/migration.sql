-- Add REVIEWER value to UserRole enum. Reviewers post via direct Meta /
-- TikTok APIs (for App Review), while USER and ADMIN both post via PFM.
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'REVIEWER';

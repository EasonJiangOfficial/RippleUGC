-- Boosted posting only: Swello partner Snapchat accounts (posted as Spotlight).
-- Alone in its own migration: Postgres cannot use a new enum value in the
-- transaction that adds it (55P04), so nothing here or in this file uses it.
ALTER TYPE "Platform" ADD VALUE IF NOT EXISTS 'SNAPCHAT';

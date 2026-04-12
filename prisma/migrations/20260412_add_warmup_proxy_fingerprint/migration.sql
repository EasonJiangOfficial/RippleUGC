-- Warmup bot anti-detection: per-account proxy + deterministic fingerprint seed
ALTER TABLE "ConnectedAccount" ADD COLUMN "proxyUrl" TEXT;
ALTER TABLE "ConnectedAccount" ADD COLUMN "fingerprintSeed" TEXT;

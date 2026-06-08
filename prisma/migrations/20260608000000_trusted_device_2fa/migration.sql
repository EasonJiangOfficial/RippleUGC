-- Email-code 2FA: trusted-device table.
--
-- A credential login is "recognized" when a TrustedDevice row exists for the
-- (userId, deviceId) carried by the signed `rc_device` cookie AND its lastIp
-- matches the request IP. Anything else triggers an emailed 6-digit code, after
-- which the device is upserted here and the cookie (re)issued.
--
-- deviceId is stored HASHED (SHA-256) — the raw value lives only in the signed
-- httpOnly cookie, never in the DB.
--
-- Drift-safe (IF NOT EXISTS guards) — environments that applied the schema
-- manually won't error. Roll-forward only.

CREATE TABLE IF NOT EXISTS "TrustedDevice" (
  "id"         TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "deviceId"   TEXT NOT NULL,
  "lastIp"     TEXT,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TrustedDevice_pkey" PRIMARY KEY ("id")
);

-- One row per (user, device); the upsert on 2FA-verify keys on this.
CREATE UNIQUE INDEX IF NOT EXISTS "TrustedDevice_userId_deviceId_key"
  ON "TrustedDevice"("userId", "deviceId");

CREATE INDEX IF NOT EXISTS "TrustedDevice_userId_idx"
  ON "TrustedDevice"("userId");

-- FK (guarded — re-running won't error). Cascade so deleting a user drops their
-- trusted devices.
DO $$ BEGIN
  ALTER TABLE "TrustedDevice"
    ADD CONSTRAINT "TrustedDevice_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- Escrow payout EMERGENCY STOP (kill switch).
--
-- Purely ADDITIVE: one new table, no changes to any existing table, no data
-- backfill. Nothing reads or writes it until an operator engages the switch.
--
-- DELIBERATELY NOT SEEDED. An absent row means NOT ENGAGED (payouts flow
-- normally) — see lib/escrow/kill-switch.ts. Seeding a `default` row here
-- would be harmless but pointless; the CLI upserts it on first engage.

-- CreateTable
CREATE TABLE "EscrowKillSwitch" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "engaged" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "engagedBy" TEXT,
    "engagedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowKillSwitch_pkey" PRIMARY KEY ("id")
);

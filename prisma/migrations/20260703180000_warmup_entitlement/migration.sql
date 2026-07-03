-- Paid VA-warmup ADD-ON entitlement (VA product, #172).
--
-- One row per org (brand/community User). The warmup product is a SEPARATE
-- Stripe subscription (its own price, STRIPE_WARMUP_PRICE_ID) on the org's
-- existing Stripe customer. This table is the org-scoped entitlement the app
-- gates on: the daily human warmup queue generates only for ACTIVE orgs, and
-- the shelved warmup bot runs only for an org that is BOTH active AND opted-in
-- (botRunEnabled) AND under the global WARMUP_FEATURE_ENABLED kill-switch.
--
-- MONEY-SAFETY: `active`, `stripeSubscriptionId`, `stripePriceId` and
-- `currentPeriodEnd` are written EXCLUSIVELY by the Stripe webhook — no
-- user-facing route sets `active`. A leader can only toggle `botRunEnabled`
-- (inert unless active), so a leader can never grant warmup without the paid
-- subscription and a VA can never grant it at all. Additive DDL only.

-- CreateTable
CREATE TABLE "WarmupEntitlement" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "botRunEnabled" BOOLEAN NOT NULL DEFAULT false,
    "stripeSubscriptionId" TEXT,
    "stripePriceId" TEXT,
    "currentPeriodEnd" TIMESTAMP(3),
    -- FRESHNESS KEY for the out-of-order activate guard (the Stripe subscription
    -- `created` timestamp). A newer sub always has a later `created`, regardless
    -- of billing interval — so a stale older-annual activate can't overwrite a
    -- live newer-monthly sub id and later trigger a spurious single-winner revoke.
    "subscriptionCreatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WarmupEntitlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WarmupEntitlement_brandId_key" ON "WarmupEntitlement"("brandId");
CREATE INDEX "WarmupEntitlement_active_idx" ON "WarmupEntitlement"("active");

-- AddForeignKey
ALTER TABLE "WarmupEntitlement" ADD CONSTRAINT "WarmupEntitlement_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS lockdown: new public tables ship locked (only the BYPASSRLS service /
-- Prisma superuser connection reads them) — matches the 2026-06-30 RLS
-- re-enable sweep (#504) and the editor_role / va_warmup_queue pattern. RLS-on
-- + zero policies = deny-all for anon + authenticated; the REVOKE is
-- defence-in-depth so the Supabase REST API cannot reach the table (this row
-- gates money — it must never be reachable by a client connection).
ALTER TABLE "WarmupEntitlement" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "WarmupEntitlement" FROM anon, authenticated;

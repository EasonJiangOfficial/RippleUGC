-- Plan credits retired (owner, 2026-10-23: "Just offer editing services for Pro
-- and Max. Don't offer any credits."). Asked what happens to the credits plans
-- already granted, the owner chose "expire". Editing is now included each
-- month up to the admin limit, and only PURCHASED credit packs pay for edits
-- over it. So every balance that holds no purchased credit is expired to 0.
--
-- DATA ONLY. No DDL, no enum change, no new column.
--
-- Read-only production counts, 2026-10-23: 117 accounts with a balance > 0,
-- 17,171 credits in total, 3,717 of them in the plan pile, 0 TOPUP ledger
-- rows, 0 FROZEN accounts, 0 open charged edit requests, 1 SiteSettings row.
-- The pre-flight queries are in docs/V2-DEPLOY-RUNBOOK.md §1.
--
-- TARGET: an ACTIVE CreditAccount with balanceCredits > 0 and either NO TOPUP
-- ledger entry (the whole balance is expired) or a plan pile > 0 (an account
-- that ever bought a pack keeps its purchased credits, balance minus
-- planBalanceCredits, and loses only the plan pile).
-- FROZEN accounts are an operator's hold and are left alone.
--
-- Per account, in this order:
--   (a) the advisory lock lib/credits/tx.ts takes, with the SAME key
--       ('credit-account:' || id) and in the SAME advisory-then-row order, so
--       this cannot deadlock with an app writer;
--   (b) the row lock, then the target test again on the locked row;
--   (c) one EXPIRY ledger entry for the expired amount: the whole balance, or
--       the plan pile on a TOPUP account (the shape expireCycleCreditsInTx
--       writes, with its default idempotency key);
--   (d) one CreditCycleEvent(EXPIRY) under the cycleKey below, which is what
--       makes expireCycleCredits({ cycleKey }) report duplicate on this account;
--   (e) balance minus the expired amount, plan pile to 0, version + 1. EXPIRY
--       feeds neither lifetime rollup (lib/credits/ledger.ts), so those stay.
--
-- IDEMPOTENT. The loop skips any account that already has the EXPIRY event for
-- this cycleKey, and an expired account has balance 0, so a second run changes
-- 0 rows. `prisma migrate deploy` sends the file as one query, which Postgres
-- runs as ONE implicit transaction, so there is no BEGIN/COMMIT.
--
-- Every CHECK holds: CreditAccount_balance_nonneg and planBalance_nonneg (0),
-- planBalance_le_balance (0 <= the rest), CreditLedgerEntry_amount_sign_by_type
-- (EXPIRY < 0, because the expired amount > 0), CreditCycleEvent_credits_nonneg.
--
-- ⚠️ THE OLD RAILWAY WORKER CAN STILL GRANT until it redeploys. Runbook §1 has
-- the post-deploy re-check. A GRANT that lands after this file is fixed with
-- expireCycleCredits under a NEW cycleKey, never by re-running this file.
DO $$
DECLARE
  ck CONSTANT TEXT := 'plan-credits-retired-2026-10-23';
  acct RECORD;
  locked RECORD;
  entry_id TEXT;
  idem TEXT;
  has_topup BOOLEAN;
  expired NUMERIC;
BEGIN
  FOR acct IN
    SELECT a."id"
      FROM "CreditAccount" a
     WHERE a."balanceCredits" > 0
       AND a."status" = 'ACTIVE'
       AND (a."planBalanceCredits" > 0
            OR NOT EXISTS (SELECT 1 FROM "CreditLedgerEntry" e
                            WHERE e."creditAccountId" = a."id" AND e."type" = 'TOPUP'))
       AND NOT EXISTS (SELECT 1 FROM "CreditCycleEvent" c
                        WHERE c."creditAccountId" = a."id" AND c."cycleKey" = ck AND c."kind" = 'EXPIRY')
     ORDER BY a."id"
  LOOP
    -- (a)
    PERFORM pg_advisory_xact_lock(hashtextextended('credit-account:' || acct."id", 0));

    -- (b)
    SELECT a."id", a."userId", a."balanceCredits", a."planBalanceCredits", a."status"
      INTO locked
      FROM "CreditAccount" a
     WHERE a."id" = acct."id"
       FOR UPDATE;
    has_topup := EXISTS (SELECT 1 FROM "CreditLedgerEntry" e
                          WHERE e."creditAccountId" = locked."id" AND e."type" = 'TOPUP');
    expired := CASE WHEN has_topup THEN locked."planBalanceCredits" ELSE locked."balanceCredits" END;
    CONTINUE WHEN locked."balanceCredits" <= 0
      OR expired <= 0
      OR locked."status" <> 'ACTIVE'
      OR EXISTS (SELECT 1 FROM "CreditCycleEvent" c
                  WHERE c."creditAccountId" = locked."id" AND c."cycleKey" = ck AND c."kind" = 'EXPIRY');

    entry_id := gen_random_uuid()::text;
    idem := 'credit-expire:' || locked."id" || ':' || ck;

    -- (c) rateVersion 3 = CREDIT_RATE_VERSION (lib/credits/rates.ts).
    INSERT INTO "CreditLedgerEntry" (
      "id", "creditAccountId", "userId", "type", "amountCredits", "balanceAfterCredits",
      "planAmountCredits", "rateVersion", "action", "unitCount", "cycleKey", "refType", "refId",
      "idempotencyKey", "memo", "createdById", "createdAt"
    ) VALUES (
      entry_id, locked."id", locked."userId", 'EXPIRY', -expired, locked."balanceCredits" - expired,
      -locked."planBalanceCredits", 3, NULL, NULL, ck, 'CYCLE', ck,
      idem, 'Plan credits retired 2026-10-23', NULL, CURRENT_TIMESTAMP
    );

    -- (d)
    INSERT INTO "CreditCycleEvent" (
      "id", "creditAccountId", "userId", "cycleKey", "kind", "creditsApplied",
      "ledgerEntryId", "idempotencyKey", "createdAt"
    ) VALUES (
      gen_random_uuid()::text, locked."id", locked."userId", ck, 'EXPIRY', expired,
      entry_id, idem, CURRENT_TIMESTAMP
    );

    -- (e)
    UPDATE "CreditAccount"
       SET "balanceCredits" = locked."balanceCredits" - expired,
           "planBalanceCredits" = 0,
           "version" = "version" + 1,
           "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = locked."id";
  END LOOP;
END $$;

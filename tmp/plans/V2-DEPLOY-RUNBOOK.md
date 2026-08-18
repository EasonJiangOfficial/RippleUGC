# V2 DEPLOY RUNBOOK — order matters, and one migration must be held back

Verified against PRODUCTION on 2026-08-10 by querying `_prisma_migrations` live.
286 rows applied; **16 migrations pending**; **exactly ONE is destructive**.

## The hazard

`package.json` build script:

    prisma generate && if [ "$VERCEL_ENV" = "production" ];
      then prisma migrate deploy && next build; else next build; fi

On a production Vercel build `prisma migrate deploy` runs **before** `next build`, and the
**OLD deployment keeps serving traffic** until the new build finishes and is promoted.

`20260808170000_delete_in_app_warmup_product` drops 4 tables, 1 enum and 3 columns —
`autoWarmup` on **ConnectedAccount** and `recordWarmup` + `warmupScheduled` on **ScheduledPost**.
Both are HOT tables the current production code selects on nearly every request.

So if that migration ships with the build, the columns vanish while the previous build is still
live and still selecting them. The window is the whole build+promote — **minutes** on this repo.
Every request touching ConnectedAccount or ScheduledPost errors for that window.

The migration's own header says "CODE FIRST, THEN THIS MIGRATION" — the build script makes that
impossible to obey unaided.

## The procedure

1. **Hold `20260808170000` out of the deploy.** Move it aside so `migrate deploy` cannot see it:

       mv prisma/migrations/20260808170000_delete_in_app_warmup_product /tmp/

2. **Deploy V2.** The other 15 pending migrations are additive and safe in either order.

3. **Confirm the new code is actually serving** — not just built. Load a page that would break
   under the old schema, or check the deployment is promoted.

4. **Re-confirm the tables are still empty.** Verified zero on 2026-08-10
   (`VaTrendAlert` 0, `WarmupTask` 0, `VaWarmupTask` 0, `WarmupEntitlement` 0) but re-check:

       SELECT (SELECT count(*) FROM "VaTrendAlert") a, (SELECT count(*) FROM "WarmupTask") b,
              (SELECT count(*) FROM "VaWarmupTask") c, (SELECT count(*) FROM "WarmupEntitlement") d;

5. **Apply it by hand, with a lock timeout.** The three DROP COLUMNs take ACCESS EXCLUSIVE on two
   hot tables; without a timeout they queue behind any long-running query and block everything
   behind them in turn.

       SET lock_timeout = '3s';   -- then retry on failure, do not wait

       npx prisma db execute --schema prisma/schema.prisma \
         --file /tmp/20260808170000_delete_in_app_warmup_product/migration.sql

   (`$executeRawUnsafe` cannot run multi-statement SQL — "cannot insert multiple commands into a
   prepared statement". Use `db execute`.)

6. **Insert the bookkeeping row** so Prisma does not try again, with a sha256 checksum of the file.

7. Move the directory back into `prisma/migrations/`.

## The other 15 (all additive, safe with the build)

20260730000000_hyper_credits · 20260730010000_editor_marketplace ·
20260731130000_publish_handoff_and_editor_payout · 20260731140000_delete_ultra_plan_tier ·
20260803090000_discord_member_provisioning · 20260803090000_user_stripe_price_amount ·
20260803120000_edit_request_auto_edit_and_planner_link · 20260803140000_publish_handoff_sheet_published ·
20260808120000_editor_job_digest_optout · 20260808120000_partner_call_onboarding_gate ·
20260808150000_edit_request_trial_subsidy · 20260809120000_v2_pricing_ladder ·
20260810120000_campaign_boosted_at · 20260811120000_editor_payout_destination_and_withdrawal_requests ·
20260812120000_editor_tax_forms

Note `20260730000000_hyper_credits` carries the `Plan` enum change that adds **LITE**. Production's
enum today is FREE|PRO|ULTRA|ADMIN|MAX — LITE does not exist until this lands.

## Also required on deploy day (owner)

- Stripe prices: LITE $49 / PRO $149 / MAX $349, plus the four credit packs ($25/$100/$300/$750).
- `HANDOFF_SHEET_*` env — the premium rail control renders nowhere without it.
- `V2_LIST_PRICING_LIVE_AT` set to launch day.
- Media bucket: all four `PublicAccessBlockConfiguration` flags are currently **false**. An
  unauthenticated GET returns 403 today, so nothing is exposed — but one policy edit re-opens it.

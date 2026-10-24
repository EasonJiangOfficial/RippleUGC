# Boosted retirement — what is left (2026-10-22)

Shipped and live: PR #1834 (d58bc5114). Vercel prod `ripple-55ce6o6p6` (www, redeployed 17:06Z with corrected price env). Railway Scheduler-Poster and Inspiration-Scraper both SUCCESS on d58bc5114 (17:14Z). Migration `20261022100000_boosted_retirement_data` applied 09:37:47Z; post-deploy queries all 0 except the documented staff test post `cmtzsm0c60001gm09bvyjkye6` (3 Swello ops "assigned" from 2026-09-13, absent from Swello's feed; fenced, never sent).

Stripe price env (Vercel prod = Config type, Railway both services) — read back 6/6:
- STRIPE_PRICE_MONTHLY=price_1Toeu3FDeEerKtlLSF8ku7cb ($69/mo), STRIPE_PRICE_YEARLY=price_1ToeuZFDeEerKtlLLiYNmqMd ($588/yr)
- STRIPE_PRICE_MAX_MONTHLY=price_1ToevoFDeEerKtlLTUBoeaNg ($99/mo), STRIPE_PRICE_MAX_YEARLY=price_1ToewVFDeEerKtlL35jJ676G ($948/yr)
- LEGACY_PRO / LEGACY_MAX = every other Pro / Max price in Stripe (9 Pro and 6 Max ids mapped in total, unchanged sets)

## Left to do
1. **DONE 2026-10-23 (#1848, hourly cron): 16:00Z run swapped all 6 (5 Pro -> $69/mo, 1 Max -> $948/yr), 0 failed; Stripe and the User rows read back on the restored prices.** Original plan, kept for the record: **Restore job (owner answer: "Lower at next renewal").** Vercel cron `/api/cron/subscription-price-restore`, daily 15:00 UTC, DRY RUN until `SUBSCRIPTION_PRICE_RESTORE_ENABLED=true`. Today's 15:00Z run failed on the then-corrupt STRIPE_PRICE_MONTHLY (fixed 17:06Z). After 2026-10-23 15:00Z: read Vercel runtime logs for `[subscription-price-restore]`. Expect DRY-RUN lines for exactly 5 Pro $149/mo (price_1U4ZLz…) and 1 Max $3,108/yr (price_1U4ZNS…), and `skip` lines for Lite/legacy. If they match: `vercel env add SUBSCRIPTION_PRICE_RESTORE_ENABLED --environment production --type config --value true --yes --scope eason-jiangs-projects --project ripple-ugc < /dev/null`, read it back by id, redeploy prod, and check the next run's swap lines. An ABORTED or NEEDS MANUAL line: stop and report.
2. **Railway security incident (owner's call).** Railway's 2026-10-21 notice recommends revoking all env vars stored in Railway. See memory `railway-security-incident-2026-10-21.md` for the secret-like names held there.
3. Optional cleanup: SWELLO_* vars on Scheduler-Poster are inert now (code is hard-off); remove them when convenient.
4. Pre-existing, not caused by this: SCHEDULED_POSTS_STRANDED (2 normal posts overdue since 10-11/12 need a human publish-or-cancel call); auto-refresh-views reports ~211 errors per run since 09-07.

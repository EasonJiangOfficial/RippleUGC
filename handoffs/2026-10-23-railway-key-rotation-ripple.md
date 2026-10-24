# Handoff: RippleUGC part of the Railway key rotation (from the UGM session)

Written 2026-10-23 by the UGM session. The owner said "dont work on ripple, another session is doing it", so the UGM session stops at RippleUGC and hands these to you.

## Why

Railway disclosed on 2026-10-21 that someone accessed its store of customer environment variables (https://blog.railway.com/p/security-disclosure-wednesday-october-21st). Railway tells every customer to rotate all env vars. Owner: "for railway I need all the api keys swapped out", scope: all projects, treated as a leak.

## What is ready (read first)

`/Users/easonjiangabc/Documents/Local Dev Projects/user-generated-motion/handoffs/2026-10-22-railway-key-rotation/`:

- `RUNBOOK.md`: every secret on Railway project `stellar-courtesy` (Scheduler-Poster, Inspiration-Scraper, Redis), where else it lives (Vercel `ripple-ugc`, `.env.local`, other Vercel projects), provider steps, hazards, revoke steps, run order.
- `rotate.sh` (owner-run, hidden prompts, never shows a value; `--dry-run` passes), `verify.sh` (read-only checks).
- Sealed/shared inventory, done by the UGM session through the Railway GraphQL API (names only): sealed `POST_FOR_ME_API_KEY` on Scheduler-Poster; shared `POST_FOR_ME_API_KEY` + `STRIPE_CONNECT_ENABLED` in stellar-courtesy.

## Owner decisions already made

1. **ENCRYPTION_KEY: A.** Owner, 2026-10-23: "for encryption key do A". That means:
   - Fix `scripts/rotate-encryption-key.ts` first. Per the runbook, it misses `EditorPayoutAccount.paypalEmailEncrypted`, `EditorWithdrawalRequest.paypalEmailEncrypted` and every `recipientFingerprint` HMAC. A swap without the fix makes payouts refuse with "Payout destination changed".
   - Then rotate. The runbook calls for a write freeze (`POSTING_PAUSED`, payouts off). A dual-key read (decrypt with the new or old key during the swap) is worth considering, to avoid the freeze.
   - Then ask brands and creators to reconnect IG, TikTok, YouTube, Drive, PayPal and Wise. Re-encrypting does not undo what was read: the database URL leaked with the key.
2. **Vercel development target: B.** Prefix every RippleUGC run with `NO_VC_DEV=1`.

## Yours (RippleUGC runs in the runbook)

- Runs A (`supabase-db`), C, D, F's `discord-rugc`, and G (`redis-sc`). B (`nextauth`) goes last, after the ENCRYPTION_KEY script fix is merged. Its gate refuses until then.
- The open items in the runbook, especially 3: the `CampaignMessaging.botAccessToken` backfill after the RippleUGC Discord bot token is rotated.

## Kept by the UGM session

Groups `contract`, `discord-ugm` and `redis-cd` (the china-dragon Redis behind Vercel `china-dragon`). These touch no RippleUGC service.

## Unrelated question from the owner, for you

"I no longer see the section for putting formats into a community discord server channel anymore where did it go". The UGM session only looked at git log: #1843 built the community inspo-channel card (Settings, `/settings?inspo=`), and #1845 changed the community bot token and the channel-load message. Nothing was investigated past that.

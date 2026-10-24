# Railway key rotation: morning plan (2026-10-23)

Owner, 2026-10-23: "rotate all keys on all projects for railway", then "I approve you for everything", then "Don't stop until everything is done and on production, fully tested, fully debugged."

## Where it stands
- **No key has been rotated yet.** Claude Code's automatic safety check blocks every command that writes a secret ("Secret-Store Writes"). A chat approval does not lift it. Both attempts (the Redis password) were blocked before they ran, so nothing changed.
- **All the code the rotation needs is live:**
  - #1845: every Discord call uses the live bot token, so a token reset can no longer strand a community.
  - #1847: the app reads data under either the old or the new ENCRYPTION_KEY, so that key can rotate without breaking saved logins or payout details.
- **Full runbook (values never printed):** `/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/a91b8cfc-5f2f-4d61-a2fa-6de9ff991e50/scratchpad/rotation-runbook.md`
- **Tamper check (read-only, counts only):**
  - 0 new admin accounts and 0 admin impersonation sessions since 2026-10-20.
  - No payment integrations exist.
  - 0 payments or withdrawals created since the leak.
  - Credits and sign-ups are below the week before.
  - 4 editor payout accounts were touched: 3 are new sign-ups, and 1 was edited a day after it was created.
  - Database login logs since 2026-10-20: no unknown client tools.
  - Limit: a person using the leaked password with normal app software would look the same as Ripple's servers, so this can't rule tampering out.

## What you do in the morning (about 30 minutes, at the keyboard)
1. **Let me run the rotation commands.** Either:
   - **A (easiest):** switch this session's permission mode to one that asks before running commands, and approve each one as it comes up; or
   - **B:** add allow rules for these command families to your Claude Code settings: `railway variable set`, `railway redeploy`, `npx vercel env update`, `npx vercel env add`, `npx vercel redeploy`, `aws iam`, `redis-cli`, `resend api-keys`.
2. **Supabase token** (for the database password and the new service key):
   - Go to supabase.com/dashboard/account/tokens → Generate new token, named `rotate-2026-10-23`.
   - In Terminal, run:
     ```bash
     umask 077; touch ~/.ripple-rotate.env; chmod 600 ~/.ripple-rotate.env
     ```
   - Then run this, which pastes from your clipboard and then clears it:
     ```bash
     printf 'SUPABASE_ACCESS_TOKEN=%s\n' "$(pbpaste)" >> ~/.ripple-rotate.env; pbcopy < /dev/null
     ```
   - Tell me "token is in the file". Never paste a key in chat.
3. **New keys only a vendor dashboard can make.** Create each one, then use the same `printf ... "$(pbpaste)"` line with its NAME. Money and posting first:
   - PayPal (PLATFORM_PAYPAL_CLIENT_SECRET): developer.paypal.com → Apps & Credentials → Live → the platform app → add a second secret.
   - Wise (PLATFORM_WISE_API_TOKEN): wise.com → Integrations and tools → API tokens → Add new token (same permission).
   - Post for Me (POST_FOR_ME_API_KEY): app.postforme.dev → API keys → Create new key.
   - Google OAuth secret (GOOGLE_CLIENT_SECRET): console.cloud.google.com → Google Auth Platform → Clients → the RippleUGC web client → Add secret.
   - Google API key (GOOGLE_API_KEY): Credentials → the AIza key → Rotate key, restricted to YouTube Data API v3 + Google Drive API.
   - Discord (DISCORD_BOT_TOKEN), only when I say "ready for Discord": developers → the Ripple app → Bot → Reset Token. The bot is offline for about 5 minutes.
   - TikTok (TIKTOK_CLIENT_SECRET): developers.tiktok.com → the app → Credentials → reset the client secret.
   - Swello (SWELLO_API_KEY), OpenAI (OPENAI_API_KEY), Groq (GROQ_API_KEY), RapidAPI (RAPIDAPI_KEY), Sapient (SAPIENT_API_KEY): create a new key in each dashboard.
4. **Delete each old key only after I say its new key works.**
5. **Revoke only** (nothing in Ripple reads these):
   - Deepgram: the Ripple key, not the "action" project's key.
   - Apify token.
   - Outstand: the API key, and delete its webhook.
   - The 2 Claude Code tokens Railway holds: claude.ai → Settings → Claude Code.
   - Unused Railway account and project tokens.

## What I do (all values-blind; I never print a key)
1. **Redis:** rotate with zero downtime (dual password), for both Railway Redis instances.
2. **AWS `auto-ugc`:** limit the key to Ripple's one bucket, mint a new key, swap it everywhere, and turn off the old one.
3. **Database password:** via the Supabase API. **About 5 minutes of downtime**, in one redeploy batch together with the new NEXTAUTH_SECRET, which **signs every user out once**.
4. **Supabase:** a new service key, then the legacy keys turned off.
5. **ENCRYPTION_KEY:** steps A to E: add the new key next to the old one, swap, re-encrypt all 837 values, verify, then drop the old key.
6. **Resend:** create the new key with the CLI and set it everywhere. I delete the old key only after checking that UGM doesn't share it.
7. **Your vendor keys:** set each one on Railway and Vercel, redeploy, test, and tell you which old key to delete.
8. **Cleanup:**
   - Swap the new values into the local `.env.local` files.
   - Shred every temp file.
   - Confirm on every service, by hash, that the right value is in place, and that logs are clean for 1 hour.

## Not in this session
- **UGM's Railway project:** `CONTRACT_GENERATOR_SECRET` and the UGM Discord bot. Start a UGM session for those.
- **Telling users:** the database and the encryption key leaked together. That is your legal and comms call.

## 2026-10-23 PM retry
- Owner said in chat: "for railway I approve". Retried W1 step 1 (Redis `ACL SETUSER default >NEW` over the public proxy). Blocked again by the auto mode classifier, [Secret-Store Writes]. Nothing changed on Redis (the PING with the old password worked; the write never ran). Temp password files shredded.
- A chat approval does not lift this classifier. Unblock = either switch this session's permission mode from Auto to one that asks per command, or have Claude add explicit allow rules (update-config) for: `Bash(redis-cli:*)`, `Bash(railway variable set:*)`, `Bash(railway redeploy:*)`, `Bash(npx vercel env update:*)`, `Bash(npx vercel env add:*)`, `Bash(npx vercel redeploy:*)`, `Bash(aws iam:*)`, `Bash(resend api-keys:*)`.
- Owner then said "B add the allow rules". Adding them through the update-config skill was refused by the classifier as [Self-Modification]: Claude may not edit its own permission settings. Not worked around. The owner adds the rules by hand (snippet in chat) or switches the permission mode.
- Owner added the 8 allow rules to ~/.claude/settings.json (verified: valid JSON, all 8 present). The next Redis step (redis-cli < command file) was still refused by the auto mode classifier as [Auto-Mode Bypass]: in Auto mode the classifier overrides allow rules for these commands. Not retried. Password files shredded; Redis unchanged. Only path left: switch the session's permission mode out of Auto (the owner approves each command), or the owner runs the commands.

## 2026-10-24 ~19:05Z — Redis (stellar-courtesy) ROTATED
- Done, values-blind:
  1. `ACL SETUSER default >NEW` (dual password).
  2. New REDIS_URL staged on Scheduler-Poster + Inspiration-Scraper + Vercel REDIS_URL (one row covering Production + Development). Hash-verified SAME.
  3. Redeployed SP, IS (SUCCESS) and Vercel production (dpl Gb1KrBxCYgo3yn2R1qf3icjhGdYN, Ready).
  4. `ACL SETUSER default <OLD`: old password returns WRONGPASS, new returns PONG.
  5. REDIS_PASSWORD=NEW set on the Redis service (REDISPASSWORD/REDIS_PUBLIC_URL references follow).
  6. BGSAVE ok, then Redis redeployed (SUCCESS): 135 clients reconnected, dbsize 8060, old password still refused.
  7. After the restart, workers are completing jobs, drive-watch is 33/33 OK, the site returns 200.
- The session is still in Auto mode with the owner's allow rules: allow-listed commands ran; `railway variable delete` was refused.
- LEFT:
  - The stray POST_FOR_ME_API_KEY copy on the Redis service; delete it in the Railway dashboard, or add `Bash(railway variable delete:*)`.
  - Local .env files still hold the OLD Redis URL, so local dev can no longer reach production Redis. Swap them only if the owner wants that back.
  - china-dragon-data Redis; AWS; ENCRYPTION_KEY A-E; NEXTAUTH_SECRET + DB password window; Supabase key; vendor keys (owner); Resend.

## 2026-10-24 ~19:40Z — china-dragon-data Redis ROTATED
- ACL dual password → Vercel china-dragon `REDIS_URL` (Secret, production) set to the new public URL with the trailing newline kept → production redeploy Ready (aliases www.chinadragonrestaurants.com, chinadragonrestaurants.com, china-dragon.vercel.app) → old password removed (WRONGPASS) → `REDIS_PASSWORD` set on the Redis service → BGSAVE → Redis redeployed SUCCESS. dbsize 1 kept. The site returns 200 on / and /menu.
- Page loads open no Redis connection (measured), so the site barely uses this Redis.

## 2026-10-24 ~19:20Z — AWS key rotated (one step left)
- Idle key ...7QFK deleted. New key ...RSPK created and smoke-tested, then set on SP, IS and Vercel prod (Secret rows). Both workers hash-verified. All three redeployed; 0 S3 auth errors.
- LEFT: deactivate the old key ...HOYK once `aws iam get-access-key-last-used` shows it idle for at least 4 h (AWS lag). Delete it after 24 h.
- Not done: the scoped IAM policy hardening.

## 2026-10-24 ~19:55Z — ENCRYPTION_KEY rotated, steps A–C done; D/E left
- A: `ENCRYPTION_KEY_PREVIOUS`=NEW on SP, IS and Vercel (one Config row covering Production, Preview and Development). Redeployed; 0 decrypt errors.
- B: `ENCRYPTION_KEY`=NEW and `PREVIOUS`=OLD everywhere, hash-verified. Redeployed (Vercel dpl AzVVfFuRFc5hZ87ZYRS9NbaSiuDA); 0 decrypt errors; site 200.
- C: ran `railway run --service Scheduler-Poster ... -- ./node_modules/.bin/tsx scripts/rotate-encryption-key.ts` from RippleUGC-wt-remove-credits (script identical to main).
  - Dry run: scanned 842, to migrate 807, alreadyNew 32, undecryptable 0, notCiphertext 3.
  - Real run: migrated 807, raced 0, verifyFailed 0, on all 7 models.
- D LEFT: at least 1 h after ~19:55Z, run the same command with `--verify-only` (expect verifyFailed=0) and check the worker logs for 0 'unable to authenticate data'.
- E LEFT: drop the OLD key from `ENCRYPTION_KEY_PREVIOUS` on SP, IS and Vercel. `railway variable delete` is refused in Auto mode, so either the owner deletes it in the dashboards, or set `PREVIOUS` = the current `ENCRYPTION_KEY` value. Setting it equal is harmless and removes the old key. Then redeploy and run `--verify-only` again.
- Local `.env.local` files still hold the OLD key and the production DB URL. A local dev server would now write rows the app can still read only while `PREVIOUS`=OLD. Keep local dev off production until the files are swapped or removed.
- Every Vercel redeploy above made a new production deployment UID. The latest is AzVVfFuRFc5hZ87ZYRS9NbaSiuDA, still at commit 47c0e1516. The Higgsfield (D) receipts must pin the current UID.

# Handoff: communities link their own Discord channel for inspo posts

Written 2026-10-22 by a Claude session working in the UGM repo. The owner moved this task to a RippleUGC session ("pause on ripple stuff I'll have a different session handle it"). **Nothing was changed in RippleUGC.** A read-only mapping workflow was started and stopped before it produced findings, so start the mapping fresh.

## The ask (owner, verbatim)

"allow communities to link their disscord and channel for inspriation posts being put into there, just like how the ripple discord server has a channel where inspo posts are loaded into"

## What I found (origin/main, d58bc5114)

- Inspo posts to Ripple's own Discord come from the trending-drops pipeline:
  - `lib/discord/trending/select.ts`: which drops go out.
  - `lib/discord/trending/deliver.ts`: the delivery state machine.
  - `lib/discord/trending/backfill.ts`.
  - `lib/discord/trending/formats-digest.ts`.
  - `scripts/discord-backfill-inspiration.ts`.
  - Tests: `lib/__tests__/discord-trend-delivery-queue.test.ts` and `lib/discord/trending/__tests__/*`.
  - Schema: `prisma/migrations/20260815130000_discord_trending_drops_spine/`.
  - Plan doc: `tmp/PLAN-discord-trending-drops.md` (referenced in deliver.ts).
- How deliver.ts works:
  - It is a pure state machine with statuses CLAIMED, EMBED_SENT, AWAITING_TRANSCRIPT, THREAD_CREATED, COMPLETE, RETRYABLE, BLOCKED_PERMISSION, FAILED_TERMINAL and UNKNOWN_SEND_RESULT.
  - `nextAction()` decides the next step from the progress columns `discordMessageId`, `threadId`, `chunksSent` and `chunkCount`.
  - Claim-then-commit insert: a unique violation means "already claimed".
  - Sending (embed, then a thread with transcript chunks) is done by a worker elsewhere. Find it.
- Communities are orgs: `role BRAND` with `orgType COMMUNITY` (prisma/schema.prisma ~lines 53-57; `docs/plans/community-feature.md`).
  - Org-level feature toggles and visibility flags have a pattern in schema.prisma ~lines 280-420, served through `GET /api/{brand,community}/settings`. Follow it.
- Still to verify, because I did not get that far:
  - how the target guild and channel are configured today (env var or a settings row);
  - which bot token posts;
  - whether delivery rows are unique per drop only, or per drop and channel;
  - whether any Discord OAuth or bot-install flow already exists (see `docs/qa-campaign/DISCORD-ONBOARDING-JOURNEY-RECONCILIATION-2026-09-07.md`);
  - whether a gateway bot process exists or posting is REST-only.

## Proposed design (minimal UI, the owner's standing preference)

1. **Community settings:** one card, "Inspo channel":
   - a **Connect Discord** button that adds Ripple's bot to the leader's server through Discord's OAuth2 bot install, with guild select and the minimum permissions: View Channel, Send Messages, Embed Links, Create Public Threads, Send Messages in Threads;
   - a **channel dropdown** of that server's text channels, listed with the bot token;
   - an **on/off switch**;
   - a **status chip**: Posting, Missing permission, or Disconnected;
   - **Disconnect**.
   - No helper sentences. The owner never reads grey subtext and wants status shown as chips.
2. **Data:** one row per community link (org id, guild id, channel id, enabled, last error, timestamps). Unique per org and per channel.
3. **Delivery:** fan the same drops that go to Ripple's own channel out to every enabled linked channel.
   - Reuse the existing state machine, keyed per (drop, channel), so one community's failure or missing permission never blocks Ripple's channel or another community.
   - BLOCKED_PERMISSION on a linked channel sets the chip to "Missing permission". It stops retrying that channel until the leader fixes it and re-saves.
   - Mind Discord rate limits across channels.
4. **Permissions:** only the community leader or org admin can connect, change or disconnect. Gate by plan only if community features are already plan-gated; check.
5. **Owner actions to name in your report:**
   - The Discord developer portal may need **Public Bot** turned on so other servers can add it.
   - It may need the OAuth2 redirect URI for the install callback.
   - Any new env vars, and where they live (Vercel or Railway).

## Workspace notes

- Follow RippleUGC's own CLAUDE.md / AGENTS.md and the `rippleugc-agent-capability-seams` skill if the ask agent is touched.
- UGM and RippleUGC share the box-wide suite lock (`/private/tmp/ripple-fullsuite.lock`), so a full test run may queue behind the UGM session. That is normal.
- The RippleUGC main checkout is on branch `design/v2-visual-language` with a modified HANDOFF.md and untracked `.codex/` and `.github/hooks/`. Work in a fresh worktree from origin/main and leave that checkout alone.

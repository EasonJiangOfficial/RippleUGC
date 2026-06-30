# TikTok `reached_active_user_cap` — the real fix (vendor/quota track)

## What's actually happening

RippleUGC posts to TikTok **through Post for Me (PFM)** on PFM's **own "Quickstart"
TikTok client**. TikTok enforces a per-client **24h active-creator cap** set at audit
time; on PFM's shared Quickstart client that cap is **shared across all of PFM's
customers**, so as RippleUGC's TikTok volume grows it exhausts the cap and every
TikTok publish fails with `reached_active_user_cap` until the rolling window resets.
This is **not** a RippleUGC bug, a connection/token expiry, or a worker problem (IG +
YouTube publish fine on the same post; the worker is healthy). **No RippleUGC code can
bypass a TikTok platform quota** — the in-app coping is done (PR #501: 5-day auto-retry,
"auto-retry scheduled" UI, give-up notice; PR for admin cap-failure visibility). The
durable fix is getting RippleUGC its **own** TikTok active-creator quota.

Only the **app owner** can request a TikTok cap increase — PFM today, or RippleUGC if we
move to our own app. There is **no PFM/TikTok API to query remaining quota**, so we can
only react to failures (hence the admin cap-failure counter).

## Three moves, escalating

| Option | Effort | What it gets us |
|---|---|---|
| **A0 — Ask PFM to raise the shared cap** | Email, no code | Quick relief *if* PFM agrees; still shared with their other customers |
| **A1 — PFM White-Label (recommended)** | PFM dashboard config + TikTok audit; **~no code** | RippleUGC's **own** TikTok client cap on PFM's rails |
| **A2 — Native `TIKTOK_DIRECT`** | Open the routing gate + env + account migration; TikTok audit | Full independence from PFM for TikTok |

Recommendation: **send A0 now** (costs nothing, may buy time), and pursue **A1** as the
durable fix (lowest code, gives us our own quota). A2 is the fallback if we ever want to
drop PFM for TikTok — the code already exists.

## A0 / A1 — Email to send Post for Me

**To:** postforme@daymoon.dev (or live chat on postforme.dev) — **From:** the account owner

> Subject: TikTok `reached_active_user_cap` on our project — raise cap or move to White-Label
>
> Hi — we publish TikTok content through your API (project: **<your PFM project id>**,
> currently a Quickstart project). Our TikTok posts are increasingly failing with
> `reached_active_user_cap`, while Instagram/YouTube on the same posts succeed — so it
> looks like we're hitting the TikTok active-creator cap on your shared Quickstart
> TikTok client.
>
> Two things:
> 1. **Short term:** can you raise the TikTok active-creator cap for our project on the
>    shared client, and tell us the current cap + reset window so we can plan posting rate?
> 2. **Durable fix:** we'd like to move to a **White-Label** project using **our own
>    audited TikTok Content Posting API client** so our own TikTok quota applies. Please
>    confirm the steps (Project → Configure → TikTok → our Client ID/Secret), whether our
>    existing connected TikTok accounts must re-auth under our app, and any pricing-tier
>    implications.
>
> Also — is there any endpoint to monitor remaining TikTok cap programmatically? Thanks!

## A1 — RippleUGC's own TikTok app (the audit work, owner-driven)

RippleUGC's own TikTok app credentials already exist (`TIKTOK_CLIENT_KEY` /
`TIKTOK_CLIENT_SECRET` are set locally). To use them as the quota holder:

1. In the **TikTok Developer portal**, take RippleUGC's app to **production** and submit
   the **Content Posting API → Direct Post audit** (unaudited apps are capped at ~5
   users/24h + private-only posting; the audit is what unlocks a real public-posting cap).
2. Once approved, in **PFM dashboard → Project → Configure → TikTok**, paste RippleUGC's
   **Client ID + Client Secret** (product = Content Posting API) to convert to White-Label.
3. **Re-auth**: existing PFM-connected TikTok accounts must reconnect under RippleUGC's
   app name (one-time). Plan a re-connect prompt.
4. **Code: none required for A1** — `lib/providers/post-for-me.ts` keeps calling
   `/v1/social-posts`. Just re-verify `mapTikTokPrivacy` (post-for-me.ts:92) maps to full
   public posting once the app is audited.

## A2 — Native `TIKTOK_DIRECT` (only if dropping PFM for TikTok)

Already fully coded (`lib/providers/tiktok-direct.ts`, `lib/posting/tiktok.ts`,
`lib/sync/tiktok-sync.ts`) but **gated to the `REVIEWER` role + unaudited**. To go live:
(1) same TikTok production + Direct-Post audit; (2) open
`resolveProviderForNewConnection()` in `lib/providers/registry.ts` so TikTok routes to
`TIKTOK_DIRECT` for normal USERs (not just reviewers); (3) relax the reviewer rejection in
`app/api/oauth/tiktok/callback/route.ts`; (4) migrate existing PFM TikTok accounts to
re-auth under the direct app.

## Owner decisions needed

- Send the A0/A1 email now? (Yes — recommended.)
- Pursue **A1 (White-Label)** vs **A2 (native)** as the durable fix? (A1 recommended.)
- Has RippleUGC's own TikTok app started TikTok's production + Direct-Post audit yet?

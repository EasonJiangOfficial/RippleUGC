# Provider abstraction

Routes IG/TikTok publishing + sync through one of three providers based on
the connected account's `provider` column:

| Provider         | Used by                              | Backing API                       |
| ---------------- | ------------------------------------ | --------------------------------- |
| `META_DIRECT`    | Admin / reviewer Instagram accounts  | Instagram API w/ Instagram Login  |
| `TIKTOK_DIRECT`  | Admin / reviewer TikTok accounts     | TikTok Content Posting API v2     |
| `POST_FOR_ME`    | Non-admin accounts (during approval) | Post for Me (postforme.dev)       |

The choice is made once at OAuth-connect time (`/api/oauth/instagram`
and `/api/oauth/tiktok` route by `canPostForUser`) and persisted on
`ConnectedAccount.provider` + `ConnectedAccount.providerAccountId`. Every
publish + sync call looks up the provider from the row, not the user's
current role.

## Activation steps (run in this order — order matters!)

1. **Apply the schema migration to prod** (adds `provider` + `providerAccountId`):

   ```bash
   npx dotenv -e .env.local -- npx prisma migrate deploy
   ```

   The migration is additive (`ALTER TABLE ADD COLUMN ... DEFAULT 'META_DIRECT'` + backfill).
   Existing rows get `META_DIRECT` (IG) or `TIKTOK_DIRECT` (TT) automatically.

2. **Set env vars in Vercel** (required only for non-admin users):

   ```
   POST_FOR_ME_API_KEY=<Bearer key from postforme.dev dashboard>
   POST_FOR_ME_API_BASE=https://api.postforme.dev   # optional
   NON_ADMIN_PROVIDER=POST_FOR_ME                   # optional, default
   ```

   Admin / reviewer flows work without these — they go through direct
   Meta/TikTok OAuth. Non-admin OAuth start will 500 with a clean
   "POST_FOR_ME_API_KEY is missing" error until the key is set.

3. **Deploy the code**:

   ```bash
   vercel --prod
   ```

   If you deploy step 3 before step 1, every ConnectedAccount query will
   error with `column "provider" does not exist` until the migration runs.

## How it routes

- `/api/oauth/instagram?campaignId=…` and `/api/oauth/tiktok?campaignId=…`
  consult `resolveProviderForNewConnection({adminRole, email, platform})`
  to pick the auth URL provider.
- Direct OAuth callbacks (`/api/oauth/instagram/callback`,
  `/api/oauth/tiktok/callback`) reject non-admin sessions as defense in
  depth and stamp the row with `provider: "META_DIRECT" | "TIKTOK_DIRECT"`.
- The Post for Me OAuth flow lives at `/api/oauth/post-for-me/callback`
  and resolves the freshly-connected social account via Post for Me's
  `/v1/social-accounts?external_id={userId}&platform={slug}` endpoint.
- `publishForAccount(account, options)` and `syncPostsForAccount(account, options)`
  dispatch to the right provider via `account.provider`. Call sites:
  - Worker `worker/index.ts` (BullMQ publish + auto-refresh sync)
  - `/api/posts/[id]/retry-target`
  - `/api/dashboard` (manual refresh)
  - `/api/campaigns/[id]/refresh-views`
  - `/api/accounts/[id]/sync`

## Per-account posting gate

`lib/providers/gate.ts` exports `gatePostingForAccounts({adminRole,
email, connectedAccountIds})` — replaces the user-level `canPostForUser`
at:

- `POST /api/posts`
- `POST /api/posts/[id]/approve`
- `PATCH /api/posts/[id]` (reschedule a FAILED post)
- `POST /api/videos/from-drive-batch`

Rule: admin/reviewer can target anything; non-admins are restricted to
accounts where `provider === "POST_FOR_ME"`.

## Provider docs reference

- Post for Me: https://www.postforme.dev/developers
  - Auth-url: `POST /v1/social-accounts/auth-url`
  - Lookup: `GET /v1/social-accounts?external_id={userId}&platform={slug}`
  - Publish: `POST /v1/social-posts`
  - Result poll: `GET /v1/social-post-results?social_post_id={id}`
  - Feed sync: `GET /v1/social-account-feeds/{sa_id}?expand=metrics`
  - Disconnect: `POST /v1/social-accounts/{sa_id}/disconnect`
- Instagram Graph (META_DIRECT): `lib/posting/instagram.ts`, `lib/sync/instagram-sync.ts`
- TikTok Content Posting (TIKTOK_DIRECT): `lib/posting/tiktok.ts`, `lib/sync/tiktok-sync.ts`

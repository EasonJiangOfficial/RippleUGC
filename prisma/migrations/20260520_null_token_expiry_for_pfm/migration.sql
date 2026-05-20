-- For POST_FOR_ME accounts, tokenExpiresAt should be null:
-- Post for Me transparently refreshes the underlying IG/TikTok access
-- token (TikTok's 24h token gets refreshed without user action). The
-- value PFM returns in `access_token_expires_at` is the raw platform
-- token's expiry, not "this connection is no longer usable" — but our
-- UI treats it as the latter and shows freshly-connected accounts as
-- expired within hours.
--
-- This is a data backfill for rows already created with the wrong value.
-- New PFM upserts (commit 53f9e9f / post_for_me_callback + sync-from-pfm)
-- now store null directly.

UPDATE "ConnectedAccount"
   SET "tokenExpiresAt" = NULL
 WHERE "provider" = 'POST_FOR_ME';

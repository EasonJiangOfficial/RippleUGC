# Encryption Key Rotation — Strategy

## Current state (single-key system)

`lib/encrypt.ts` uses a single `ENCRYPTION_KEY` env var with AES-256-GCM. Data
encrypted today:

- `PaymentIntegration.paypalClientId` / `paypalClientSecret`
- `PaymentIntegration.wiseApiToken`
- `CreatorPayoutInfo.details` (PayPal email, Wise email/link)
- `ConnectedAccount.browserCookies`
- `CampaignMessaging.botAccessToken` / `slackBotToken`
- `DriveWatchFolder.driveAccessToken` / `driveRefreshToken`

**Risk:** If `ENCRYPTION_KEY` is ever compromised or rotated, all existing
encrypted data becomes unreadable. There is no graceful migration path.

## Recommended future state (keyring)

Introduce a versioned keyring:

```ts
// lib/encrypt.ts
const keyring: Record<string, string> = {
  v1: process.env.ENCRYPTION_KEY_V1 ?? process.env.ENCRYPTION_KEY!,
  v2: process.env.ENCRYPTION_KEY_V2!,
};
const PRIMARY_KEY = "v2"; // Encrypt new data with v2; decrypt v1 or v2.

export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(PRIMARY_KEY), iv);
  // ...
  return `${PRIMARY_KEY}:${iv.toString("hex")}:${ciphertext}:${authTag}`;
}

export function decrypt(payload: string): string {
  const [kid, ivHex, ct, tagHex] = payload.split(":");
  const k = keyring[kid];
  if (!k) throw new Error(`Unknown key id: ${kid}`);
  // decrypt with keyring[kid]
}
```

### Migration steps

1. Add a new `ENCRYPTION_KEY_V2` env var
2. Deploy with both keys present and `PRIMARY_KEY = "v2"`
3. All newly-written data is v2-encrypted; old v1 data still decrypts
4. Run a background job: re-encrypt all v1 data with v2
5. Once 0 v1 rows remain, remove `ENCRYPTION_KEY_V1` env var
6. Future rotations: repeat with v3, v4, etc.

### When to implement

- Before any security incident requiring key rotation
- Before a legal/compliance audit (SOC 2, PCI-adjacent)
- NOT needed for MVP — but write it down so we don't forget

### Workaround for emergency rotation today

If the key leaks today:
1. Generate new `ENCRYPTION_KEY`
2. All users must re-enter their OAuth tokens, payment credentials, and cookies
3. No way to decrypt old data — it's lost
4. Notify all brands to re-connect PayPal/Wise + all creators to re-link social
   accounts

This is acceptable for a <100-user platform but must be fixed before scale.

## Open questions

- Should we encrypt at the column level (Postgres pgcrypto) instead of app-level?
  - Pros: transparent to app, Postgres handles rotation
  - Cons: keys live in Postgres config, not compatible with serverless per-brand
    key escrow
- Do we want per-brand keys for high-value brands (bring-your-own-key)?
  - Probably not for MVP — single keyring is simpler

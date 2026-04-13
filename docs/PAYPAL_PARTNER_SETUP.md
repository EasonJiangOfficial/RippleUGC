# PayPal Platform Partner Setup

This doc walks you through setting up PayPal OAuth for RippleUGC brand
onboarding. Without this, brands must manually paste PayPal REST API client
credentials — a huge friction point.

## Step 1: Apply for Platform Partner status

1. Go to https://developer.paypal.com/docs/platforms/get-started/
2. Click "Get Started" → fill out the Platform Partner application
3. You'll need:
   - Business info (company name, website)
   - Product description: "UGC creator platform facilitating brand → creator payouts"
   - Volume projections (low-ball is fine — "<$10K/month initially")
   - PayPal Business account email

4. PayPal review takes 1-3 weeks. Check `api@paypal.com` emails daily.

## Step 2: Once approved

PayPal sends you:
- `PAYPAL_PARTNER_CLIENT_ID` — your platform's REST app client ID
- `PAYPAL_PARTNER_CLIENT_SECRET` — the secret
- `PAYPAL_PARTNER_BN_CODE` — Build Notation code (identifies RippleUGC in API calls)
- `PAYPAL_PARTNER_ID` — your merchant ID as a platform

Set these env vars in Railway + Vercel.

## Step 3: Enable the OAuth flow

Set `NEXT_PUBLIC_PAYPAL_OAUTH_ENABLED=true` in Vercel (Next.js public env var).

Redeploy. The PaymentIntegrationsCard will now show "Connect with PayPal" button.

## Step 4: Test in sandbox first

Before flipping live:
1. Use PayPal sandbox platform creds (PAYPAL_PARTNER_* with sandbox values)
2. Keep `PAYMENT_MODE=sandbox`
3. Test: connect a sandbox brand merchant account
4. Verify: merchantId is saved, paypalPermissionsGranted=true
5. Send a $0.01 test payout to a sandbox personal recipient
6. Confirm webhook delivery + Payment status flips to CONFIRMED

## Step 5: Go live

1. Swap to live platform creds
2. Set `PAYMENT_MODE=live`
3. Existing MANUAL brands keep working (backward compat)
4. New brands get OAuth flow
5. Optionally: prompt existing MANUAL brands to "upgrade" to OAuth

## Backward compatibility

- `PaymentIntegration.paypalFlow` flag decides per-brand code path
- `MANUAL` (default) — uses brand's own client ID/secret for payouts
- `OAUTH` — uses platform creds + `PayPal-Auth-Assertion` header with brand's merchantId
- Both coexist forever; no forced migration

## Troubleshooting

- **Callback says "permissions not granted"**: brand didn't check all scope boxes on PayPal. Redirect them back to `/api/brand/integrations/paypal/oauth/start` to retry.
- **Webhook fails signature verification**: platform credentials in env don't match the webhook ID configured in PayPal dashboard. Confirm `PAYPAL_WEBHOOK_ID` env matches the webhook ID displayed in PayPal.
- **Payouts fail with PERMISSION_DENIED**: brand's granted scopes don't include PAYMENT.PAYOUTS. Re-run onboarding.

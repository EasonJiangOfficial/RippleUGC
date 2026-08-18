#!/usr/bin/env bash
# Pull ONLY the four Stripe credit-pack price IDs from Vercel production into the
# V2 worktree's .env.local, so /credits renders its pack cards locally.
#
# It deliberately does NOT copy STRIPE_SECRET_KEY. The production key is
# `sk_live`, and with it present a completed local checkout would be a REAL
# charge on a REAL card. Price IDs alone make the cards render; pressing Buy
# then fails at session creation, which is the safe direction.
set -euo pipefail

ROOT="/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC"
WORKTREE="$ROOT/.claude/worktrees/ripple-v2"
ENV_FILE="$WORKTREE/.env.local"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Pulling production env from Vercel..."
cd "$ROOT"
vercel env pull "$TMP/prod.env" --environment=production --yes >/dev/null 2>&1

WANTED=(
  STRIPE_CREDIT_PACK_REFILL_PRICE_ID
  STRIPE_CREDIT_TOPUP_PRICE_ID
  STRIPE_CREDIT_PACK_CREATOR_PRICE_ID
  STRIPE_CREDIT_PACK_STUDIO_PRICE_ID
)

cp "$ENV_FILE" "$ENV_FILE.bak.$(date +%s)"
echo "Backed up .env.local"

added=0
for key in "${WANTED[@]}"; do
  line="$(grep -m1 "^$key=" "$TMP/prod.env" || true)"
  if [ -z "$line" ]; then
    echo "  MISSING on Vercel: $key"
    continue
  fi
  # Replace an existing line, or append. Never duplicate.
  if grep -q "^$key=" "$ENV_FILE"; then
    grep -v "^$key=" "$ENV_FILE" > "$TMP/next" && mv "$TMP/next" "$ENV_FILE"
  fi
  printf '%s\n' "$line" >> "$ENV_FILE"
  echo "  set $key"
  added=$((added + 1))
done

# Belt and braces: prove the live secret key did not come along for the ride.
if grep -q "^STRIPE_SECRET_KEY=" "$ENV_FILE"; then
  echo
  echo "REFUSING TO LEAVE THIS: STRIPE_SECRET_KEY is present in the worktree env."
  echo "Remove it before running the app, or a local checkout can charge a real card."
  exit 1
fi

echo
echo "Done: $added price IDs set, no secret key copied."
echo "Restart the dev server, then open http://localhost:3000/credits"

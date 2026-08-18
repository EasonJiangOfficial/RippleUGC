#!/usr/bin/env bash
# Wrapper so the S3->CDN rewrite is a SHORT command that cannot line-wrap
# when pasted into a terminal. Run from anywhere:  bash scripts/rewrite-cdn.sh
set -euo pipefail
cd "$(dirname "$0")/.."
MEDIA_CDN_URL="https://media.rippleugc.com" \
DOTENV_CONFIG_PATH=.env.local \
  npx tsx scripts/rewrite-bare-s3-urls-to-cdn.ts "${@:---dry-run}"

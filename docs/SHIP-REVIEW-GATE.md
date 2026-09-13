# Push review gate

Current delivery status: saved locally, not installed. Successful live Grok and Claude review is unverified; provider availability and independent review must be resolved before activation.

Structured blocking findings are saved privately under the common Git directory, with provider, HEAD and base. Reports are bounded and potential credential text is redacted. The gate prints the report path and finding count, never raw provider stderr.

The repository pre-push gate runs Grok (`grok-4.6`, medium) and Claude (`opus`, medium) against the same bounded committed change packet. When both are available, both must return strict JSON with `verdict: "pass"` and an empty `findings` array. If exactly one has confirmed exhausted usage, the other must pass. If both have confirmed exhausted usage, AI review is explicitly marked SKIPPED, not approved. Typecheck and the full suite remain mandatory in all three cases. The gate never fixes code, merges, pushes or starts a background reviewer.

Quota fallback recognizes only known provider failures: Claude's error result with the weekly-limit/reset message and process exit 1, or Grok's exact `Request failed (402): Grok Build usage balance exhausted` failure with process exit 1. Generic 402/429 errors, sandbox/startup/auth/network errors, timeouts, malformed replies, findings and requests for more context still block. Quota-like words in a successful model response are never exhaustion proof. Grok's current sandbox blocker is not eligible for fallback.

Exhausted and skipped outcomes are never cached as approvals. Every retry probes an exhausted provider again; an unchanged valid approval from the other provider may be reused. The quota policy has a new cache version, so older-policy review receipts do not match.

Push one branch from its clean current HEAD. The gate fetches `origin/main` and requires that HEAD contains it. It checks HEAD, branch, cleanliness and the fetched base after each stage, then fetches again at the end to reject a main branch that moved during the run.

Review packets contain only changed tracked text files, their before/after blobs and a diff, with a hard 180,000-byte / 60-file cap. Sensitive paths, binary data, symlinks and likely credentials block submission. No truncation occurs. Split an oversized change; resolve a private file or unsupported format explicitly. Reviewers see source as untrusted data and have no repository tools. This source filter is conservative, not a general secret scanner: do not commit secrets.

Grok runs from a sterile temporary directory with the read-only OS sandbox, an empty tool allowlist, deny-all permissions, web search and subagents disabled, memory disabled, update checks disabled, and verbatim packet handling. The gate never changes provider binaries, auth, configuration, sockets, or sandbox policy. A provider startup failure remains blocking; verify the installed CLI with a bounded sterile packet before activation.

Successful reviewer receipts are local to the common Git directory and keyed by exact HEAD, base, packet, policy and installed runner/provider/test-contract hashes. A failed reviewer gets no green receipt; the other review can be reused on an unchanged retry. Typecheck and full tests always run again. Typecheck preserves inherited `NODE_OPTIONS` while appending its heap limit. Because the existing `.claude/test-gate.json` replaces `NODE_OPTIONS`, incompatible caller options (including QA preloads) block the gate rather than being discarded.

After review, the installed gate runs its focused harness and then delegates to the repository's guarded `scripts/pre-push-ripple.mjs`. That runner owns QA `tsc`, exact-receipt checking, the required full suite, and `/private/tmp/ripple-fullsuite.lock`. A busy mutex blocks this push; retry when it is free. Every child must exit zero. No skip flag is accepted.

Run `node --test scripts/__tests__/ship-review-gate.test.mjs scripts/__tests__/ship-review-providers.test.mjs` for isolated fake-process unit coverage; this does not call providers or run the app suite. These `.mjs` tests are run explicitly by the new gate after review and before typecheck; they are not assumed to be part of Vitest's app suite.

Installation is explicit: `node scripts/install-ship-review-gate.mjs`. It accepts only this repository's exact guarded Ripple QA hook file, saves a recoverable copy, and installs a digest-named snapshot under the common Git hooks directory. It changes no global Claude or Codex settings. The installed gate executes its snapshot, then the integrity-checked repository QA runner. To restore, atomically replace `pre-push` with the printed guarded-QA backup after checking its contents. Reinstalling over an unknown or already replaced hook stops for inspection.

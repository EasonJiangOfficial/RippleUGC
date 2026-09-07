# Auto-refresh investigation — September 7, 2026

Source: `36744e6a2`. The supplied private logs show a daily catch-up starting at 11:00:08 UTC, eleven caught Axios HTTP 500 account-sync failures from 11:03 to 11:20 (nine Instagram and two Facebook), then lock-held skips at 14:00. They contain no completion or worker-termination event. The diagnostic log file was empty. No user identifiers or provider response bodies are retained here.

## What the evidence means

- A provider 500 is caught inside the account loop. It increments the error count and continues; it does not itself stop the daily pass. The log excerpt does not identify the upstream hostname, so it does not prove which provider produced the error.
- `auto-refresh-views` service heartbeat records completion, not ongoing progress. A mixed pass reports `ok` when at least one post synced, even if other accounts failed; its aggregate message contains errors. Only zero-sync errors, excessive coverage truncation, or an outer failure produce `error`. `ok` does not mean every account succeeded.
- A completed pass, including a provider-error pass, consumes that UTC day's attempt by existing policy. A settings-load failure can retry the same day because no sync started. An interrupted pass has no completed heartbeat, so an hourly tick can catch up after its Redis lock expires.
- There is no persisted user/account cursor. Re-entry starts the same day's rotated order again. Provider/database idempotency protects stored rows; already visited accounts can still incur repeated read calls. This audit does not add a checkpoint system.
- The 4h15 value is a renewable Redis lease, not a hard execution timeout. Renewal happens every 85 minutes. A dead holder's lease expires 4h15 after its last acquisition or renewal; a live holder renews. The fleet-sized loop budget caps at 4h and is checked only between users.
- PFM feed requests each have a 30-second timeout, at most one retry with a wait capped at 5 seconds, and at most 40 pages. That is up to about 43m20s of HTTP/wait time per account, before database/media/matching work. A user can have multiple accounts. The loop therefore has no demonstrated hard 4h15 end-to-end bound. Do not describe the lease slack as guaranteed cancellation.

The parent separately verified a production TTL expiring around 15:15 UTC. Conditional on no later holder or intervening completed run, the next automatic 16:00 UTC tick can acquire and restart. A fresh start/progress is distinct from a completed successful pass. No manual cron, lock removal, or production mutation is part of this investigation.

## Confirmed monitoring defect and narrow correction

The cron observer previously marked missing completion stale after 3h, before the nominal 4h loop budget. It checks stale-completion before running/lock-held. The observation tolerance is now 6h: nominal 4h loop +15m lease slack +1h recovery tick +45m margin. This is a bounded monitoring allowance, not a new runtime guarantee or an indication that the service recovered. The independent legacy completion-heartbeat threshold remains 30h.

Two regressions failed before this adjustment and passed afterward: a four-hour active observation remains running, and the observation gap covers the lease plus the next hourly tick while remaining below the 30h service threshold. After the six-hour gap, a missing completion still reports stale. Five focused files / 50 tests passed; TypeScript passed. No scheduler, provider retry, entitlement, ledger or production state changed.

Production watch is performed separately through an exact reviewed Redis-host guard, reading only the two named heartbeats, the refresh lock TTL, and the refresh observation timestamps. Readback must state fresh progress separately from full completion.


## Deployment protection during the active recovery pass

The normal 16:00 UTC tick acquired the lock on September 7 and began refreshing
accounts. Read-only checks found continued sync progress through 16:13 UTC,
but the completion heartbeat was still the previous day's. Progress is not
proof of complete coverage.

At 16:11:49 UTC, the owner-authorized release temporarily disabled automatic
deployment for only the production Inspiration service. Readback confirmed
`enabled: false`, with the existing deployment still running the approved
PR #1631 SHA and producing progress after the change. Web and Scheduler
automatic deployments remain enabled. No refresh lock was removed and no
manual refresh was triggered.

Release owner must observe this pass's completion, restore the service's
original automatic deployment setting (`enabled: true`), and deploy the exact
approved release SHA. Read back the new deployment SHA and worker startup
before marking the worker release live. The private hold receipt contains
scoped restore/deploy commands. Do not leave the temporary hold enabled.

Shortening the lease alone is unsafe: the current lock helper does not cancel
its running callback after lost ownership. A permanent shorter-lease design
would need scoped cancellation across refresh boundaries first. This release
does not modify shared financial locks or claim that design is implemented.

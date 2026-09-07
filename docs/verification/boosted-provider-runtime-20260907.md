# Boosted public-provider runtime proof — September 7, 2026

Verified against main `2b9317f2f` in an isolated checkout. This is public-sample proof, not a claim that an owner's boosted account was attached or refreshed. The latest production diagnostic still found zero active PARTNER accounts.

The test calls the real `adminAttachPartnerHandle`, resolves public identities through the real provider clients, runs the actual boosted refresh worker and checks Postgres posts, view timestamps and cursor persistence. Only quota/metering Redis sinks and thumbnail storage are replaced locally. The provider requests are real; all application writes use disposable local Postgres on port 55443. No production DB writes, publishing, notifications or infrastructure changes occurred.

Nine authorized provider GETs were used, within the twelve-request limit. All returned HTTP 200: two Instagram, two TikTok, three YouTube and two Facebook. Three requests remain unused. Raw responses and keys stay outside the repository in protected files. The test logs no account names, remote IDs, captions, media URLs or credentials.

| Platform | Discovered posts | Known view metric | Unknown view metric |
| --- | ---: | ---: | ---: |
| Instagram | 12 | 5 | 7 |
| TikTok | 15 | 15 | 0 |
| YouTube | 50 | 50 | 0 |
| Facebook Page | 3 | 1 | 2 |

Known views are identified by `viewsSyncedAt`, never by treating the legacy numeric default of zero as a fetched metric. Each account stored its resume state. Reattaching the same handle kept the same account and one admin attribution row. Replaying captured responses created zero duplicate posts and zero duplicate view snapshots. Replay forbids missing-response network fallbacks.

Verification: four live-provider/real-Postgres tests passed. Four offline response-replay/real-Postgres tests passed without further network calls. Twelve existing real-Postgres fixtures passed for concurrency, failed snapshot rollback, cursor continuation, changed metrics and detach/unboost/ownership races. TypeScript passed after correcting optional-result narrowing in the new test. Initial database setup failed before provider requests because plain Postgres lacked vector; rerun used the existing pgvector Postgres 16 image.

Limitations:
- One bounded feed page per platform does not prove complete historical coverage. Cursor continuation is covered by the real-DB fixtures, not by claiming a full live crawl.
- Facebook runtime proof covers Pages. The official RapidAPI listing advertises GET `/profile/profile_id`, `/profile/posts`, profile details and reels. Its exact personal-profile parameter/response schema remains unverified; the current documentation HTTP request returned 403. No guessed profile request consumed the remaining budget.
- No thumbnail mirroring or production quota-counter write was tested. They were deliberately isolated from this provider/database proof.
- No real owner boosted account exists in the verified roster. Do not fabricate one to claim customer runtime coverage.
- The opt-in test is skipped by default. It needs explicit `LIVE_PROVIDER_PROOF=1`, approved server keys supplied through its protected local key file, and a disposable `DATABASE_URL` accepted by the existing integration guard. `PROVIDER_PROOF_REPLAY=1` permits only captured-response replay and performs no provider reads.

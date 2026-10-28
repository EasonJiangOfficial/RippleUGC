# YouTube reconnect preservation

Base: `23bba74ba0a274a07c56af5df52d54cf2090a678`. Branch: `codex/youtube-reconnect-fix`.
No production mutation, migration or account repair. Existing affected accounts need one normal reconnect after deployment.

## Invariants and callers

| Seam | Guard and proof |
| --- | --- |
| `retireSupersededAccounts` called by PFM reconcile and webhook | YouTube never enters handle cleanup: PFM and Google share canonical channel ids and the unique user/platform/channel key. Same titles with different UC ids preserve both rows, campaign links and pending targets. Three new retirement regressions; existing Instagram/API/PARTNER and history tests remain. |
| PFM reconcile and webhook credential writes | Shared `upsertPfmAccount`: ensure with empty update, then conditional whole-row PFM update excluding direct provider. Direct conversion before either write wins; fresh read prevents scheduling from a lost conversion. Off-mode rollback is unchanged. |
| Webhook OAuth identity marker and pending campaign intent | While quota/all makes direct OAuth authoritative, PFM YouTube events never write the linked marker or consume pending intent. This avoids the late-conversion race across Postgres and Redis entirely. Off and non-YouTube behavior remains. Late-conversion test mutates the provider during retirement await and proves both coordination values untouched. |
| Unscoped deal connect poll | Active direct API YouTube on requested deal completes the choice before fresh PFM shortcuts. Disconnected direct rows and direct rows on another deal do not suppress a genuine multi-channel choice. No change to explicit choice or other platforms. |
| Composer, Drive targets, deal cards | Shared browser health respects explicit server `tokenExpired` false/true; raw expiry is fallback for older payloads only. Direct access tokens can expire hourly while the server refresh grace still says healthy. Rendered composer, Drive and deal regressions cover false and true. |

## Race and failure matrix

| Question | Answer |
| --- | --- |
| Two at once | Unique canonical channel key prevents duplicate identities. Conditional provider update serializes against direct conversion at PostgreSQL write edge. Tests inject conversion before ensure/write/fresh read; repeat calls keep one fixture identity. |
| Death between steps | Ensure never modifies an existing row; thrown update leaves direct credentials/campaign untouched. New PFM insertion may survive, and retry completes it without duplication. |
| Retry after partial success | Ensure is keyed by existing unique key; guarded write is idempotent. Test replays twice. |
| Read outside transaction | Initial caller reads are optimizations, not safety guards. Provider predicate is checked on update itself. |
| Clock | Retirement no-op has no YouTube clock. Browser explicit health is authoritative even with old access expiry; missing-health fallback preserves equality-expired behavior. Server grace policy unchanged. |
| Row changed under caller | Zero guarded updates returns null: reconcile skips, webhook acknowledges before linked marker/pending intent/sync. PFM YouTube does not mutate OAuth coordination while direct rollout is active. |

PFM feed sync does not write connected-account credentials; late feed work retains the same canonical channel/history key. No provider routing or publishing policy is changed. No generic retirement transaction redesign.

## Proof

Before fix, retirement/composer regressions: 4 failed, 34 passed (exit 1). Shared write race regressions against original upsert behavior: 5 failed, 2 passed (exit 1). Poll regressions: 2 failed, 15 passed, with an unrelated PFM channel attached beside the direct channel.

After narrow fix: focused 8 files / 86 tests passed (exit 0); expanded sibling set 23 files / 258 tests passed (exit 0). Reviewer found a late-conversion OAuth marker/intent race; regression failed before the coordination fix (1 failed/4 passed). Quota/all events now skip YouTube OAuth coordination; off/non-YouTube regression coverage is retained. Sealed TypeScript exited 0 before the visual fixture was added; final gate rechecks the complete candidate.

Independent review cleared the final delta (6 scoped files / 63 tests passed). Required sealed pre-push gate exited 0: TypeScript passed; full suite 3,578 files passed / 10 skipped, 48,230 tests passed / 44 skipped; receipt `b8be97c1e033`. OAuth entry points (`app/api/oauth/youtube/route.ts` through `resolveProviderForNewConnection`, and the YouTube callback) share `youtubeConnectGoesDirect`; direct callback binds from verified OAuth state, independently of PFM Redis intent. Desktop/mobile evidence uses the dev-only `/review/harness/youtube-account-health`, real components and synthetic network data. The harness contains no account credentials or database calls.


Final visual capture paths (local): `/private/tmp/youtube-health-1440.png` and `/private/tmp/youtube-health-390.png`. Both opened and inspected: refreshable channel selectable in the composer and selected as a Drive target; failed grant has reconnect state and is absent from Drive choices. Neither viewport has horizontal overflow. Rejected initial capture because it caught the Drive mount before data hydration; final capture waits for the real target.

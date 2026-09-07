# Editor note translations — 2026-09-07

This change translates editing instructions into the editor's existing English,
Hindi, Tagalog, Urdu or Indonesian UI language. It covers marketplace previews,
original/revision notes in the job slideout, and direct-assignment revision
feedback in the editor planner. Creator/admin views and publishable captions or
scripts retain their existing text. No stored source field is changed.

## Access, cache and provider contract

- The API accepts only source kind, entity ID, original/revision field and target
  locale. It rejects arbitrary note bodies and unsupported languages.
- Every request uses `requireEditor` and the existing scoped request queue or
  assigned-editor planner projection. The queue retains its scope, ownership,
  status and history-window rules; the planner retains current creator/org
  assignments and visible editing/feedback phases. No new visibility predicate
  is invented. The same auth/source load runs again before returning any result,
  including a cache hit. Changed text or revoked access cannot return a stale
  translation. Responses are private and not cacheable by HTTP intermediaries.
- Redis caches only translated results for seven days. The key includes source
  entity/field, exact source SHA-256, target locale and translator version.
  An in-process promise and a 60-second token-owned Redis lease deduplicate
  concurrent work. The provider timeout is 12 seconds; no automatic retry.
  Missing cache/provider access falls back to the original without failing the
  page. A process dying after taking the lock delays a retry until the TTL.
- Note input is capped at 5,000 characters, output at 4,000 provider tokens.
  Request reads are limited to 120/minute/editor; new provider work to
  30/minute/editor, 200/day/editor and 2,000/day globally, failing closed when
  rate state is unavailable. Provider/model/base URL and token metering use the
  existing app conventions. The configured model override still determines
  actual cost; these are call/token bounds, not a claim of a dollar budget.
- Source detection comes from the note, including non-English → English and
  mixed/unknown cases. Notes are untrusted data in a separate user message;
  there are no tools. Quoted captions, URLs and timecodes are replaced with
  placeholders and restored exactly. Missing/duplicate placeholders or changed
  line-break counts cause safe fallback. No note/provider bodies are logged.

## Verification

The original mounted marketplace regression failed (1 failed, 24 passed): a
Hindi brief stayed untranslated in an English UI. After the change all 25 pass.
Focused tests cover all five locales, original/revision authorization, denied
and revoked access, exact originals, cache invalidation/reuse, concurrency,
provider refusal, prompt-like notes, same/mixed language, locale races and retry.

A real disposable Redis test imports two independent service instances and
proves one provider invocation, cache reuse, released lease, and a new invocation
for edited text. Provider output in this test is synthetic; no live account,
credit ledger, production data, or real note is involved.

The development-only `/review/harness/editor-note-translation` mounts the real
locale provider and translated-note component. At 1440×1000 and 390×1000,
Playwright changed language to Urdu, checked both translated original and
revision, toggled the exact original, switched light/dark, and induced failure.
Screenshots were opened. The first review rejected undersized controls and a
harness newline fixture mismatch; both were corrected before recapture. Final
controls have 44px targets, separate original direction, and no horizontal
page overflow. The harness is `notFound()` in production.

Browser HTTP translations and provider unit responses are controlled fixtures.
This does not prove live provider quality/configuration or an authenticated
production journey. No production writes, messages, or live provider calls were
made in this lane. Root owns the combined full suite, integration and deployment.

Local receipts:

- `/private/tmp/ripple-notes-translation-before.log`
- `/private/tmp/ripple-note-translation-focused-final.log`
- `/private/tmp/ripple-note-translation-real-redis.log`
- `/private/tmp/ripple-note-translation-tsc-final.log`
- `/private/tmp/ripple-note-translation-browser.log`
- `/private/tmp/ripple-note-{urdu,original,dark,failure}-{1440,390}.png`

## Bounded live provider follow-up — 12:57 UTC

A fresh, identity-checked Railway production Scheduler-Poster configuration
provided a non-masked key. The unchanged provider helper made exactly two
authorized synthetic calls to its configured effective OpenAI endpoint/model
(`api.openai.com`, `gpt-4o-mini`; no base/model override was set). Both returned
HTTP 200. English → Urdu detected `en`; Tagalog → English detected `tl`. Both
produced localized text and preserved quoted captions, timecodes and two lines.
Only usage persistence was mocked (six metering calls); no production database
write or real note was involved. Temporary service configuration was deleted.

An earlier two-call attempt used the masked value from Vercel CLI and returned
401. That was not evidence the deployed web key was invalid. The successful
follow-up proves the production worker credential/provider contract; it does
not prove the masked Vercel web credential or an authenticated web journey.

Receipts: `/private/tmp/ripple-note-provider-verified-receipt.json` and
`/private/tmp/ripple-note-provider-verified.log` (test exit 0).

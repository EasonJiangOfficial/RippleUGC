# Swello: remaining cutover work

## Contract correction — September 10, 2026 UTC

The checkpoint below is historical, not the current contract or completion list.
The owner supplied the Posts API and September 7 scheduling handoff exports;
both were read in full. The configured server key passed bounded read-only usage,
posts, all-status posts and creators requests. Do not ask for those inputs again
or retry the private artifact links below.

Those exports do not promise a 30-day idempotency window, `client_reference`
filtering or `updated_since`. The old claims below are superseded. A schedule
timeout without observed remote IDs stays unknown; nearby account/time matches
do not authorize a resend or refund. Known-ID reconciliation uses the documented
posts feed. PATCH success remains opaque and must be confirmed by supported
readback, not inferred from the DELETE example.

TikTok uses explicit consent to public posts and the account's interaction
defaults. YouTube supports public, not-made-for-kids posts and a title. Facebook
is linked Instagram crossposting, not a standalone Facebook account identity.
Provider-ignored settings must not be presented as supported per-post controls.

Metrics, YouTube payload and known-ID receipt corrections shipped in PR1664.
Manual TikTok consent shipped in PR1665 with its approved two-field migration.
This batch adds the manual YouTube input and UI path: explicit public/not-made-for-kids
confirmation and a required title for a currently verified Swello account. Category
is not configurable through Swello; native settings remain intact and native
category-bearing input is not silently converted. Consent and title are bound to
the immutable schedule snapshot, including stale-account/title refusal. Held posts
with unavailable capability keep their saved intent and cannot silently use native delivery.
Drive wiring, Facebook linkage, warning confirmation and remote changes still
require completion and verification. This manual path does not prove those flows.
All live sending/sync flags remain off. Code deployment is not a tested provider
pilot or a completed cutover.

## Historical checkpoint — superseded

Checkpoint: receipt reconciliation commit 7127d3e8f, integrated by the parent as
4c76f5555 for the next observer release. This is a code audit, not new production
verification. Mapping/import and observed-receipt reconciliation are implemented
behind flags. Publishing, credits, changes and cancellation have not switched
from the current rails.

## Three different blockers

| Category | Exact remaining item | Next action |
| --- | --- | --- |
| Credentials | No usable SWELLO_API_KEY in the last verified server inventory; authenticated provider verification has not run. | Make the key available through the agreed server secret channel; keep rollout flags off. Then perform bounded GET verification. |
| Wire evidence | Current client leaves capabilities and PATCH success as unknown; post account_id/content_id/updated_at are optional; Facebook result is opaque. The newer summary establishes features, but not their complete response fields. | Supply an accessible current OpenAPI/JSON export or sanitized request/response examples, or recover read-only shapes with the key. These are unverified fields in Ripple, not claims that Swello has not built the features. |
| Ripple implementation | No Swello branch in scheduling/enqueue, messaging approval or post mutation routes; no atomic debit+intent integration, dispatcher, full status feed, or change/cancel orchestration. | Implement and test the caller/transaction work below. Credentials alone do not finish this work or authorize a cutover. |

The settled answers are **not open questions**: 30-day idempotency, client_reference,
updated_since, mapping/capability support, and Facebook's unconfirmed crosspost
behavior. Existing typed client methods already cover creators, posts, schedule,
PATCH and cancellation using the supplied older contract.

## Exact wire evidence still needed

- Current creator-mapping POST path/body and echoed stable creator/deal identifiers.
  Ripple's current admin POST stores a verified local mapping; it does not claim
  to have written a mapping into Swello.
- Capabilities field names for supported per-platform settings, account readiness
  and Facebook linkage. Existing TikTok privacy/disclosure, YouTube privacy/kids,
  Instagram trial-reel and cover/comment selections must not disappear silently.
- Schedule replay/conflict/force-warning response examples. The 30-day rule is
  settled; the missing piece is parsing the actual outcomes safely. An HTTP4xx
  alone must not be treated as proof that no earlier remote submission exists.
- Exact-reference GET response for a lost schedule response, including empty and
  conflicting results. The implemented reconciler can confirm already-observed
  post/account/content IDs; UNKNOWN submissions with no observed IDs remain
  unresolved. This does not require inventing a new reference filter.
- PATCH success and partial DELETE/readback envelopes, and changed-post page
  fields/checkpoint boundaries. The older DELETE schema already has changed and
  unchanged arrays; their supported readback must be verified before local
  cancellation/replacement or compensation.
- Concrete Facebook crosspost result/status linkage to its Instagram account.
  facebook_linked is not a standalone Facebook account ID. Preserve unconfirmed
  Facebook; do not manufacture a fourth accepted/posted target or earnings.

## Local implementation still owed

1. Build the supported wire payload from locked source and capabilities, including
   signed final-video access, stable request/reference/key binding, and the known
   minimum two-hour lead. The current snapshot only checks a future time and is
   explicitly not dispatch authorization.
2. Add one explicit transport choice across enqueue, approval, release, retarget,
   media/caption/time changes, delete and creation/import callers. Selected Swello
   must never fall through to Sheets/PFM or double-write. Audit pending Sheets
   before any real cutover.
3. Reconcile User → Campaign → Post → mapping/account → credit lock order with
   existing post-first and editor child-first transactions. Commit the complete
   operation set and existing debit atomically, using current net-paid/refund
   lineage. Lost CAS, insufficient credits or changed source must roll back both.
4. Dispatch committed intents outside transactions. Recover crash/unknown outcomes
   with the same immutable key/reference. Refund only confirmed total refusal,
   once; do not invent partial-refund rules or refund an uncertain delivery.
5. Implement changed-post checkpointing, authoritative local status transitions,
   metrics/earnings safeguards, independent mutation revisions and confirmed
   cancellation before replacement. Observed-receipt confirmation currently does
   none of those things, even when a GET reports posted.
6. Prove actual routes with disposable DB/provider fixtures, run the serialized
   full gate and independent review, then verify an approved mapped pilot and
   exact deployed workers. No live post/cancel/flag activation happened in this
   audit.

## Current document-access result

One supported web open was attempted for each supplied URL on September 7:
[Answers](https://claude.ai/code/artifact/8ad69f8c-f584-4571-8a70-39b2d3fe4bf3),
[Scheduling](https://claude.ai/code/artifact/19c8364c-c3ba-4a90-83c6-b51ac462e563),
and [API reference](https://claude.ai/code/artifact/8d11f64b-929f-476a-9575-2a8350bcf6db).
All returned a non-retryable safe-open error; no content was recovered. This is
an access failure, not proof the documents are missing or the features unbuilt.

## Copy-paste partner request draft — not sent

Benson — the account mapping/import and observed-receipt checks are built on our
side. Please make the current API key available through our agreed secure secret
channel, and send a downloadable current OpenAPI/JSON export or sanitized
request/response examples from the Answers, Scheduling and API reference docs.
Those three Claude links cannot be read by our integration tooling.

We already have your 30-day idempotency, client_reference, updated_since and
Facebook behavior answers. We need the exact wire fields for creator mapping,
capabilities/settings, schedule replay/conflict/force responses, lost-response
reference lookup, PATCH/partial-cancel readback, changed-post pagination, and the
Instagram-to-Facebook crosspost status linkage. No need to repeat which features
are built. Please do not paste keys into this thread. We will keep publishing
cutover off while we finish the local credit/dispatch/change integration and
verify the API.

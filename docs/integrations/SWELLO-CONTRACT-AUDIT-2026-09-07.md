# Swello base-route contract audit — September 7, 2026

Audited against `f281b1a1d8e463430a05f1efd974a79abedd390e`. The owner resumed
Swello integration as a priority. This audit does not enable publishing or
authorize a production pilot.

## Existing client is not the missing base integration

`lib/swello/client.ts` already pins `https://api.swello.ai`, uses server-side
Bearer authentication, refuses redirects, bounds requests and pagination, and
never automatically retries mutations. It exposes:

- `GET /v1/creators`: validated creator/account snapshot.
- `GET /v1/capabilities`: opaque response, not interpreted as supported settings.
- `GET /v1/posts`: validated pages, including `updated_since` and
  `client_reference` filters.
- `POST /v1/schedule`: validated payload, stable `Idempotency-Key`, returned
  account/target identity checks.
- `PATCH /v1/schedule/:contentId`: documented input subset, opaque success body.
- `DELETE /v1/schedule/:contentId`: older changed/unchanged result schema, preserving
  partial cancellation rather than treating it as complete cancellation.

The missing work is wiring approved local posts into this client safely and
reconciling the actual provider outcomes. An extra generic proxy route does not
solve authorization, credits, source selection, or crash recovery.

## Contract boundary

The saved newer summary already establishes 30-day idempotency,
`client_reference`, `updated_since`, mapping/capabilities support, and unconfirmed
Facebook crossposts. Those feature questions are settled. The exact current
envelopes remain unavailable:

1. Remote mapping POST input and echoed stable identifiers (the existing Ripple
   admin mapping route writes a verified local mapping, not a remote mapping).
2. Capabilities/settings fields, including strict unsupported-setting outcomes.
3. Schedule force-confirmation, replay and conflict responses.
4. Exact-reference lookup for a lost POST response without known remote IDs,
   including empty/conflicting results. Current observed-receipt reconciliation
   requires previously observed remote content/post IDs.
5. PATCH and partial DELETE/readback evidence needed before changing local state
   or refunding/replacing an accepted target.
6. Changed-post checkpoint semantics and Facebook result linkage.

All three saved Claude artifact links were opened again through supported web
retrieval; each returned a non-retryable safe-open error. The API root was also
unreadable through that tool. Official-domain search found the marketing site,
not an API reference. These are retrieval limits, not evidence that Swello has
not built the endpoints. No authentication or provider mutation was attempted.

The next required source is an accessible current OpenAPI/JSON export or
sanitized request/response examples. The production credential-presence audit
is owned by the release coordinator. Never put the secret value in this file.

## Safe progress while wire evidence is unavailable

Continue local authorization/debit/intent and mutation-fence tests in isolated
worktrees. Keep dispatch and cutover flags off. Do not infer new fields or mark
unknown commits refused; do not silently drop unsupported creator settings.
Do not report mocked client tests as authenticated end-to-end integration.

No client schema changes were made during this audit: the current gaps cannot
be closed responsibly by inventing partner response shapes.

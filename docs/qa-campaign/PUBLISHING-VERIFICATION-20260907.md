# Publishing backlog verification — September 7, 2026

Source reviewed at e6345c656; the reconnect copy change is local in the next release. This checks these historical findings individually, not every possible publishing failure. No live post was published or deleted.

The dedicated hunt config ran 15 files / 28 tests, exit 0. Two adjacent behavioral suites ran 89 tests, exit 0. The normal gate excludes the hunt directory, so its count is not substituted for this run. Source assertions prove wiring only; they do not establish provider delivery.

| Finding | Disposition and inspected behavior | Existing regression |
|---|---|---|
| publishing-09 | Already fixed in current source. Recovery now invokes trackPublishedPost so recovered results obtain their platform row. | __tests__/qa/publishing/publishing-09-recovery-published-mints-no-platformpost.test.ts |
| publishing-11 | Already fixed in current source. Missing video is refused before the target claim transaction. | __tests__/qa/publishing/publishing-11-retry-no-video-strands-target-publishing.test.ts |
| publishing-13 | Already fixed in current source. Disconnect mutations are scoped to provider plus external user identity and notify touched users. | __tests__/qa/publishing/publishing-13-pfm-disconnect-crosses-tenants.test.ts |
| publishing-12 | Already fixed in current source. Ancient publishable recovery now notifies the creator as well as the operator. | __tests__/qa/publishing/publishing-12-stranded-post-tells-nobody.test.ts |
| publishing-10 | Already fixed in current source. Composer recognizes POSTING_PAUSED 503 with its error code as unknown-commit, not safe recreation. | __tests__/qa/publishing/publishing-10-posting-paused-status-mismatch.test.ts |
| publishing-08 | Already fixed in current source. Batch tracking receives thumbnailUrl rather than the video MP4. | __tests__/qa/publishing/publishing-08-batch-platformpost-mediaurl-is-the-video.test.ts |
| publishing-14 | Already fixed in current source. Both post and target badges use postStatusLabel. | __tests__/qa/publishing/publishing-14-post-detail-shows-raw-enum.test.ts |
| publishing-15 | Fixed locally; release pending. Remaining misleading reassurance fixed in this branch: saved work remains, while scheduled posts need a working connection. Both reconnect banners updated. | none — the defect is a judgement about copy, and an assertion on it would encode my wording rather than the rule; both file:line pairs are named instead |
| publishing-16 | Already fixed in current source. The callback is documented as a retained worker-safe injection seam with a historical tombstone; it still runs if provided. | none (a doc finding) |
| publishing-01 | Already fixed in current source. refreshAccountToken exits for aggregator-managed accounts; provider credentials remain with Post for Me. | __tests__/qa/publishing/publishing-01-worker-refreshes-pfm-managed-tokens.test.ts |
| publishing-02 | Already fixed in current source. Retry checks edit gates and editorHoldReason before claim; unfinished raw clips remain blocked. | __tests__/qa/publishing/publishing-02-retry-engine-publishes-held-post.test.ts |
| publishing-04 | Already fixed in current source. DELETE videos refuses referenced scheduled/publishing work before the cascade. | __tests__/qa/publishing/publishing-04-video-delete-cascades-scheduled-post.test.ts |
| publishing-05 | Already fixed in current source. Retry success invokes runPublishOutcomeEffects after recomputing the parent status. | __tests__/qa/publishing/publishing-05-retry-success-sends-no-correction.test.ts |
| publishing-06 | Already fixed in current source. Recovery query excludes editor holds and rechecks them before enqueue. | __tests__/qa/publishing/publishing-06-overdue-sweep-reenqueues-editor-held-posts.test.ts |
| publishing-07 | Already fixed in current source. Post deletion counts sibling references and retains shared video storage/row. | __tests__/qa/publishing/publishing-07-post-delete-destroys-sibling-posts.test.ts |

Reconnect banner checks: 35 passed. First run lacked the repository’s Node webstorage flag and failed setup; rerun with the existing flag exposed one stale assertion promising scheduled posts were unaffected. That assertion now requires the truthful saved-work and connection distinction. No auth, publication or reconnect logic changed.

Evidence: `/private/tmp/ripple-publishing-hunt-audit.log`, `/private/tmp/ripple-publishing-audit-tests.log`, `/private/tmp/ripple-reconnect-copy-tests-final2.log`.

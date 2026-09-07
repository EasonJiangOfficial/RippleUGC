# Single-video uploads and handoff notes — 2026-09-07

Fresh single-video planning now mounts one editor-footage uploader. Existing
staged legacy assets and uploads in flight keep the legacy composer path. Pool
handoff accepts a trimmed editor brief (maximum 5,000 characters) and passes it
to the existing edit-request transaction. Named-editor behavior is unchanged.

Browser testing exposed a second defect: an empty asset-list response arriving
between presign and confirmation erased the local upload row. The panel now
merges the snapshot with local rows, deduplicates confirmed asset IDs, remembers
removals, and ignores callbacks from a previous post. Failed removal restores
only that asset. Notes survive draft creation and a refused send; switching to
another post clears the previous brief. The panel send button wraps its credit
cost on narrow screens.

## Verification

- Original consolidation/notes regressions: 3 failed, 65 passed before; 68 passed
  after. Expanded coverage subsequently passed 114 tests.
- Upload race: both stale-list regressions failed before the fix. Final lifecycle
  coverage passes 8 upload tests and 6 note/send tests, including post switches,
  delayed draft creation, duplicate confirmations, removal and retry.
- Independent review reproduced a pending HAND_OFF response repainting a
  newly selected post. The reproduced test failed before the request-owner
  guard. Six new tests now cover delayed success/refusal, unmount, a new send
  still pending when the old response arrives, and valid versus unrelated
  post selection during draft creation. Three focused suites passed 14 tests.
  Actual successful charges still refresh the global balance; stale local
  post callbacks, messages and loading-state changes are suppressed.
- Nine related suites passed 160 tests before the final two additional lifecycle
  regressions; those two were included in the final 14-test run. TypeScript
  completed with exit code 0. No full suite was run in this lane.
- Actual Playwright browser interaction with the existing composer harness at
  1440×1000 and 390×1000: choose Plan → Just one, select a campaign, choose a
  real file, enter a multiline brief, upload and send. The observed client order
  was presign → list → confirm → handoff. Handoff included the exact multiline
  brief. The resulting awaiting-video card had no uploader. Screenshots were
  opened and inspected; the mobile credit label fits without clipping.

Browser HTTP/storage responses were controlled fixtures. This proves mounted
client behavior and request payloads, not a live storage upload, database write,
editor job, or credit debit. API tests verify validation and forwarding into the
existing request service; no production mutation or new real-database financial
test was performed. Existing request transaction and entitlement guards remain
in place. Independent review and the combined release gate are separate steps.

Local evidence (not committed binary artifacts):

- `/private/tmp/ripple-single-upload-final-focused.log`
- `/private/tmp/ripple-upload-lifecycle-final.log`
- `/private/tmp/ripple-single-upload-tsc.log`
- `/private/tmp/ripple-single-upload-browser-final.log`
- `/private/tmp/ripple-upload-ready-1440.png`
- `/private/tmp/ripple-upload-sent-1440.png`
- `/private/tmp/ripple-upload-ready-390.png`
- `/private/tmp/ripple-upload-sent-390.png`

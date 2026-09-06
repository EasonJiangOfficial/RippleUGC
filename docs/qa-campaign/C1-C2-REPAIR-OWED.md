# C1 and C2 landed but did NOT pass verification — repair owed

Both clusters are committed on `v2/qa`. Both verifier lenses returned `pass: false`.
Source: workflow `wf_6c71b935-750`, result at
`/private/tmp/claude-501/.../tasks/wkcaxxetx.output` (`.result.c2` / `.result.c1`).

- C2 = `4bdb32e03` (8 files, +694/-9)
- C1 = `d34e20bde` (15 files, +1059/-102)

Regression signal is clean for C2: the base-vs-head failing-FILE set difference was EMPTY
both ways, failing tests unchanged at 381, +19 passing (the new regression tests).
So these are NOT regressions — they are gaps the fix did not close.

## SERIOUS, still open (7)

### C2-R1 — silent fail-open on the money guard  (worst of the set)
`app/api/posts/[id]/route.ts:1286,:1288,:1290`. `staffSheetAnswerForPost` returns
`{answered:false, known:false}` from three branches with NO log and NO alert.
`getHandoffAccessToken` and `fetchHandoffSheetRows` RETURN result objects — they do not
throw — so the `catch` at :1301 never sees them. A Google token failure therefore reads
as "staff did not post", and a post that IS live gets cancelled and refunded.
Observed in a real hunt run this session: `TRANSIENT Google token request failed:
TypeError: fetch failed` arriving as `{ok:false}`.

### C2-R2 — boosted-rail-03 / boosted-writeback-06 not closed for their own repro
The fix lifts the freeze only once `now - scheduledAt > 24 h`. bw-06's dossier repro is a
post **7 h** past its slot. That band is still frozen forever.

### C2-R3 — the creator is still told a false sentence about time
In the whole band past the slot, on BOTH surfaces. Neither string was touched.
Probed at HEAD at 23 h past the slot.

### C1-R1 — boosted-writeback-05 starves again at 500 answered rows
`lib/sheets/handoff-writeback.ts:557-576`. `answeredIds` is built from every sheet row
with a non-empty `post_link`, oldest first, then `.slice(0, 500)`. A settled row keeps its
`post_link` forever — nothing clears it, nothing deletes the row, `retractLiveRows` skips
answered rows — so the window fills permanently and newer rows are never looked at.

### C1-R2 / C1-R3 — bw-04's status filter drops the incident its own comment promises
`lib/sheets/handoff-writeback.ts:474`. The filter makes the answered-row pass UNREACHABLE,
and the sweep auto-resolves the incident on the way out.

### C1-R4 — crash re-entry writes a self-contradicting creator-visible Activity Log line
`lib/sheets/handoff-writeback.ts:857-859`, and it names the wrong time.

## MINOR worth one line
The C2 proof artifact `app/api/posts/[id]/__tests__/boosted-staff-answered-gate.test.ts`
holds 3 raw NUL bytes, so git renders it as `Bin 0 -> 18876 bytes` and the diff cannot be
reviewed.

⛔ The verifier called this SERIOUS and implied the fixture was corrupt. IT IS NOT.
Production's own `handoffSheetRowKey` (`lib/sheets/handoff-writer.ts:533`) returns
`` `${postId}\u0000${truncateToMinuteIso(scheduledAt)}` `` — a NUL separator IS the real
key format, so the test mirrors production correctly. The fix is hygiene only: build the
key through the exported helper, or spell it `\u0000` in source, so the diff renders as
text.

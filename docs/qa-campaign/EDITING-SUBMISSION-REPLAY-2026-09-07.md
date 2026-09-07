# Editing submission replay — 2026-09-07

Local implementation and verification; production release remains the integrator’s task.

A lost successful response could make the same keyed POST fail its new-job credit or trial gate and delete the already attached source. The route now recovers an existing live, owner-scoped key before those gates. Stable reference/campaign/planner/toggle identity must match. Already attached subsets are receipts too; additional clips still require the original fresh eligibility and S3 verification. Finished keys remain a 409, never a new success.

Creation, duplicate append and refusal cleanup share the creator subsidy advisory lock. Cleanup excludes all committed asset references. The HTTP path rechecks the ten-at-most verified object metadata records after that lock and before debit/append, preventing a stale pre-lock HEAD from committing an object removed by a competing refusal. Unknown HEAD failures keep the upload and spend nothing. Both locked HEAD and DELETE pass a four-second AbortSignal through the AWS SDK, started before lock acquisition; creation has its existing ten-second transaction budget and cleanup has twenty seconds. Other intake callers retain their existing APIs and behavior; this proof does not claim every unrelated storage writer uses this lock.

Verification:

- Original final-credit route regression: 1 failed / 33 passed before, 34 passed after.
- Actual local PostgreSQL route regression: baseline 6 failed / 1 passed; final expanded suite 10 passed. Covers final credits, fifth trial edit, changed identity, foreign owner, eligible and denied appended clips, concurrent committed source protection, unknown HEAD retry, terminal requests, and Lite history versus new material.
- Independent verifier: 5 tests passed. Two reproduced failures were cleanup winning after the first HEAD, and replaying an original subset after a legitimate append. Three additional cases used real local MinIO bytes, real routes and PostgreSQL.
- Six focused unit files: 69 passed, including actual AWS SDK requests against a controlled loopback blackhole. HEAD and DELETE both received and honored cancellation.
- TypeScript passed. No full suite was run by this agent. An expanded marketplace suite produced 11 existing editor-claim failures under the sealed environment; the same 11 failures reproduced on unchanged baseline source. They are not counted as passing proof.
- Initial fixture teardown used the wrong Prisma relation name; it was fixed and the eight exact task fixtures from that failed run were removed from the disposable database. Final tests clean their own rows/objects. No production data or storage was changed.

Real database proofs live under the existing dedicated `__tests__/qa/editing-intake` runner, retain exact local database/storage guards, and run serially. The default unit gate does not collect the dedicated QA directory by existing repository policy.

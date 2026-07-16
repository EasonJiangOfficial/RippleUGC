The fix round is not shippable. I reviewed the full 80-file feature and 26-file fix round using the security-review checklist for authorization-before-read, tenant binding, retry-safe side effects, and lock ordering.

## Prior finding status

| # | Status | Verification |
|---|---|---|
| 1 | **REGRESSED** | Removal is now transactional and locks opportunities in sorted order, but its retry callback mutates an outer notification array and the new per-row update is unconditional. See [remove-creator.ts:115](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:115>), [remove-creator.ts:246](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:246>), and [remove-creator.ts:273](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:273>). |
| 2 | **NOT-CLOSED** | Null/missing membership is checked, but by a non-locking read after the opportunity lock, leaving a real remove/re-accept race. Existing accepted tombstones also still count toward slots. See [decision route:108](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:108>) and [decision route:160](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:160>). |
| 3 | **CLOSED** | The mine select uses `MEMBER_OPPORTUNITY_SELECT`, and mapping delegates to the single member boundary at [application-dto.ts:73](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/application-dto.ts:73>) and [application-dto.ts:96](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/application-dto.ts:96>). |
| 4 | **CLOSED** | Foreign applications 404 before reversal consumption, and the key is community-namespaced at [decision route:87](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:87>) and [rate-limits.ts:88](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/rate-limits.ts:88>). A same-tenant TOCTOU remains as LOW finding 8. |
| 5 | **CLOSED** | `safeExternalHttpUrl` accepts only absolute HTTP(S), and both mappers use it at [dto.ts:43](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/dto.ts:43>), [dto.ts:150](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/dto.ts:150>), and [dto.ts:243](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/dto.ts:243>). |
| 6 | **CLOSED** | The database row must now have both `role === "BRAND"` and `orgType === "COMMUNITY"` at [auth.ts:84](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/auth.ts:84>) and [auth.ts:97](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/auth.ts:97>). |
| 7 | **CLOSED** | Every transition to `OPEN` checks the combined-patch effective deadline at [state-machine.ts:62](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/state-machine.ts:62>). The error aborts before the post-commit fan-out at [detail route:110](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/route.ts:110>). |
| 8 | **NOT-CLOSED** | The lock test explicitly remains helper-level and defers real serialization at [lock-order.test.ts:4](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/__tests__/lock-order.test.ts:4>). Route tests do not assert the complete lock-before-mutation sequence for every writer. |
| 9 | **NOT-CLOSED** | Some new route tests are materially stronger, but several critical SQL/Prisma fakes still return by table or ignore `where`. See [apply.test.ts:19](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/opportunities/[id]/applications/__tests__/apply.test.ts:19>) and [leader route test:41](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/__tests__/route.test.ts:41>). |

The new community `User FOR SHARE` lock is acquired first at [remove-creator.ts:129](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:129>). I found no concrete path that first locks campaign/account/payout/edit/warmup rows and then locks that same community `User`, so I do not report a new deadlock from that lock itself. It does extend exclusive-`User` blocking across a large transaction.

## Findings

1. **HIGH — Accept and roster removal still permit an accepted non-member**

   **What/why:** The accept path locks `User → opportunity`, then performs a plain membership read. Removal deletes the membership, later performs an unlocked status-filtered application read, and only locks opportunities returned by that read.

   A valid interleaving is:

   1. Accept locks the opportunity and reads a `DECLINED` application.
   2. Removal deletes the membership but has not committed.
   3. Accept’s ordinary SELECT sees the old committed membership row.
   4. Accept changes the application to `ACCEPTED`.
   5. Removal’s READ COMMITTED query still sees the old `DECLINED` application, so it selects no affected opportunity.
   6. Both commit: membership absent, application accepted, slot consumed.

   The relevant operations are [remove-creator.ts:138](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:138>), [remove-creator.ts:246](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:246>), and [decision route:160](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:160>).

   **Recommended change:** Pre-read the community-scoped application only to identify its applicant, then inside the authoritative transaction acquire `community User → applicant BrandMembership FOR UPDATE → opportunity FOR UPDATE`, rebind the application, and decide. Do not merely change the current post-opportunity membership SELECT to `FOR UPDATE`; that would create an opportunity↔membership inversion against removal.

2. **HIGH — Existing accepted tombstones and stale non-members permanently consume slots**

   **What/why:** Slot counting only checks `{ opportunityId, status: "ACCEPTED" }` at [lock-order.ts:123](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/lock-order.ts:123>). Applicant deletion preserves the application and sets `applicantId` to null at [schema.prisma:4820](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/prisma/schema.prisma:4820>); the live account-deletion path performs that deletion at [user-delete.ts:238](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/user-delete.ts:238>). An already-accepted tombstone therefore continues filling a slot. Same-state `ACCEPTED` also returns before the membership guard at [decision route:141](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:141>).

   **Recommended change:** Define accepted-slot truth as `ACCEPTED + applicantId non-null + live BrandMembership in the same community`. Also force-decline affected accepted applications during account deletion, under the canonical locks, and repair existing accepted tombstone/stale-member rows.

3. **HIGH — Panel CV-1/CJ-7 impersonation binding is only partially closed**

   **What/why:** `resolveActingUserId` now exposes the impersonation’s `leaderId`, but reconciliation is duplicated only in the new Opportunities guard and SSR page. The main members-view API ignores it, reads community branding before authorization, and accepts membership belonging to the impersonated shared creator at [members-view route:70](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/members-view/route.ts:70>), [members-view route:76](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/members-view/route.ts:76>), and [members-view route:128](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/members-view/route.ts:128>).

   The shared course/roadmap guard has the same omission at [member-access.ts:21](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/member-access.ts:21>) and [member-access.ts:32](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/member-access.ts:32>). A leader of A impersonating creator M, where M is also a member of B, can directly read B’s roster/dashboard/course/roadmap APIs. The existing members-view test positively expects this unbound behavior at [route.test.ts:318](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/members-view/__tests__/route.test.ts:318>).

   **Recommended change:** Centralize impersonation-to-community reconciliation in one mandatory community-member guard and migrate members-view, course, roadmap, lesson play/progress, and Opportunities to it. Reject mismatched `leaderId` before any target-community query.

4. **MED — Retry attempts leak rolled-back forced-decline notifications**

   **What/why:** `forcedDeclines` is allocated outside `withOpportunityTxRetry`, appended inside each attempt, and dispatched after eventual success at [remove-creator.ts:115](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:115>), [remove-creator.ts:121](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:121>), [remove-creator.ts:283](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:283>), and [remove-creator.ts:303](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:303>). An update result is not “committed” until transaction completion; a P2034/40001/40P01 after the callback returns leaves descriptors from the rolled-back attempt in the array.

   **Recommended change:** Allocate descriptors per attempt and return `{ result, forcedDeclines }` from the transaction. Dispatch only the descriptor list returned by the successfully committed retry attempt.

5. **MED — Concurrent decline causes a redundant version bump and forced-decline notification**

   **What/why:** Yes: the CJ-1 regression identified in the prompt is real. Removal selects `PENDING/ACCEPTED` applications before locking their opportunities, then performs `update({ where: { id } })` without rechecking status at [remove-creator.ts:246](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:246>) and [remove-creator.ts:273](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/remove-creator.ts:273>). A leader can decline between those operations. Removal then performs `DECLINED → DECLINED`, increments `decisionVersion`, and sends another forced-decline notification. Final status is correct, but transition/version/notification semantics are not.

   **Recommended change:** After each opportunity lock, re-read the bound application and update only if its current status is `PENDING` or `ACCEPTED`. Prefer a scoped conditional `UPDATE … RETURNING decisionVersion`; notify only when it returns a transitioned row.

6. **MED — Lock-order verification still cannot catch writer-level ordering regressions**

   **What/why:** The central helper structurally has the correct `User → membership → opportunity` order, but its test is explicitly a table-name spy with real two-connection testing deferred. Removal tests assert sorted opportunity IDs but not the complete relative ordering of membership deletion, other table writes, opportunity locks, and application mutations at [remove-creator.test.ts:438](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/__tests__/remove-creator.test.ts:438>). The surviving accept/removal race demonstrates the coverage gap.

   **Recommended change:** Add route/writer-level sequence assertions and real PostgreSQL two-connection barrier tests. Keep a writer inventory test so adding a new mutation without the lock helper fails review automatically.

7. **MED — Predicate-sensitive fake conversion is incomplete**

   **What/why:** The new mine, referral, queue, and decision tests generally assert useful predicates and side effects. However:

   - The lock-order fake ignores all bound values and returns by table at [lock-order.test.ts:35](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/lib/community/opportunities/__tests__/lock-order.test.ts:35>).
   - The apply-route lock fake does the same at [apply.test.ts:19](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/[communityId]/opportunities/[id]/applications/__tests__/apply.test.ts:19>).
   - Leader GET `findMany` and `groupBy` ignore `where` completely at [leader route test:41](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/__tests__/route.test.ts:41>).

   Dropping tenant predicates from those production queries can therefore remain green.

   **Recommended change:** Make every fake fail closed unless all required bound values are present and correct. Add mutation tests that deliberately omit each of `communityId`, `memberId`, `opportunityId`, and `applicantId` and prove the seeded row misses.

8. **LOW — Reversal ownership precheck retains a same-tenant TOCTOU token loss**

   **What/why:** Ownership is checked outside the transaction, then the reversal token is consumed, then ownership is rebound authoritatively inside the transaction at [decision route:87](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:87>), [decision route:95](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:95>), and [decision route:126](</Users/easonjiang/Downloads/Dev Projects Local/worktrees/community-features/app/api/community/opportunities/[id]/applications/[appId]/route.ts:126>). If the application disappears between those reads, the route spends one reversal token and then 404s. The key is tenant-namespaced, so this is no longer cross-tenant exhaustion or an authorization bypass.

   **Recommended change:** Use a reservable/refundable limiter token, or refund the token when the authoritative bind returns `not_found`.

## Proposed tests

1. Real PostgreSQL barrier test for the exact `DECLINED → ACCEPTED` versus membership-removal interleaving; assert no committed state has `ACCEPTED` plus absent membership.
2. Concurrent leader decline versus removal; assert one transition, one version increment, and one notification.
3. Inject P2034 after the first transaction callback has produced descriptors; assert only the successful retry’s descriptors are dispatched.
4. Accept an application, delete the applicant through `deleteUserPreservingFinancials`, then verify the tombstone does not count toward slots and another valid member can be accepted.
5. Leader A impersonates shared member M and directly calls B’s members-view, course, roadmap, lesson, and Opportunities APIs; every call must 404 before any B query.
6. Mutation-test every lock and tenant predicate by deleting one bound value from production code; each corresponding test must turn red.
7. Two-connection deadlock/serialization tests for removal versus accept, apply, settings-disable, and account deletion.
8. Delete the application between reversal precheck and authoritative bind; verify the chosen token-refund/reservation behavior.

Validation: `tsc --noEmit --incremental false` passed, and `git diff --check c5cd3b32...HEAD` passed. The 15 targeted Vitest suites could not start because the read-only sandbox denied Vite temp-directory creation (`EPERM`); zero tests executed.

COMMUNITY-REVIEW: REVISE
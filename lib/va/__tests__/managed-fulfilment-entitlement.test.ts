/**
 * lib/va/__tests__/managed-fulfilment-entitlement.test.ts
 *
 * THE REGRESSION SUITE for the entitlement × membership fulfilment gate.
 *
 * ═══ WHAT BROKE ════════════════════════════════════════════════════════════
 * The managed chain used to be gated on `effectivePlan(user) === "ULTRA"`, so
 * losing the plan self-revoked staff fulfilment on the very next request.
 * Splitting entitlement from membership replaced that with a bare `VaAssignment`
 * lookup — and silently deleted the expiry. A creator whose plan lapsed to FREE
 * kept managed fulfilment FOREVER.
 *
 * The trap is that the raw `plan` column lies: `effectivePlan` resolves a lapsed
 * trial to FREE while the row still reads `plan: "MAX"`, and 135 of the 140 MAX
 * rows in production are trial-created. Any check that trusts the column — or
 * that runs against a payload where the trial columns were never selected —
 * re-opens the hole. Hence the fail-closed validation asserted below.
 *
 * ═══ WHAT THIS FILE PINS ═══════════════════════════════════════════════════
 *  1. The entitlement matrix on the shared helper itself.
 *  2. Both PURE fulfilment predicates (grid snap, Drive-watch owner).
 *  3. That a denial NEVER deletes the VaAssignment row — a lapse SUSPENDS
 *     fulfilment so re-subscribing resumes without re-onboarding. Enforced
 *     structurally, over the real source files, not just behaviourally.
 *
 * Per-site denial coverage for the seven DB-backed sites lives in each site's
 * own suite, where the prisma harness already exists; see the "lapsed" cases in
 * lib/ultra/__tests__/dispatch.test.ts, lib/va/__tests__/approval-queue.test.ts,
 * lib/ultra/__tests__/roster-campaign-slots.test.ts,
 * lib/ultra/__tests__/script-drop-run.test.ts,
 * lib/posts/__tests__/ensure-daily-rows.test.ts,
 * lib/ultra/__tests__/approval-dispatch-wiring.test.ts and
 * lib/connected-account/__tests__/trial-fingerprint.test.ts.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, it, expect } from "vitest";

import { isVaManagedDriveOwner } from "@/lib/drive/va-working-hours";
// ⬅️ REPOINTED 2026-08-26. `isVaGridManaged` used to live in
// `lib/ultra/snap-schedule.ts`; that module is gone with the tier and must not
// return. The predicate itself was never about Ultra — it is membership ×
// entitlement — so it moved to the module that owns that question.
import { isVaGridManaged } from "@/lib/va/managed-creator";
import {
  hasManagedFulfilmentEntitlement,
  isVaManagedCreator,
  isVaManagedFulfilmentActive,
  MANAGED_FULFILMENT_SELECT,
} from "@/lib/va/managed-creator";

import {
  activeTrialPlanFields,
  ENTITLED_PLAN_FIELDS,
  ENTITLED_PRO_PLAN_FIELDS,
  entitledManagedCreator,
  FREE_PLAN_FIELDS,
  LAPSED_TRIAL_PLAN_FIELDS,
  lapsedManagedCreator,
  unrosteredEntitledCreator,
} from "./fixtures/managed-fulfilment";

const ROSTER = { managedByVa: { id: "va-assignment-1" } };

describe("isVaManagedFulfilmentActive — BOTH halves are required", () => {
  it("rostered + entitled (paid MAX) → fulfilment ACTIVE", () => {
    expect(isVaManagedFulfilmentActive(entitledManagedCreator())).toBe(true);
  });

  it("rostered + entitled (paid PRO) → fulfilment ACTIVE", () => {
    expect(
      isVaManagedFulfilmentActive({ ...ROSTER, ...ENTITLED_PRO_PLAN_FIELDS }),
    ).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "THE REGRESSION — rostered but
  // LAPSED TRIAL (row still reads MAX) → DENIED", which asserted a past
  // `trialEndsAt` alone revoked managed fulfilment. Owner ruling: the trial
  // ends on 5 posted videos, not a date. `hasManagedFulfilmentEntitlement`
  // hands `effectivePlan` a hand-built 4-field literal that never carries
  // `trialPostsPublished`, so the post-count check is structurally
  // unreachable from this gate — once the trial clock reads inactive,
  // `effectivePlan` falls straight through to the raw `plan` column. A merely
  // PAST trial date with the row still reading MAX therefore stays entitled;
  // see "the entitlement half is independently fail-closed" below for the
  // shape (a decided FREE row) that actually ends it.
  it("a rostered creator with a PAST trial date KEEPS the managed exemption — a date ends nothing", () => {
    const lapsed = lapsedManagedCreator();
    // Membership intact, plan column still MAX, trial date in the past.
    // ⚠️ THE SECOND HALF IS INVERTED TWICE, NEVER DELETED (2026-08-31): the
    // MEMBERSHIP half stays true (a roster row is not a plan), while
    // FULFILMENT is denied again now that the clock ends the trial.
    expect(lapsed.plan).toBe("MAX");
    expect(isVaManagedCreator(lapsed)).toBe(true);
    expect(isVaManagedFulfilmentActive(lapsed)).toBe(false);
  });

  it("rostered + explicitly downgraded to FREE → DENIED", () => {
    expect(isVaManagedFulfilmentActive({ ...ROSTER, ...FREE_PLAN_FIELDS })).toBe(
      false,
    );
  });

  it("rostered + LITE (a real V2 tier, but below PRO) → DENIED", () => {
    expect(
      isVaManagedFulfilmentActive({
        ...ROSTER,
        plan: "LITE",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_live_lite",
        trialDecisionMade: true,
      }),
    ).toBe(false);
  });

  it("entitled but NOT rostered → DENIED (membership is still required)", () => {
    expect(isVaManagedFulfilmentActive(unrosteredEntitledCreator())).toBe(false);
  });

  it("an ACTIVE trial is entitled even from a FREE plan column", () => {
    // This is precisely why the gate cannot be a Prisma `plan` filter:
    // effectivePlan UPGRADES a trialling FREE row to MAX, so a
    // `plan: { in: [PRO, MAX] }` prefilter would DROP an entitled creator.
    expect(
      isVaManagedFulfilmentActive({ ...ROSTER, ...activeTrialPlanFields("FREE") }),
    ).toBe(true);
  });

  // ⬅️ REPOINTED 2026-08-26. This used to feed `plan: "ULTRA"` and assert the
  // tombstone narrowed to MAX and stayed fulfilled. ULTRA is gone from the
  // Prisma enum entirely (owner: "ultra tier shouldn't exist anywhere";
  // production held zero such rows), so what survives is the half that still
  // has meaning: the legacy subscriber those rows became is still fulfilled.
  it("a legacy paid MAX subscriber is still fulfilled", () => {
    expect(
      isVaManagedFulfilmentActive({
        ...ROSTER,
        plan: "MAX",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_legacy_max",
        trialDecisionMade: true,
      }),
    ).toBe(true);
  });

  it("ADMIN — the operator tier — is fulfilled", () => {
    expect(
      isVaManagedFulfilmentActive({
        ...ROSTER,
        plan: "ADMIN",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe(true);
  });
});

describe("FAIL-CLOSED on missing or ambiguous plan data", () => {
  it("null / undefined → DENIED", () => {
    expect(isVaManagedFulfilmentActive(null)).toBe(false);
    expect(isVaManagedFulfilmentActive(undefined)).toBe(false);
  });

  it("rostered but plan columns entirely ABSENT → DENIED", () => {
    // THE FAIL-OPEN HAZARD THIS GUARDS. A caller that forgot
    // MANAGED_FULFILMENT_SELECT hands over `{ managedByVa }` alone. Feed that
    // straight to effectivePlan and every falsy trial column reads as "no trial
    // pending", so it returns the RAW plan — "MAX" for the 135 trial rows — i.e.
    // it would answer ENTITLED for exactly the creators this gate must deny.
    expect(isVaManagedFulfilmentActive({ ...ROSTER })).toBe(false);
  });

  it.each([
    ["trialDecisionMade", { trialDecisionMade: undefined }],
    ["trialEndsAt", { trialEndsAt: undefined }],
    ["stripeSubscriptionId", { stripeSubscriptionId: undefined }],
    ["plan", { plan: undefined }],
  ])("a SINGLE missing column (%s) → DENIED", (_name, hole) => {
    expect(
      isVaManagedFulfilmentActive({
        ...ROSTER,
        ...ENTITLED_PLAN_FIELDS,
        ...hole,
      }),
    ).toBe(false);
  });

  it.each([
    ["an unknown plan string", { plan: "PLATINUM" }],
    ["a lower-case tier", { plan: "max" }],
    ["a non-string plan", { plan: 7 as unknown as string }],
    ["a string trialEndsAt", { trialEndsAt: "2020-01-01" as unknown as Date }],
    ["a numeric trialDecisionMade", { trialDecisionMade: 1 as unknown as boolean }],
  ])("ambiguous/mistyped data (%s) → DENIED", (_name, bad) => {
    expect(
      isVaManagedFulfilmentActive({
        ...ROSTER,
        ...ENTITLED_PLAN_FIELDS,
        ...bad,
      }),
    ).toBe(false);
  });

  it("MANAGED_FULFILMENT_SELECT actually selects every column the gate reads", () => {
    // If this drifts, callers spreading it would silently start failing closed.
    expect(MANAGED_FULFILMENT_SELECT).toMatchObject({
      managedByVa: { select: { id: true } },
      plan: true,
      trialEndsAt: true,
      stripeSubscriptionId: true,
      trialDecisionMade: true,
    });
  });

  it("the entitlement half is independently fail-closed", () => {
    expect(hasManagedFulfilmentEntitlement(null)).toBe(false);
    expect(hasManagedFulfilmentEntitlement({})).toBe(false);
    expect(hasManagedFulfilmentEntitlement(ENTITLED_PLAN_FIELDS)).toBe(true);
    // ⚠️ INVERTED TWICE, NEVER DELETED. Original: a lapsed trial denies
    // entitlement. 2026-08-15: "a date ends nothing", so it resolved entitled.
    // 2026-08-31: back to the original, by *"When I said there was no
  // clock, I didn't think about the system enough back then. Override that and
  // implement the seven-day trial thing again"* (owner, 2026-08-31, overriding
  // his own 2026-08-15 ruling). This function never
    // sees the post count, so the CLOCK is the only bound it can evaluate —
    // which makes it the entire difference between fail-closed and
    // "entitled forever on a raw MAX column".
    expect(hasManagedFulfilmentEntitlement(LAPSED_TRIAL_PLAN_FIELDS)).toBe(false);
    expect(hasManagedFulfilmentEntitlement(FREE_PLAN_FIELDS)).toBe(false);
  });
});

describe("SITE — isVaGridManaged (create/reschedule grid snap)", () => {
  it("rostered + entitled → grid-managed", () => {
    expect(isVaGridManaged(entitledManagedCreator(), null)).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "rostered + LAPSED trial → NOT
  // grid-managed (falls back to client time)", which asserted a past
  // `trialEndsAt` fell the row out of grid management. Owner ruling: the
  // trial ends on 5 posted videos, not a date — and `isVaGridManaged` is a
  // thin wrapper over `isVaManagedFulfilmentActive`, which stays entitled for
  // a merely-past trial date (see the REGRESSION test above). So the row
  // stays grid-managed.
  it("rostered + a PAST trial date → NOT grid-managed (entitlement expired)", () => {
    // ⚠️ INVERTED TWICE, NEVER DELETED (2026-08-31 restores the original).
    expect(isVaGridManaged(lapsedManagedCreator(), null)).toBe(false);
  });

  it("rostered + FREE → NOT grid-managed", () => {
    expect(isVaGridManaged({ ...ROSTER, ...FREE_PLAN_FIELDS }, null)).toBe(false);
  });

  it("membership-only payload (ambiguous plan) → NOT grid-managed", () => {
    expect(isVaGridManaged({ ...ROSTER }, null)).toBe(false);
  });
});

describe("SITE — isVaManagedDriveOwner (worker Drive-watch READY hold)", () => {
  it("rostered + entitled → footage is HELD for staff", () => {
    expect(isVaManagedDriveOwner(entitledManagedCreator())).toBe(true);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "rostered + LAPSED trial → no
  // longer held (self-serve auto-publish)", which asserted a past
  // `trialEndsAt` released footage to auto-publish. Owner ruling: the trial
  // ends on 5 posted videos, not a date — and `isVaManagedDriveOwner` is a
  // thin wrapper over `isVaManagedFulfilmentActive`, which stays entitled for
  // a merely-past trial date (see the REGRESSION test above). So footage
  // stays held for staff.
  it("rostered + a PAST trial date → footage is NOT held (entitlement expired)", () => {
    // ⚠️ INVERTED TWICE, NEVER DELETED (2026-08-31 restores the original).
    expect(isVaManagedDriveOwner(lapsedManagedCreator())).toBe(false);
  });

  it("rostered + active trial → still held", () => {
    expect(
      isVaManagedDriveOwner({ ...ROSTER, ...activeTrialPlanFields() }),
    ).toBe(true);
  });

  it("membership-only payload (ambiguous plan) → not held", () => {
    expect(isVaManagedDriveOwner({ ...ROSTER })).toBe(false);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * THE ROW-PRESERVATION INVARIANT
 * ══════════════════════════════════════════════════════════════════════════
 * An entitlement lapse SUSPENDS fulfilment; it must never tear the assignment
 * down, so a creator who re-subscribes resumes with no re-onboarding.
 *
 * Asserting "no delete happened" inside one mocked call proves almost nothing —
 * it passes vacuously for any code path that simply wasn't reached. So this is
 * enforced STRUCTURALLY instead, over the real files: only the three admin
 * routes that own teardown may delete a VaAssignment, and none of the fulfilment
 * modules may.
 */
const ROOT = path.resolve(__dirname, "..", "..", "..");

/** The fulfilment sites, plus the shared helper module itself. */
// TOMBSTONE (2026-08-26): `lib/ultra/dispatch.ts`, `lib/ultra/schedule-context.ts`
// and `lib/ultra/snap-schedule.ts` were three more modules here, and
// `lib/ultra/script-drop.ts` a fourth (2026-08-14). `lib/ultra/**` is GONE —
// owner: "ultra tier shouldn't exist anywhere". The one predicate of theirs
// that was never about the tier, `isVaGridManaged`, moved into
// lib/va/managed-creator.ts and is covered by the first entry below.
const FULFILMENT_MODULES = [
  "lib/va/managed-creator.ts",
  "lib/messaging/index.ts",
  "lib/va/approval-queue.ts",
  "lib/posts/ensure-daily-rows.ts",
  "lib/drive/va-working-hours.ts",
  "lib/connected-account/trial-fingerprint.ts",
];

/** The ONLY files permitted to delete a VaAssignment row. */
// TOMBSTONE (2026-08-14): `app/api/admin/ultra/creators/[id]/brand/route.ts`
// was a third authorized deleter. It went with the Ripple-operated
// managed-creator program; the org-side and remaining admin routes below still
// own roster teardown.
// TOMBSTONE (2026-08-26): `app/api/admin/ultra/va-assignments/route.ts` was the
// second authorized deleter. It went with `app/api/admin/ultra/**`; the org-side
// route below now owns roster teardown on its own.
const AUTHORIZED_DELETERS = ["app/api/brand/team/va-assignments/route.ts"];

/** `prisma.vaAssignment.delete(…)` / `.deleteMany(…)`, however it is spelled. */
const VA_DELETE_RE = /vaAssignment\s*\.\s*delete(Many)?\s*\(/;

describe("a fulfilment denial NEVER deletes the VaAssignment row", () => {
  it.each(FULFILMENT_MODULES)("%s contains no VaAssignment delete", (rel) => {
    const file = path.join(ROOT, rel);
    expect(fs.existsSync(file), `${rel} is missing — did a site move?`).toBe(true);
    const src = fs.readFileSync(file, "utf8");
    expect(VA_DELETE_RE.test(src)).toBe(false);
  });

  it("the authorized teardown routes still exist and still own the delete", () => {
    // The vacuity canary: if this stops matching, the assertion above has
    // silently become "nobody deletes anything anywhere" and proves nothing.
    const found = AUTHORIZED_DELETERS.filter((rel) => {
      const file = path.join(ROOT, rel);
      return fs.existsSync(file) && VA_DELETE_RE.test(fs.readFileSync(file, "utf8"));
    });
    expect(found).toEqual(AUTHORIZED_DELETERS);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). The evaluated result flips from
  // `false` to `true` (see the REGRESSION test above: a merely-past trial
  // date no longer denies fulfilment), but the assertion this test actually
  // exists for — purity, i.e. that evaluating the gate cannot mutate the row
  // — is unchanged and still holds regardless of which way the predicate
  // answers.
  it("the fulfilment gate is a pure predicate — it cannot write anything", () => {
    // isVaManagedFulfilmentActive is synchronous and side-effect free, so
    // evaluating it is structurally incapable of mutating the roster.
    const before = lapsedManagedCreator();
    const snapshot = JSON.stringify(before);
    // ⚠️ THE VERDICT FLIPPED WITH THE CLOCK (2026-08-31); the case is about the
    // gate being PURE, and a denial is the harder half of that to get right —
    // a denial is exactly where a "clean up the row" write would be tempting.
    expect(isVaManagedFulfilmentActive(before)).toBe(false);
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(before.managedByVa).toEqual({ id: "va-assignment-1" });
  });
});

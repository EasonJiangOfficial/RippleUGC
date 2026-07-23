/**
 * Query-shape sentinel for the roster reads that thread the creator tracker.
 *
 * The trap this closes: Prisma's `include` accepts RELATIONS only, while
 * `select` names scalar columns. The tracker fields ride the membership read as
 * a mix of scalar columns (trackerLight, …) + one relation (trackerPhase).
 * Spreading the SELECT fragment (scalars + relation) into an `include` is a
 * PrismaClientValidationError on EVERY call → the brand creators page 500s
 * (Roster AND Tracker). tsc misses it (a spread bypasses excess-property
 * checks) and the route tests miss it (prisma is fully mocked, so no validation
 * ever runs).
 *
 * This test validates the ACTUAL exported query shapes against the REAL
 * generated Prisma client — no DB round-trip. Prisma validates args CLIENT-SIDE
 * before connecting: an invalid shape throws PrismaClientValidationError up
 * front; a valid shape passes validation and only then fails to CONNECT (a
 * different error class, against the dummy datasource URL here). So "did this
 * shape throw a *validation* error?" is answerable offline.
 */
import { describe, it, expect, afterAll } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { BRAND_ROSTER_MEMBERSHIP_INCLUDE } from "@/app/api/brand/creators/route";
import { COMMUNITY_ROSTER_MEMBERSHIP_SELECT } from "@/app/api/community/creators/route";
import {
  TRACKER_MEMBERSHIP_SELECT,
  TRACKER_PHASE_INCLUDE,
} from "@/lib/org/tracker";
import { latestEntryPerCreatorQuery } from "@/lib/org/progress-log";

// A REAL client (never mocked) pointed at an unreachable dummy datasource. We
// never actually query a DB — we only let Prisma's client-side arg validation
// run, which happens before any connection attempt.
const prisma = new PrismaClient({
  datasources: { db: { url: "postgresql://u:p@127.0.0.1:1/db?connect_timeout=1" } },
});

afterAll(async () => {
  await prisma.$disconnect().catch(() => {});
});

/**
 * Run a query builder and report whether it threw a PrismaClientValidationError
 * (the "bad query shape" class). A valid shape rejects with a DIFFERENT error
 * (initialization/connection against the dummy URL), reported as false.
 */
async function threwValidationError(
  build: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await build();
    return false;
  } catch (err) {
    return err instanceof Prisma.PrismaClientValidationError;
  }
}

describe("roster query shapes validate against the real Prisma client", () => {
  it("the BRAND roster include is include-safe (relations only) — no validation error", async () => {
    const bad = await threwValidationError(() =>
      prisma.brandMembership.findMany({
        where: { brandId: "x" },
        include: BRAND_ROSTER_MEMBERSHIP_INCLUDE,
      }),
    );
    expect(bad).toBe(false);
  });

  it("the COMMUNITY roster select is select-safe — no validation error", async () => {
    const bad = await threwValidationError(() =>
      prisma.brandMembership.findMany({
        where: { brandId: "x" },
        select: COMMUNITY_ROSTER_MEMBERSHIP_SELECT,
      }),
    );
    expect(bad).toBe(false);
  });
});

describe("tracker fragment invariants (the CLASS this bug belongs to)", () => {
  it("TRACKER_MEMBERSHIP_SELECT is valid inside a `select`", async () => {
    const bad = await threwValidationError(() =>
      prisma.brandMembership.findMany({
        where: { brandId: "x" },
        select: { creatorId: true, ...TRACKER_MEMBERSHIP_SELECT },
      }),
    );
    expect(bad).toBe(false);
  });

  it("TRACKER_PHASE_INCLUDE (relation only) is valid inside an `include`", async () => {
    const bad = await threwValidationError(() =>
      prisma.brandMembership.findMany({
        where: { brandId: "x" },
        include: { ...TRACKER_PHASE_INCLUDE },
      }),
    );
    expect(bad).toBe(false);
  });

  it("spreading the SELECT fragment into an `include` DOES throw a validation error (the trap)", async () => {
    // This is the exact misuse the brand route committed. Asserting it throws a
    // validation error documents WHY TRACKER_PHASE_INCLUDE exists — and would
    // itself go red if a future Prisma quietly started tolerating scalar keys
    // in `include` (at which point the guard above could relax).
    // NOTE: no @ts-expect-error here — tsc does NOT flag this line. Spreading
    // the fragment erases the excess-property check, so a scalar key in
    // `include` type-checks clean and only blows up at RUNTIME. That gap is
    // exactly why this runtime sentinel exists.
    const bad = await threwValidationError(() =>
      prisma.brandMembership.findMany({
        where: { brandId: "x" },
        include: { ...TRACKER_MEMBERSHIP_SELECT },
      }),
    );
    expect(bad).toBe(true);
  });
});

describe("progress-log roster embed (latest-entry-per-creator query shape)", () => {
  it("latestEntryPerCreatorQuery's distinct+orderBy+select combo is valid — no validation error", async () => {
    const bad = await threwValidationError(() =>
      prisma.progressLogEntry.findMany(
        latestEntryPerCreatorQuery("x", ["a", "b"]),
      ),
    );
    expect(bad).toBe(false);
  });
});

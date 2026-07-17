/**
 * §3 / CP-B legacy backfill classifier — decides whether a NULL-
 * scheduledPostTargetId PlatformPost's link is UNIQUELY recoverable. Money-
 * adjacent: a wrong match would fuse two different videos' identities, so the
 * classifier must refuse anything but an unambiguous 1:1 match. Negative-heavy.
 */
import { describe, it, expect, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import {
  classifyBackfillCandidate,
  runScheduledPostTargetBackfill,
} from "@/lib/backfill/scheduled-post-target-links";

describe("classifyBackfillCandidate", () => {
  it("recoverable: exactly one FREE target with the matching platformPostId", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: false },
          { id: "t2", platformPostId: "TT999", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "recoverable", targetId: "t1" });
  });

  it("no_match: no same-account target carries this platformPostId", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "TT999", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("no_match: a target whose platformPostId is NULL (never captured) does not match", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [{ id: "t1", platformPostId: null, alreadyLinked: false }],
      }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("no_match: empty candidate list", () => {
    expect(
      classifyBackfillCandidate({ platformPostId: "IG123", candidateTargets: [] }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("target_claimed: the only matching target is already linked to another post", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
        ],
      }),
    ).toEqual({ status: "unrecoverable_target_claimed" });
  });

  it("ambiguous: more than one FREE matching target — never guessed", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: false },
          { id: "t2", platformPostId: "IG123", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "unrecoverable_ambiguous" });
  });

  it("recoverable when one match is claimed and exactly one is free (picks the free one)", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
          { id: "t2", platformPostId: "IG123", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "recoverable", targetId: "t2" });
  });

  it("target_claimed when multiple match but ALL are already linked", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
          { id: "t2", platformPostId: "IG123", alreadyLinked: true },
        ],
      }),
    ).toEqual({ status: "unrecoverable_target_claimed" });
  });
});

// ── Runner apply-path: CAS write, error narrowing, cross-tenant guard ─────────
//
// The runner does the money-adjacent Prisma I/O the pure classifier never sees:
//   F4 — the write is a COMPARE-AND-SET (updateMany guarded on
//        scheduledPostTargetId: null), never an id-only update that could
//        clobber a link a concurrent writer established since we scanned.
//   F5 — ONLY a P2002 unique-claim is a benign race; every other error aborts
//        the run, and `applied` counts real writes, not intent.
//   F6 — a recoverable match whose target's scheduledPost tenant differs from
//        the PlatformPost's connectedAccount tenant is data CORRUPTION: it is
//        bucketed and NEVER written (a cross-tenant link would fuse two users'
//        videos into one pay identity).
//
// Driven through a focused Prisma stand-in shaped to the exact query fields the
// runner touches.

interface PostSeed {
  id: string;
  connectedAccountId: string;
  platformPostId: string;
  /** connectedAccount.userId — the owning tenant of this post's account. */
  userId: string;
}
interface TargetSeed {
  id: string;
  connectedAccountId: string;
  platformPostId: string | null;
  /** true → some PlatformPost already links here (cannot be reused). */
  linked: boolean;
  /** scheduledPost.userId — the owning tenant of this target's scheduled post. */
  scheduledUserId: string;
}

type MockFn = ReturnType<typeof vi.fn>;

function makePrisma(opts: {
  posts: PostSeed[];
  targets: TargetSeed[];
  updateMany?: MockFn;
  findUnique?: MockFn;
}): {
  prisma: PrismaClient;
  findMany: MockFn;
  targetFindMany: MockFn;
  updateMany: MockFn;
  findUnique: MockFn;
  update: MockFn;
} {
  const pageRows = opts.posts.map((p) => ({
    id: p.id,
    connectedAccountId: p.connectedAccountId,
    platformPostId: p.platformPostId,
    connectedAccount: { userId: p.userId },
  }));
  const targetRows = opts.targets.map((t) => ({
    id: t.id,
    connectedAccountId: t.connectedAccountId,
    platformPostId: t.platformPostId,
    platformPost: t.linked ? { id: `pp-of-${t.id}` } : null,
    scheduledPost: { userId: t.scheduledUserId },
  }));

  const findMany = vi.fn().mockResolvedValue(pageRows);
  const targetFindMany = vi.fn().mockResolvedValue(targetRows);
  const updateMany = opts.updateMany ?? vi.fn().mockResolvedValue({ count: 1 });
  const findUnique = opts.findUnique ?? vi.fn().mockResolvedValue(null);
  // The old id-only write path. F4 must NOT use it; any call is a hard error.
  const update = vi
    .fn()
    .mockRejectedValue(new Error("platformPost.update() must not be called — F4 uses CAS updateMany"));

  const prisma = {
    platformPost: { findMany, updateMany, findUnique, update },
    postTarget: { findMany: targetFindMany },
  } as unknown as PrismaClient;

  return { prisma, findMany, targetFindMany, updateMany, findUnique, update };
}

describe("runScheduledPostTargetBackfill — apply path", () => {
  it("report-only mode classifies recoverable rows and performs ZERO writes", async () => {
    const { prisma, updateMany, update } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: false });
    expect(report.recoverable).toBe(1);
    expect(report.applied).toBe(0);
    expect(report.applied_writes).toBe(false);
    expect(updateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("apply: a same-tenant unique match is written via a CAS updateMany, never an id-only update (F4)", async () => {
    const { prisma, updateMany, update } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.recoverable).toBe(1);
    expect(report.applied).toBe(1);
    expect(report.corruptOwnership).toBe(0);
    expect(update).not.toHaveBeenCalled();
    // The write is a compare-and-set guarded on scheduledPostTargetId: null.
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "pp1", scheduledPostTargetId: null },
      data: { scheduledPostTargetId: "t1" },
    });
  });

  it("F4: CAS count=0 with the row ALREADY linked to the same target — classified, no overwrite", async () => {
    const { prisma, updateMany, findUnique, update } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUnique: vi.fn().mockResolvedValue({ scheduledPostTargetId: "t1" }),
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.applied).toBe(0);
    expect(report.concurrentSameTarget).toBe(1);
    expect(report.concurrentOtherTarget).toBe(0);
    // The runner re-reads to classify instead of writing again.
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    // The single attempt was the guarded CAS — proves the id-only clobber is gone.
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "pp1", scheduledPostTargetId: null },
      data: { scheduledPostTargetId: "t1" },
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("F4: CAS count=0 with the row linked ELSEWHERE — bucketed, the concurrent winner is never clobbered", async () => {
    const { prisma, findUnique } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUnique: vi.fn().mockResolvedValue({ scheduledPostTargetId: "t-someone-else" }),
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.applied).toBe(0);
    expect(report.concurrentOtherTarget).toBe(1);
    expect(report.concurrentSameTarget).toBe(0);
    expect(report.unrecoverableSample).toContain("pp1");
  });

  it("F5: a P2002 unique-claim during apply is a benign race — classified, run resolves", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.2",
    });
    const { prisma } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockRejectedValue(p2002),
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.concurrentClaimRace).toBe(1);
    expect(report.applied).toBe(0);
    expect(report.unrecoverableSample).toContain("pp1");
  });

  it("F5: a non-P2002 Prisma error (FK constraint) is NOT a race — the run THROWS loudly", async () => {
    const fk = new Prisma.PrismaClientKnownRequestError("foreign key constraint failed", {
      code: "P2003",
      clientVersion: "6.19.2",
    });
    const { prisma } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockRejectedValue(fk),
    });
    await expect(runScheduledPostTargetBackfill(prisma, { apply: true })).rejects.toBe(fk);
  });

  it("F5: a bare timeout Error (no Prisma code) also aborts the run", async () => {
    const boom = new Error("connection timeout");
    const { prisma } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
      ],
      updateMany: vi.fn().mockRejectedValue(boom),
    });
    await expect(runScheduledPostTargetBackfill(prisma, { apply: true })).rejects.toBe(boom);
  });

  it("F5: `applied` counts only REAL writes — a later P2002 does not inflate it", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "6.19.2",
    });
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(p2002);
    const { prisma } = makePrisma({
      posts: [
        { id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "userA" },
        { id: "pp2", connectedAccountId: "acc1", platformPostId: "IG2", userId: "userA" },
      ],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "userA" },
        { id: "t2", connectedAccountId: "acc1", platformPostId: "IG2", linked: false, scheduledUserId: "userA" },
      ],
      updateMany,
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.recoverable).toBe(2);
    expect(report.applied).toBe(1); // only pp1 actually wrote
    expect(report.concurrentClaimRace).toBe(1); // pp2 raced
  });

  it("F6: a cross-tenant match (target's scheduledPost tenant != account tenant) is bucketed, never written", async () => {
    const { prisma, updateMany, update } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "tenantA" }],
      targets: [
        // Same account, matching platformPostId, FREE — but its scheduledPost
        // belongs to a DIFFERENT tenant. Corrupt: must never link.
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "tenantB" },
      ],
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.corruptOwnership).toBe(1);
    expect(report.corruptOwnershipSample).toContain("pp1");
    expect(report.recoverable).toBe(0);
    expect(report.applied).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("F6: a same-tenant match with identical userIds is NOT flagged — the guard does not over-fire", async () => {
    const { prisma } = makePrisma({
      posts: [{ id: "pp1", connectedAccountId: "acc1", platformPostId: "IG1", userId: "tenantA" }],
      targets: [
        { id: "t1", connectedAccountId: "acc1", platformPostId: "IG1", linked: false, scheduledUserId: "tenantA" },
      ],
    });
    const report = await runScheduledPostTargetBackfill(prisma, { apply: true });
    expect(report.corruptOwnership).toBe(0);
    expect(report.recoverable).toBe(1);
    expect(report.applied).toBe(1);
  });
});

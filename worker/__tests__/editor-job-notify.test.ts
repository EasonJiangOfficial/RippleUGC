/**
 * THE PER-JOB EDITOR EMAIL — worker/editor-job-notify.ts.
 *
 * Owner, 2026-08-14: *"they should get an email for every job and they can
 * choose to disable that in their settings"* / *"make it opt out"*.
 *
 * ═══ THE POLICY THIS FILE EXISTS TO PIN ════════════════════════════════════
 * Replaces the 4-hourly BATCHED digest (worker/editor-job-digest.ts, retired)
 * with one email per (job, in-scope editor) pair. The properties that make
 * that safe:
 *
 *   · IDEMPOTENCY has NO time-window machinery any more — every AVAILABLE job
 *     is rescanned every tick, and the outbox `messageKey`
 *     (`editor-job-available:<requestId>:<editorUserId>`) is what makes a
 *     repeat attempt (a retried tick, an overlapping tick, a redeploy
 *     re-running the same scan) a no-op. Asserted directly against outbox
 *     ROWS, never a call count.
 *   · SCOPE reuses `editorsInScopeForRequest` (lib/editor/scope.ts) — the
 *     SAME predicate the paid-request fan-out and the pool read use, so an
 *     out-of-scope editor can never be mailed about a job they cannot claim.
 *   · FAN-OUT is bounded (JOB_NOTIFY_JOB_CAP) and fail-soft per (job, editor)
 *     — one poisoned pair cannot stall the rest.
 *
 * ═══ NO PROVIDER IS REACHABLE ══════════════════════════════════════════════
 * The real `enqueueEmail` runs against the fake Prisma's `emailOutbox`, which
 * is a WRITE. `worker/email-outbox.ts` is the only drainer and is not
 * imported here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

import { JOB_NOTIFY_JOB_CAP, runEditorJobNotify } from "@/worker/editor-job-notify";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";
const ORG_A = "org_a";
const HOUR = 3_600_000;
const NOW = new Date("2026-08-14T13:00:00Z");

let seq = 0;
function seedRequest(over: Record<string, unknown> = {}) {
  seq += 1;
  const id = (over.id as string) ?? `er_${seq}`;
  fake.editRequests.set(id, {
    id,
    creatorUserId: CREATOR,
    brandId: null,
    campaignId: null,
    referenceVideoId: "ref",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    title: `Job ${seq}`,
    caption: null,
    notes: null,
    status: EDIT_REQUEST_STATUS.AVAILABLE,
    editorUserId: null,
    claimedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    deliveredAssetPath: null,
    deliveryNote: null,
    reclaimCount: 0,
    creditsCharged: 4,
    claimDeadlineAt: new Date(NOW.getTime() + 20 * HOUR),
    deliveryDeadlineAt: null,
    refundedAt: null,
    scheduledPostId: null,
    autoEdit: false,
    autoEditStage: null,
    createdAt: new Date(NOW.getTime() - 5 * 60_000),
    updatedAt: new Date(NOW.getTime() - 5 * 60_000),
    ...over,
  } as never);
  return id;
}

const rows = () => [...fake.outbox.values()];

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  seq = 0;
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova Fitness" });
  fake.seedUser({ id: EDITOR, name: "Sam Rivera", email: "sam@example.test" });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("wiring — the cron actually exists", () => {
  it("registers editor-job-notify every 5 minutes under housekeeping", () => {
    const src = readFileSync(
      path.resolve(__dirname, "..", "..", "worker", "index.ts"),
      "utf8",
    );
    const idx = src.indexOf('safeWithCronLock("editor-job-notify"');
    expect(idx, "the editor-job-notify cron is not registered at all").toBeGreaterThan(-1);
    const before = src.slice(Math.max(0, idx - 400), idx);
    const schedule = [...before.matchAll(/cron\.schedule\("([^"]+)"/g)].pop();
    expect(schedule?.[1]).toBe("*/5 * * * *");
    expect(before).toContain('roles.has("housekeeping")');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("who gets emailed", () => {
  it("an active, opted-in, in-scope editor gets one email for one AVAILABLE job", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    const id = seedRequest();

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.emailed).toBe(1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].to).toBe("sam@example.test");
    expect([...fake.outbox.keys()]).toEqual([`editor-job-available:${id}:${EDITOR}`]);
  });

  it("⚠️ an editor who OPTED OUT gets nothing", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, emailOnNewJobs: false });
    seedRequest();

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.skippedOptedOut).toBe(1);
    expect(r.emailed).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  it("⚠️ an OUT-OF-SCOPE editor (brand-scoped, no seat) gets nothing", async () => {
    // Fail-closed: editRequestScopeWhere/editorsInScopeForRequest must never
    // include an editor who cannot actually claim the job.
    fake.seedEditor(EDITOR, { globalScope: false });
    seedRequest();

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.recipientsAttempted).toBe(0);
    expect(r.emailed).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  it("a BRAND-scoped editor seated in the SAME org as the job IS in scope", async () => {
    fake.seedEditor(EDITOR, { globalScope: false, brandId: ORG_A });
    seedRequest({ brandId: ORG_A });

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.emailed).toBe(1);
  });

  it("an editor with no mailable address is counted, not silently dropped", async () => {
    fake.users.get(EDITOR)!.email = null;
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.skippedUnmailable).toBe(1);
    expect(rows()).toHaveLength(0);
  });

  it("a CLAIMED job is not scanned at all — it is no longer AVAILABLE", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest({ status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId: "ed_other" });

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.jobsScanned).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  it("fans out to EVERY in-scope editor for one job", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.seedEditor("ed_2", { globalScope: true });
    fake.seedUser({ id: "ed_2", name: "Kai", email: "kai@example.test" });
    seedRequest();

    const r = await runEditorJobNotify({ now: NOW });
    expect(r.emailed).toBe(2);
    expect(rows().map((row) => row.to).sort()).toEqual([
      "kai@example.test",
      "sam@example.test",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("idempotency — a retried or overlapping tick must not send twice", () => {
  it("the SAME (job, editor) pair sent twice yields ONE outbox row", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    const id = seedRequest();

    const a = await runEditorJobNotify({ now: NOW });
    // A retried tick, an overlapping replica, or a redeploy re-running the
    // scan — the job is STILL AVAILABLE, so it is scanned again.
    const b = await runEditorJobNotify({ now: new Date(NOW.getTime() + 60_000) });

    expect(a.emailed).toBe(1);
    expect(b.emailed).toBe(0);
    expect(b.deduped).toBe(1);
    expect(rows()).toHaveLength(1);
    expect([...fake.outbox.keys()]).toEqual([`editor-job-available:${id}:${EDITOR}`]);
  });

  it("a genuinely NEW job in the next tick is a new email, not deduped", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    await runEditorJobNotify({ now: NOW });

    seedRequest();
    const next = await runEditorJobNotify({ now: new Date(NOW.getTime() + 5 * 60_000) });

    expect(next.emailed).toBe(1);
    expect(rows()).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("fan-out is bounded and fail-soft", () => {
  it("one (job, editor) pair failing does not stall the rest of the tick", async () => {
    fake.seedEditor("ed_bad", { globalScope: true });
    fake.seedEditor("ed_good", { globalScope: true });
    fake.seedUser({ id: "ed_bad", email: "bad@example.test" });
    fake.seedUser({ id: "ed_good", email: "good@example.test" });
    seedRequest();

    // `sendEditorJobAvailableEmail` reads `editorProfile.findUnique` first
    // (the emailOnNewJobs gate) — poison it for exactly ONE editor so the
    // pair throws deep inside the send layer, not in the worker's own code.
    const editorProfileDelegate = (
      fake.client as {
        editorProfile: { findUnique: (a: { where: { userId: string } }) => Promise<unknown> };
      }
    ).editorProfile;
    const realFindUnique = editorProfileDelegate.findUnique.bind(editorProfileDelegate);
    editorProfileDelegate.findUnique = async (args: { where: { userId: string } }) => {
      if (args.where.userId === "ed_bad") throw new Error("poisoned profile read");
      return realFindUnique(args);
    };
    try {
      const r = await runEditorJobNotify({ now: NOW });
      // sendEditorJobAvailableEmail catches internally and returns ERRORED —
      // the worker's OWN try/catch around each pair is a second, redundant
      // safety net for the same property, so this is exercised either way.
      expect(r.errors).toBe(1);
      // A poisoned pair must never stall the rest of the fan-out.
      expect(r.emailed).toBe(1);
      expect(rows()).toHaveLength(1);
      expect(rows()[0].to).toBe("good@example.test");
    } finally {
      editorProfileDelegate.findUnique = realFindUnique;
    }
  });

  it("the per-tick job cap defers overflow rather than blasting — and nothing is LOST", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    seedRequest();
    seedRequest();

    const r = await runEditorJobNotify({ now: NOW, jobCap: 2 });
    expect(r.jobsScanned).toBe(2);
    expect(r.jobsOverflow).toBe(1);
    expect(r.emailed).toBe(2);

    // The next tick picks up the deferred job — it never left AVAILABLE, so
    // it was never lost, only delayed.
    const next = await runEditorJobNotify({ now: new Date(NOW.getTime() + 5 * 60_000) });
    expect(next.emailed).toBe(1);
    expect(rows()).toHaveLength(3);
  });

  it("JOB_NOTIFY_JOB_CAP is a real positive bound", () => {
    expect(JOB_NOTIFY_JOB_CAP).toBeGreaterThan(0);
  });
});

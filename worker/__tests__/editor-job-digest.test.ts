/**
 * THE BATCHED EDITOR JOB DIGEST — worker/editor-job-digest.ts.
 *
 * Owner, 2026-08-08: *"also make sure editors get email notifications too."*
 *
 * ═══ THE POLICY THIS FILE EXISTS TO PIN ════════════════════════════════════
 * The per-request fan-out deliberately sends NO email — one message per editor
 * per request is how an editor gets forty a day and the sending domain collects
 * a spam complaint. The email half is this window instead, and the window's
 * PROPERTIES are what make that trade sound:
 *
 *   · the window is CLOSED and ALIGNED, so a late tick covers exactly its own
 *     interval — no gap AND no overlap. Asserted directly on `digestWindow`,
 *     because a `now - interval` window would look identical in a happy-path
 *     send test and would silently double-count a request across two digests.
 *   · the outbox `messageKey` carries the bucket, so two replicas ticking the
 *     same window produce ONE email.
 *   · the cadence in worker/index.ts and DIGEST_INTERVAL_MS are one number
 *     written twice (cron cannot import a constant), so the cron STRING is read
 *     from source and checked against the constant.
 *
 * ═══ NO PROVIDER IS REACHABLE ══════════════════════════════════════════════
 * The real `enqueueEmail` runs against the fake Prisma's `emailOutbox`, which
 * is a WRITE. `worker/email-outbox.ts` is the only drainer and is not imported
 * here; `lib/email/direct-send.ts` is not in this graph at all.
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

import {
  DIGEST_INTERVAL_MS,
  DIGEST_SAMPLE_COUNT,
  digestWindow,
  runEditorJobDigest,
} from "@/worker/editor-job-digest";
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";
const ORG_A = "org_a";
const HOUR = 3_600_000;

/** 13:07 UTC — deliberately NOT on a bucket boundary. */
const NOW = new Date("2026-08-08T13:07:00Z");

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
    // Inside the closed window [09:00, 13:00) by default.
    createdAt: new Date("2026-08-08T10:00:00Z"),
    updatedAt: new Date("2026-08-08T10:00:00Z"),
    ...over,
  } as never);
  return id;
}

function seedClaimed(n: number, editorUserId = EDITOR) {
  for (let i = 0; i < n; i += 1) {
    seedRequest({
      id: `er_claimed_${editorUserId}_${i}`,
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId,
      claimedAt: new Date(),
      deliveryDeadlineAt: new Date(NOW.getTime() + 60 * HOUR),
      // OUTSIDE the window, so a claimed row can never be miscounted as "new".
      createdAt: new Date("2026-08-01T00:00:00Z"),
    });
  }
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
describe("the window is CLOSED and ALIGNED", () => {
  it("covers the PREVIOUS complete interval, not `now - interval`", () => {
    const w = digestWindow(NOW);
    // Buckets are EPOCH-aligned, which for a 4h interval means 00/04/08/12/16/20
    // UTC — exactly the instants `0 */4 * * *` fires at. So a run at 13:07 is
    // responsible for the bucket that closed at 12:00, i.e. [08:00, 12:00).
    // A `now - interval` window would be [09:07, 13:07) and would keep sliding,
    // double-counting on one tick and skipping on the next.
    expect(w.start.toISOString()).toBe("2026-08-08T08:00:00.000Z");
    expect(w.end.toISOString()).toBe("2026-08-08T12:00:00.000Z");
  });

  it("a LATE tick still covers exactly its own window — no gap", () => {
    const onTime = digestWindow(new Date("2026-08-08T12:00:05Z"));
    const late = digestWindow(new Date("2026-08-08T13:58:00Z"));
    expect(late.start.getTime()).toBe(onTime.start.getTime());
    expect(late.end.getTime()).toBe(onTime.end.getTime());
    expect(late.bucketKey).toBe(onTime.bucketKey);
  });

  it("consecutive windows ABUT exactly — no overlap, so no request is digested twice", () => {
    const a = digestWindow(new Date("2026-08-08T13:07:00Z"));
    const b = digestWindow(new Date("2026-08-08T16:07:00Z"));
    expect(b.start.getTime()).toBe(a.end.getTime());
    expect(b.end.getTime() - b.start.getTime()).toBe(DIGEST_INTERVAL_MS);
  });

  it("the ceiling really is 6 emails per editor per day", () => {
    expect((24 * HOUR) / DIGEST_INTERVAL_MS).toBe(6);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the cadence in worker/index.ts and DIGEST_INTERVAL_MS are one number", () => {
  it("the cron expression divides the day into windows of DIGEST_INTERVAL_MS", () => {
    // cron cannot import a constant, so the two are the same number written
    // twice. Read index.ts AS TEXT — the same convention
    // lib/worker/__tests__/worker-role-wiring.test.ts uses — because importing
    // it registers real crons and BullMQ workers.
    const src = readFileSync(
      path.resolve(__dirname, "..", "..", "worker", "index.ts"),
      "utf8",
    );
    const line = src
      .split("\n")
      .find((l) => l.includes('safeWithCronLock("editor-job-digest"'));
    expect(line, "the editor-job-digest cron is not registered at all").toBeTruthy();

    const idx = src.indexOf('safeWithCronLock("editor-job-digest"');
    const before = src.slice(Math.max(0, idx - 400), idx);
    const schedule = [...before.matchAll(/cron\.schedule\("([^"]+)"/g)].pop();
    expect(schedule, "no cron.schedule( above the digest lock").toBeTruthy();

    // `0 */N * * *` ⇒ every N hours on the hour.
    const m = schedule![1].match(/^0 \*\/(\d+) \* \* \*$/);
    expect(m, `unexpected schedule ${schedule![1]}`).toBeTruthy();
    expect(Number(m![1]) * HOUR).toBe(DIGEST_INTERVAL_MS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("who gets a digest", () => {
  it("an active, opted-in editor with new work in the window", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    seedRequest();

    const r = await runEditorJobDigest({ now: NOW });
    expect(r.emailed).toBe(1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].to).toBe("sam@example.test");
    expect(String(rows()[0].subject)).toContain("2 new edit jobs");
  });

  it("⚠️ an editor who OPTED OUT gets nothing — and the opt-out is read by the same query as the recipient set", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, emailOnNewJobs: false });
    seedRequest();

    const r = await runEditorJobDigest({ now: NOW });
    // Not "skipped" — never a candidate. The preference is a WHERE term on the
    // one read that resolves recipients, which is the whole reason it lives on
    // EditorProfile rather than on User.
    expect(r.scanned).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  it("an INACTIVE editor is not a candidate", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, active: false });
    seedRequest();
    const r = await runEditorJobDigest({ now: NOW });
    expect(r.scanned).toBe(0);
  });

  it("⚠️ an editor AT THE CAP is skipped — they cannot claim any of it", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(EDITOR_MAX_ACTIVE_CLAIMS);
    seedRequest();

    const r = await runEditorJobDigest({ now: NOW });
    // Safe ONLY because the digest recurs: it is a periodic snapshot, so an
    // editor who frees a slot is picked up by the next window. The IN-APP
    // fan-out deliberately does NOT skip them, because its per-(request,
    // editor) dedupe key makes a suppressed notification permanent.
    expect(r.skippedAtCapacity).toBe(1);
    expect(r.emailed).toBe(0);
    expect(rows()).toHaveLength(0);
  });

  it("an editor ONE BELOW the cap still gets it", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedClaimed(EDITOR_MAX_ACTIVE_CLAIMS - 1);
    seedRequest();
    const r = await runEditorJobDigest({ now: NOW });
    expect(r.emailed).toBe(1);
    expect(String(rows()[0].htmlBody)).toMatch(/holding 5 of 6 active jobs/i);
  });

  it("an editor with no mailable address is counted, not silently dropped", async () => {
    fake.users.get(EDITOR)!.email = null;
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    const r = await runEditorJobDigest({ now: NOW });
    expect(r.skippedUnmailable).toBe(1);
    expect(rows()).toHaveLength(0);
  });

  it("a BRAND-scoped editor with no seat reaches nothing and is not mailed", async () => {
    // Fail-closed: `editRequestScopeWhere` returns null, and a null scope must
    // never become an unfiltered count.
    fake.seedEditor(EDITOR, { globalScope: false });
    seedRequest();
    const r = await runEditorJobDigest({ now: NOW });
    expect(r.emailed).toBe(0);
    expect(rows()).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what counts as NEW", () => {
  it("nothing new in the window ⇒ no email, even with a full pool", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    // Plenty waiting, but all of it arrived before this window ([08:00, 12:00))
    // opened. 07:59 is the boundary case: `gte: start` must not admit it.
    seedRequest({ createdAt: new Date("2026-08-08T07:59:00Z") });
    seedRequest({ createdAt: new Date("2026-08-07T08:00:00Z") });

    const r = await runEditorJobDigest({ now: NOW });
    expect(r.skippedNoNewJobs).toBe(1);
    expect(rows()).toHaveLength(0);
  });

  it("a job that arrived AND was claimed inside the window is not news", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest({
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: "ed_someone_else",
    });
    // "3 new jobs" that resolve to an empty board is the worst possible email,
    // so the count is over rows that are STILL AVAILABLE.
    const r = await runEditorJobDigest({ now: NOW });
    expect(r.skippedNoNewJobs).toBe(1);
  });

  it("the body separates NEW from the total still waiting", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest(); // new, in-window
    seedRequest({ createdAt: new Date("2026-08-06T00:00:00Z") }); // older, waiting
    seedRequest({ createdAt: new Date("2026-08-05T00:00:00Z") }); // older, waiting

    await runEditorJobDigest({ now: NOW });
    const html = String(rows()[0].htmlBody);
    expect(html).toContain("1 new job has entered the pool");
    expect(html).toContain("3 jobs are claimable in your scope");
  });

  it("names at most DIGEST_SAMPLE_COUNT jobs, however many arrived", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    for (let i = 0; i < 9; i += 1) seedRequest();

    await runEditorJobDigest({ now: NOW });
    const html = String(rows()[0].htmlBody);
    expect(String(rows()[0].subject)).toContain("9 new edit jobs");
    const named = [...html.matchAll(/Job \d+/g)].length;
    expect(named).toBe(DIGEST_SAMPLE_COUNT);
  });

  it("an AVAILABLE job's only live clock is the creator's post time, and it is rendered", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.seedScheduledPost("sp_1", new Date("2026-08-09T09:00:00Z"));
    seedRequest({ scheduledPostId: "sp_1" });

    await runEditorJobDigest({ now: NOW });
    const html = String(rows()[0].htmlBody);
    // Owner, 2026-08-08 — the time pressure belongs in the email too.
    expect(html).toContain("09:00 UTC");
    expect(html).toMatch(/scheduled to go live/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("idempotency and isolation", () => {
  it("two runs in the SAME window produce ONE email", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();

    const a = await runEditorJobDigest({ now: NOW });
    // A second replica ticking the same window, or a redeploy re-running it.
    const b = await runEditorJobDigest({ now: new Date("2026-08-08T13:31:00Z") });

    expect(a.emailed).toBe(1);
    expect(b.emailed).toBe(0);
    expect(b.deduped).toBe(1);
    expect(rows()).toHaveLength(1);
  });

  it("the NEXT window is a new email", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    await runEditorJobDigest({ now: NOW });

    seedRequest({ createdAt: new Date("2026-08-08T13:00:00Z") });
    const next = await runEditorJobDigest({ now: new Date("2026-08-08T16:07:00Z") });

    expect(next.emailed).toBe(1);
    expect(rows()).toHaveLength(2);
  });

  it("one editor's failure does not stall the run", async () => {
    fake.seedEditor("ed_bad", { globalScope: true });
    fake.seedEditor("ed_good", { globalScope: true });
    fake.seedUser({ id: "ed_bad", email: "bad@example.test" });
    fake.seedUser({ id: "ed_good", email: "good@example.test" });
    seedRequest();

    const realCount = fake.mutable.editRequest.count.bind(fake.mutable.editRequest);
    let calls = 0;
    fake.mutable.editRequest.count = async (args: unknown) => {
      calls += 1;
      if (calls === 1) throw new Error("poisoned row");
      return realCount(args);
    };
    try {
      const r = await runEditorJobDigest({ now: NOW });
      expect(r.errors).toBe(1);
      // A poisoned row must never stall a fan-out — that pattern has bitten
      // this repo before.
      expect(r.emailed).toBe(1);
    } finally {
      fake.mutable.editRequest.count = realCount;
    }
  });

  it("the per-run recipient cap defers the overflow rather than blasting", async () => {
    for (let i = 0; i < 5; i += 1) {
      fake.seedEditor(`ed_${i}`, { globalScope: true });
      fake.seedUser({ id: `ed_${i}`, email: `e${i}@example.test` });
    }
    seedRequest();

    const r = await runEditorJobDigest({ now: NOW, cap: 2 });
    // The 2026-06-11 incident: a 200-email run ate the Resend daily quota and
    // starved transactional mail.
    expect(r.scanned).toBe(2);
    expect(r.overflow).toBe(3);
    expect(rows()).toHaveLength(2);
  });
});

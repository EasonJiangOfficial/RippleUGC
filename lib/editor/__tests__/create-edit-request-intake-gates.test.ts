/**
 * `createEditRequest` — THE THREE GATES THE SUBMIT DOORS SHARE.
 *
 * Regression cover for editing-intake-02, -04 and -05 (docs/QA-FIX-DOSSIER.md).
 * All three land on ONE function on purpose: the standalone
 * `POST /api/editing/requests`, the composer's `ripple:pool` HAND_OFF
 * (app/api/posts/[id]/route.ts) and `lib/editor/batch-edit-assign.ts` every
 * one route through `createEditRequest`, so a guard here covers all three doors
 * and any fourth one added later — which is exactly what the findings said was
 * missing (each defect was reproduced on TWO doors at once).
 *
 *   -02  `User.autoEditingEnabled = false` was honoured by /editing (redirect)
 *        and by GET /api/creator/editing-queue (`visible: false`) and by NO
 *        submit path: the job was created, 4 credits debited and seven editors
 *        notified for a creator who had switched the feature off, and then had
 *        no page to follow it on.
 *   -04  the in-transaction `select` omitted `plan`, so `isTrialFunded`'s
 *        `plan === "ADMIN"` exemption never fired and an ADMIN row carrying
 *        `trialEndsAt` was unlimited on screen and capped at 5 inside the
 *        transaction, with five rows stamped `trialSubsidised`.
 *   -05  a duplicate `clientKey` carrying a NEWLY staged clip answered
 *        "sent" (`duplicate: true`) and neither attached nor deleted it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
// Included monthly edits (2026-10-23). 0 left = every video is paid, which is
// the money this suite asserts. The real count is proven on Postgres in
// lib/editor/__tests__/monthly-edit-budget.db.test.ts.
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async () => 0),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import { createEditRequest, editRequestAssetPrefix } from "@/lib/editor/requests";

/** See the contained-cast note in `fake-marketplace-prisma.ts`. */
const db = fake.client as unknown as PrismaClient;

const CREATOR = "u_creator";

function submit(over: Record<string, unknown> = {}) {
  return createEditRequest({
    creatorUserId: CREATOR,
    plan: "PRO",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    title: "A job",
    ...over,
  } as Parameters<typeof createEditRequest>[0]);
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

describe("editing-intake-02 — the creator's own auto-editing switch", () => {
  it("refuses the submit, charges nothing and creates nothing when the switch is OFF", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO", ...({ autoEditingEnabled: false } as object) });
    await fake.seedCredits(CREATOR, 20);

    const res = await submit();

    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toBe("EDITING_DISABLED");
    // Not `PLAN_NOT_ELIGIBLE`: no upgrade fixes it, so the refusal must not
    // carry the plan vocabulary the client turns into a "Choose a plan" button.
    expect(!res.ok && res.status).toBe(403);
    // NOTHING MOVED. The refusal is raised before the debit precisely because
    // this function returns rather than throws, and a return COMMITS.
    expect(
      (await db.creditAccount.findUnique({ where: { userId: CREATOR } }))?.balanceCredits.toNumber(),
    ).toBe(20);
    expect(fake.editRequests.size).toBe(0);
  });

  it("control — the same submit with the switch ON is charged and created", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO", ...({ autoEditingEnabled: true } as object) });
    await fake.seedCredits(CREATOR, 20);

    const res = await submit();

    expect(res.ok).toBe(true);
    expect(res.ok && res.creditsCharged).toBe(4);
    expect(fake.editRequests.size).toBe(1);
  });

  it("an UNSET column reads as ON — an unmigrated row is never locked out", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);

    expect((await submit()).ok).toBe(true);
  });
});

describe("editing-intake-04 — the in-transaction select IS the gate", () => {
  /**
   * The fake returns WHOLE ROWS and ignores `select`, so the defect itself
   * (an ADMIN exemption that cannot fire because `plan` was not read) is
   * invisible to it — the hunter's own file says so and runs against a real
   * database instead. What IS assertable here, and is the thing that
   * regresses, is the `select` the transaction actually sends. Trim either
   * key and this fails.
   */
  it("reads `plan` and `autoEditingEnabled` on the creator, inside the transaction", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);

    const selects: Array<Record<string, unknown>> = [];
    const original = fake.mutable.user.findUnique;
    fake.mutable.user.findUnique = async (args?: unknown) => {
      const a = args as { select?: Record<string, unknown> } | undefined;
      if (a?.select) selects.push(a.select);
      return original(args);
    };

    expect((await submit()).ok).toBe(true);
    fake.mutable.user.findUnique = original;

    const trialSelect = selects.find((s) => "trialEndsAt" in s);
    expect(trialSelect).toBeDefined();
    // `plan` — without it `isTrialFunded`'s ADMIN exemption is unreachable in
    // the transaction while `remainingTrialEdits` (which DOES select it) says
    // the account is not on a trial at all.
    expect(trialSelect).toMatchObject({
      stripeSubscriptionId: true,
      trialEndsAt: true,
      plan: true,
      autoEditingEnabled: true,
    });
  });

  it("an ADMIN row carrying trialEndsAt is not capped at five", async () => {
    // The end-to-end half of -04, as far as the fake can carry it: with `plan`
    // in the snapshot, `isTrialFunded` exempts ADMIN, so no row is stamped
    // subsidised and the sixth submit is admitted.
    fake.seedUser({
      id: CREATOR,
      plan: "ADMIN",
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000),
      stripeSubscriptionId: null,
    });
    await fake.seedCredits(CREATOR, 100);

    const results = [];
    for (let i = 1; i <= 6; i += 1) {
      results.push(
        await createEditRequest({
          creatorUserId: CREATOR,
          plan: "ADMIN",
          referenceVideoId: `https://www.tiktok.com/@ref/video/${i}`,
          title: `admin video ${i}`,
        }),
      );
    }

    expect(results.map((r) => (r.ok ? "ok" : r.reason))).toEqual(Array(6).fill("ok"));
    expect(
      [...fake.editRequests.values()].filter(
        (r) => (r as { trialSubsidised?: boolean }).trialSubsidised === true,
      ),
    ).toHaveLength(0);
  });
});

describe("editing-intake-05 — a duplicate submit carries clips too", () => {
  const clip = (n: string) => ({
    kind: "VIDEO" as const,
    storagePath: `${editRequestAssetPrefix(CREATOR)}dup/${n}.mp4`,
    filename: `${n}.mp4`,
    contentType: "video/mp4",
    sizeBytes: 1024,
  });

  beforeEach(async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 40);
  });

  it("attaches the NEW clip to the original request and charges nothing again", async () => {
    const first = await submit({ clientKey: "dup-key-000001", assets: [clip("a")] });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await submit({
      clientKey: "dup-key-000001",
      assets: [clip("a"), clip("b")],
    });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.duplicate).toBe(true);
    expect(second.editRequestId).toBe(first.editRequestId);
    // ONE request, ONE debit — the property the deterministic key exists for.
    expect(fake.editRequests.size).toBe(1);

    const attached = [...fake.editRequestAssets.values()]
      .filter((a) => (a as { editRequestId: string }).editRequestId === first.editRequestId)
      .map((a) => (a as { storagePath: string }).storagePath)
      .sort();
    // INVARIANT: after a response that says "sent", every clip the creator
    // handed over is ON the job. Before the fix `b` was on neither the job nor
    // — since the route only discards on a REFUSAL — anywhere but the bucket.
    expect(attached).toEqual([clip("a").storagePath, clip("b").storagePath]);
  });

  it("is idempotent — a third identical press attaches nothing more", async () => {
    const first = await submit({ clientKey: "dup-key-000002", assets: [clip("a")] });
    expect(first.ok).toBe(true);
    await submit({ clientKey: "dup-key-000002", assets: [clip("a"), clip("b")] });
    await submit({ clientKey: "dup-key-000002", assets: [clip("a"), clip("b")] });

    expect(fake.editRequestAssets.size).toBe(2);
  });
});

describe("new pool intake defaults its linked post to Editing once", () => {
  it("refuses a handoff whose post reference detached before the transaction, without debiting", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_ref_detached", new Date());
    post.userId = CREATOR;
    post.referenceVideoId = null;
    const result = await submit({ scheduledPostId: post.id, clientKey: `post-handoff:${post.id}` });
    expect(result).toMatchObject({ ok: false, status: 409, reason: "NO_REFERENCE_VIDEO" });
    expect(fake.editRequests.size).toBe(0);
    expect((await db.creditAccount.findUnique({ where: { userId: CREATOR } }))?.balanceCredits.toNumber()).toBe(20);
  });
  it("refuses a request created after its linked post was cancelled", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_cancelled_before_edit", new Date());
    post.userId = CREATOR;
    post.status = "CANCELLED";

    const result = await submit({ scheduledPostId: post.id });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toBe("PUBLISHING_TRANSPORT_OWNED");
    expect(fake.editRequests.size).toBe(0);
    expect(
      (await db.creditAccount.findUnique({ where: { userId: CREATOR } }))?.balanceCredits.toNumber(),
    ).toBe(20);
  });

  it("moves the owned planner row and leaves a later manual move alone on retry", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_edit_default", new Date());
    post.userId = CREATOR;
    post.creativePhase = "FILMING";
    const input = { scheduledPostId: post.id, clientKey: "editing-default-retry" };
    const first = await submit(input);
    expect(first.ok).toBe(true);
    expect(post.creativePhase).toBe("EDITING");
    post.creativePhase = "FEEDBACK";
    const retry = await submit(input);
    expect(retry.ok && retry.duplicate).toBe(true);
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(fake.editRequests.size).toBe(1);
  });

  it("clears a stale NAMED hand-off note on the linked row, in the same write", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_stale_note", new Date());
    post.userId = CREATOR;
    post.creativePhase = "FILMING";
    post.editorHandOffNote = "X";
    const result = await submit({ scheduledPostId: post.id });
    expect(result.ok).toBe(true);
    expect(post.editorHandOffNote).toBeNull();
  });

  // ── F4: ONE POST, ONE EDITOR JOB (named HAND_OFF vs pool send) ──────────
  // The named door's write, exactly as app/api/posts/[id]/route.ts guards it:
  // only a row with no job clock may take the claim clock.
  const namedHandOff = (postId: string) =>
    db.scheduledPost.updateMany({
      where: { id: postId, editClaimDueAt: null, editDeliveryDueAt: null },
      data: { creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z") },
    });

  it("F4: a named HAND_OFF and a pool send at once: exactly one wins, and the pool charges nothing", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_named_vs_pool", new Date());
    post.userId = CREATOR;
    post.creativePhase = "EDITING";

    const [named, pool] = await Promise.all([namedHandOff(post.id), submit({ scheduledPostId: post.id })]);

    expect(named.count).toBe(1);
    expect(pool.ok).toBe(false);
    expect(!pool.ok && pool.status).toBe(409);
    expect(!pool.ok && pool.reason).toBe("POST_WITH_NAMED_EDITOR");
    expect(!pool.ok && pool.message).toBe("This post is already with your editor.");
    expect(fake.editRequests.size).toBe(0);
    expect(
      (await db.creditAccount.findUnique({ where: { userId: CREATOR } }))?.balanceCredits.toNumber(),
    ).toBe(20);
  });

  it("F4: a named job landing between the pool's read and its post write THROWS (rolls the debit back) and answers 409", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_named_mid_tx", new Date());
    post.userId = CREATOR;
    // The named commit lands after the debit, right before the post write
    // (Postgres' row lock makes this order unreachable; the guard must hold
    // anyway). The fake does not model rollback, so the assertion is that the
    // transaction THREW: in Postgres a throw is what rolls the debit back.
    // Contained cast, as the fake's own docblock prescribes for stubbing.
    const c = fake.client as unknown as {
      editRequest: { create: (args: unknown) => Promise<unknown> };
      $transaction: (fn: (tx: unknown) => Promise<unknown>, opts?: unknown) => Promise<unknown>;
    };
    const realCreate = c.editRequest.create;
    c.editRequest.create = async (args) => {
      const created = await realCreate(args);
      await namedHandOff(post.id);
      return created;
    };
    const realTx = c.$transaction;
    let threw = false;
    c.$transaction = async (fn, opts) => {
      try { return await realTx(fn, opts); } catch (err) { threw = true; throw err; }
    };
    try {
      const pool = await submit({ scheduledPostId: post.id });
      expect(threw).toBe(true);
      expect(pool).toMatchObject({ ok: false, status: 409, reason: "POST_WITH_NAMED_EDITOR" });
    } finally {
      c.editRequest.create = realCreate;
      c.$transaction = realTx;
    }
  });

  it("a refused send leaves the stale note untouched (refusal changes nothing)", async () => {
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    const post = fake.seedScheduledPost("post_refused_note", new Date());
    post.userId = CREATOR;
    post.status = "CANCELLED";
    post.editorHandOffNote = "X";
    const result = await submit({ scheduledPostId: post.id });
    expect(result.ok).toBe(false);
    expect(post.editorHandOffNote).toBe("X");
  });
});

/**
 * Q12.4 — THE TWO-WAY NOTIFICATIONS, AND THE THREE BOUNDS ON THE FAN-OUT.
 *
 * Owner, verbatim: "the creator and also the editor should get notified when
 * they get videos and stuff and when the editing is done."
 *
 * ═══ WHAT IS ASSERTED, AND WHY IT IS NOT VACUOUS ═══════════════════════════
 * Two of these properties genuinely can only be observed through the transport,
 * so `createNotification` is the ONE thing mocked — and it is mocked as an
 * INSTRUMENT (it records recipients, measures peak concurrency, and can be made
 * to throw), not as a rubber stamp. The recipient SET is asserted as a set of
 * ids derived from real `EditorProfile` / `BrandTeamMember` rows in the fake, so
 * loosening the scope predicate changes the assertion; the failure-isolation
 * test asserts LEDGER STATE after every notification throws, which no spy count
 * could tell you.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

/**
 * The instrumented transport. `calls` is the evidence for the recipient set;
 * `peakInFlight` is the evidence for the concurrency bound; `mode` lets a test
 * make every write fail without touching production code.
 */
const notify = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{
      userId: string;
      type: string;
      title: string;
      body: string;
      linkUrl?: string;
      dedupeKey?: string;
      skipEmail?: boolean;
    }>,
    peakInFlight: 0,
    inFlight: 0,
    mode: "ok" as "ok" | "throw" | "fail" | "hang",
    delayMs: 0,
  };
  return state;
});

/**
 * The EMAIL send layer, instrumented rather than stubbed.
 *
 * ⚠️ MOCKED AT lib/editor/request-emails.ts, WHICH IS THE LAYER ABOVE THE
 * OUTBOX AND TWO LAYERS ABOVE ANY PROVIDER. Nothing in this suite can reach
 * Resend or SES even in principle. What it records is WHICH message
 * notifications.ts asked for and with what arguments — the only thing this file
 * is the right place to assert. Whether the outbox row is idempotent, escaped
 * and preference-gated is lib/editor/__tests__/marketplace-emails.test.ts's job.
 */
const emails = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; params: Record<string, unknown> }>,
}));

vi.mock("@/lib/editor/request-emails", () => {
  const record =
    (fn: string) => async (params: Record<string, unknown>) => {
      emails.calls.push({ fn, params });
      return { sent: true, deduped: false };
    };
  return {
    sendEditorClaimConfirmedEmail: vi.fn(record("editorClaimConfirmed")),
    sendEditorClaimReturnedEmail: vi.fn(record("editorClaimReturned")),
    sendCreatorRequestClaimedEmail: vi.fn(record("creatorClaimed")),
    sendCreatorRequestDeliveredEmail: vi.fn(record("creatorDelivered")),
    sendCreatorRequestReturnedEmail: vi.fn(record("creatorReturned")),
    sendCreatorRequestCancelledEmail: vi.fn(record("creatorCancelled")),
    sendCreatorPostHeldEmail: vi.fn(record("creatorPostHeld")),
    sendCreatorPostRescheduleEmail: vi.fn(record("creatorPostReschedule")),
    resolveMailableUser: vi.fn(async () => ({ email: "e@x.test", name: "E" })),
  };
});

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: Record<string, unknown>) => {
    notify.calls.push(params as never);
    notify.inFlight += 1;
    notify.peakInFlight = Math.max(notify.peakInFlight, notify.inFlight);
    try {
      if (notify.delayMs > 0) {
        await new Promise((r) => setTimeout(r, notify.delayMs));
      }
      if (notify.mode === "throw") throw new Error("notification transport down");
      if (notify.mode === "fail") return { ok: false, error: "write failed" };
      if (notify.mode === "hang") {
        await new Promise(() => {
          /* never resolves — the deadline must win */
        });
      }
      return { ok: true, notificationId: `n_${notify.calls.length}` };
    } finally {
      notify.inFlight -= 1;
    }
  }),
}));

import {
  EDITOR_FANOUT_CONCURRENCY,
  EDITOR_FANOUT_DEADLINE_MS,
  EDITOR_FANOUT_MAX_RECIPIENTS,
  EDITOR_MARKETPLACE_PATH,
  EDITOR_JOBS_PATH,
  notifyCreatorPostHeldByOpenEditRequest,
  notifyCreatorRequestCancelled,
  notifyCreatorRequestReturnedToPool,
  notifyEditorClaimConfirmed,
  notifyEditorsRequestAvailable,
} from "@/lib/editor/notifications";
import {
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
  EDIT_REQUEST_REF_TYPE,
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
  repoolLateEditRequest,
} from "@/lib/editor/requests";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";

const CREATOR = "u_creator";
const ORG_A = "org_a";
const ORG_B = "org_b";

async function seedFundedCreator(brandId: string | null = ORG_A) {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId });
  await fake.seedCredits(CREATOR, 100);
}

async function submitRequest(brandId: string | null = ORG_A) {
  const res = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId,
    title: "Gym bag essentials",
  });
  if (!res.ok) throw new Error(`setup failed: ${res.reason}`);
  return res;
}

const recipientsOfType = (type: string) =>
  notify.calls.filter((c) => c.type === type).map((c) => c.userId).sort();

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  notify.calls = [];
  notify.peakInFlight = 0;
  notify.inFlight = 0;
  notify.mode = "ok";
  notify.delayMs = 0;
  emails.calls.length = 0;
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the recipient set — exactly the editors who could take the job", () => {
  it("global editors + the org's ACTIVE brand seats, and nobody else", async () => {
    await seedFundedCreator(ORG_A);

    fake.seedEditor("ed_global", { globalScope: true });
    fake.seedEditor("ed_brand_a", { brandId: ORG_A });
    // ── The four populations that must NOT be notified. ──────────────────
    fake.seedEditor("ed_brand_b", { brandId: ORG_B }); // another org
    fake.seedEditor("ed_inactive_global", { globalScope: true, active: false });
    fake.seedEditor("ed_inactive_brand", { brandId: ORG_A, active: false });
    // A team seat with NO EditorProfile at all — Q15 makes marketplace access
    // an admin grant, so a legacy per-creator editor is not spammed.
    fake.teamMembers.set("btm_legacy", {
      id: "btm_legacy",
      brandId: ORG_A,
      userId: "ed_legacy_no_profile",
      role: "EDITOR",
      invitedAt: new Date(),
    });

    await submitRequest(ORG_A);

    expect(recipientsOfType("EDITOR_REQUEST_AVAILABLE")).toEqual([
      "ed_brand_a",
      "ed_global",
    ]);
  });

  it("a BRAND-NULL (own-content) request reaches global editors only", async () => {
    await seedFundedCreator(null);
    fake.seedEditor("ed_global", { globalScope: true });
    fake.seedEditor("ed_brand_a", { brandId: ORG_A });

    await submitRequest(null);

    // No org ⇒ no brand seats to include. A brand editor must NOT start seeing
    // every own-content request on the platform.
    expect(recipientsOfType("EDITOR_REQUEST_AVAILABLE")).toEqual(["ed_global"]);
  });

  it("an editor holding BOTH a brand seat and global scope is notified ONCE", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_both", { brandId: ORG_A, globalScope: true });

    await submitRequest(ORG_A);

    expect(recipientsOfType("EDITOR_REQUEST_AVAILABLE")).toEqual(["ed_both"]);
  });

  /**
   * ⚠️ THIS GUARD WAS INVERTED, NOT DELETED, WHEN EMAIL SHIPPED (owner
   * 2026-08-08). It used to read "email is out of scope this wave", and after
   * the marketplace emails landed that sentence would have asserted the WRONG
   * contract — a green test claiming no mail is sent while mail is very much
   * being sent.
   *
   * The rule it now guards is stronger and is the actual design decision:
   *   1. `skipEmail: true` STAYS on every `createNotification` call, forever.
   *      It switches off `createNotification`'s GENERIC one-shell-fits-all
   *      email path (lib/notification-service.ts). Turning that on would ship
   *      unreviewed copy AND put a `User.findUnique` + an outbox write per
   *      recipient inside the creator's charged submit — the exact hazard the
   *      original opt-out existed for.
   *   2. The REAL templates go out through lib/editor/request-emails.ts
   *      instead, which is asserted separately in
   *      lib/editor/__tests__/marketplace-emails.test.ts against a mocked
   *      OUTBOX (never a provider).
   *
   * Deleting (1) would silently re-enable the generic path on top of the real
   * one and DOUBLE every message.
   */
  it("the GENERIC notification-service email path stays switched off on every call", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_global", { globalScope: true });
    const created = await submitRequest(ORG_A);
    await claimEditRequest(created.editRequestId, "ed_global", null);
    await notifyCreatorRequestCancelled("er_x", CREATOR, 4);

    expect(notify.calls.length).toBeGreaterThan(0);
    for (const call of notify.calls) {
      expect(call.skipEmail, `type=${call.type}`).toBe(true);
    }
  });

  /**
   * The other half of the same contract, and the half that would otherwise be
   * unobservable: the module must not have quietly stopped calling the real
   * email layer. Asserted at the SEND-LAYER boundary (mocked at the top of this
   * file) rather than by counting outbox rows, because what matters here is
   * that notifications.ts still invokes it for the two directions the owner
   * named — the editor's confirmation and the creator's "it's ready".
   */
  it("the REAL marketplace email layer IS invoked for both sides of a claim", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_global", { globalScope: true });
    const created = await submitRequest(ORG_A);

    emails.calls.length = 0;
    await claimEditRequest(created.editRequestId, "ed_global", null);

    expect(emails.calls.map((c) => c.fn).sort()).toEqual([
      "creatorClaimed",
      "editorClaimConfirmed",
    ]);
    const editorMail = emails.calls.find((c) => c.fn === "editorClaimConfirmed")!;
    expect(editorMail.params.editorUserId).toBe("ed_global");
    // The count comes from the claim transaction (which read it under the
    // advisory lock), NOT from a second query — so it is exactly what the cap
    // was enforced against.
    expect(editorMail.params.activeClaims).toBe(1);
  });

  /**
   * ⚠️ THE FAN-OUT DELIBERATELY SENDS NO EMAIL, and this is the guard that
   * keeps it that way. Even now that every job gets its own email (owner:
   * "an email for every job"), that send still does not belong on the
   * creator's charged submit path — it happens from the near-real-time
   * worker/editor-job-notify.ts tick instead. A future "just add an email
   * here too" would be a one-line change to a bounded loop that runs inside a
   * CHARGED creator submit, and nothing else in the suite would notice.
   */
  it("notifyEditorsRequestAvailable enqueues NO email, however many editors are in scope", async () => {
    await seedFundedCreator(ORG_A);
    for (let i = 0; i < 12; i += 1) {
      fake.seedEditor(`ed_fan_${i}`, { globalScope: true });
    }

    emails.calls.length = 0;
    const res = await notifyEditorsRequestAvailable("er_fan", ORG_A, "A job");

    // The IN-APP fan-out really did reach all twelve...
    expect(res.attempted).toBe(12);
    expect(res.delivered).toBe(12);
    // ...and produced zero email work on the creator's request path.
    expect(emails.calls).toEqual([]);
  });

  /**
   * ⚠️ REWRITTEN 2026-08-28. This used to assert that EVERY editor
   * notification links to `EDITOR_MARKETPLACE_PATH`, which pinned a real bug
   * rather than a property: `/editor/marketplace` renders the OPEN POOL only.
   * The CLAIMED and DELIVERED rows live on `/editor/jobs`
   * (`EditorClaimedJobsPanel`, mounted by components/editing/EditorJobsView),
   * so "You claimed this edit" pointed at a page on which that job, by
   * construction, does not appear — under an email button reading "Open the
   * job". No case was dropped: both notifications are still asserted, and each
   * is now asserted against the page that actually shows it.
   */
  it("editor notifications deep-link to the page each job is actually on", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_global", { globalScope: true });
    const created = await submitRequest(ORG_A);
    await claimEditRequest(created.editRequestId, "ed_global", null);

    const editorCalls = notify.calls.filter((c) => c.type.startsWith("EDITOR_"));
    expect(editorCalls.length).toBe(2);

    // The OPEN POOL fan-out — the job is unclaimed, so the marketplace is
    // exactly where the recipient goes to take it.
    const available = editorCalls.find(
      (c) => c.type === "EDITOR_REQUEST_AVAILABLE",
    );
    expect(available?.linkUrl).toBe(EDITOR_MARKETPLACE_PATH);

    // The CLAIM CONFIRMATION — the job is theirs now, and a job you hold is
    // not on the marketplace board.
    const claimed = editorCalls.find((c) => c.type === "EDITOR_REQUEST_CLAIMED");
    expect(claimed?.linkUrl).toBe(EDITOR_JOBS_PATH);

    // Still the original guarantee underneath both: no editor notification may
    // point anywhere but a real editor page.
    for (const call of editorCalls) {
      expect([EDITOR_MARKETPLACE_PATH, EDITOR_JOBS_PATH]).toContain(
        call.linkUrl,
      );
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the fan-out is BOUNDED", () => {
  it("caps the recipient list and reports it as truncated", async () => {
    const over = EDITOR_FANOUT_MAX_RECIPIENTS + 25;
    for (let i = 0; i < over; i += 1) {
      fake.seedEditor(`ed_${i}`, { globalScope: true });
    }

    const res = await notifyEditorsRequestAvailable("er_1", null, "A job");

    expect(res.truncated).toBe(true);
    expect(res.attempted).toBe(EDITOR_FANOUT_MAX_RECIPIENTS);
    expect(notify.calls).toHaveLength(EDITOR_FANOUT_MAX_RECIPIENTS);
  });

  it("never has more than EDITOR_FANOUT_CONCURRENCY writes in flight", async () => {
    for (let i = 0; i < 40; i += 1) {
      fake.seedEditor(`ed_${i}`, { globalScope: true });
    }
    // A real await inside each write, so overlapping calls actually overlap —
    // without it every call would resolve before the next began and the peak
    // would be 1 no matter how broken the batching was.
    notify.delayMs = 2;

    await notifyEditorsRequestAvailable("er_1", null, "A job");

    expect(notify.calls).toHaveLength(40);
    expect(notify.peakInFlight).toBeGreaterThan(1);
    expect(notify.peakInFlight).toBeLessThanOrEqual(EDITOR_FANOUT_CONCURRENCY);
  });

  it("a hung transport is abandoned at the deadline instead of blocking forever", async () => {
    for (let i = 0; i < 16; i += 1) {
      fake.seedEditor(`ed_${i}`, { globalScope: true });
    }
    notify.mode = "hang";

    const startedAt = Date.now();
    const res = await notifyEditorsRequestAvailable("er_1", null, "A job");
    const elapsed = Date.now() - startedAt;

    expect(res.timedOut).toBe(true);
    // Bounded by the deadline (plus scheduling slack), NOT unbounded.
    expect(elapsed).toBeLessThan(EDITOR_FANOUT_DEADLINE_MS * 2);
    // Only the FIRST chunk was ever dispatched — the rest were never started.
    expect(notify.calls.length).toBeLessThanOrEqual(EDITOR_FANOUT_CONCURRENCY);
  }, 20_000);

  it("dedupes per (request, editor) so a Q14 re-offer cannot spam", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    await notifyEditorsRequestAvailable("er_1", null, "A job");
    await notifyEditorsRequestAvailable("er_1", null, "A job re-opened");

    const keys = notify.calls.map((c) => c.dedupeKey);
    expect(keys).toEqual([
      "editor-request-available:er_1:ed_1",
      "editor-request-available:er_1:ed_1",
    ]);
    // Same key twice ⇒ the notification layer's @unique collapses the second.
    expect(new Set(keys).size).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a notification can NEVER roll back or fail the request", () => {
  it("every notification THROWING still commits and charges the request", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_global", { globalScope: true });
    notify.mode = "throw";

    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "https://www.tiktok.com/@ref/video/1",
      brandId: ORG_A,
      title: "Gym bag essentials",
    });

    // ── STATE, not a spy: the row exists and the LEDGER holds the debit. ───
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.creditsCharged).toBe(4);

    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);

    const ledger = fake.ledgerFor(EDIT_REQUEST_REF_TYPE, created.editRequestId);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].type).toBe("DEBIT");
    expect(ledger[0].amountCredits).toBe(-4);
  });

  it("a THROWING claim confirmation still leaves the claim won", async () => {
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    const created = await submitRequest(ORG_A);

    notify.mode = "throw";
    const claim = await claimEditRequest(created.editRequestId, "ed_1", ORG_A);

    expect(claim.ok).toBe(true);
    const row = fake.editRequests.get(created.editRequestId)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(row.editorUserId).toBe("ed_1");
  });

  it("a failing transport is REPORTED, not swallowed into a false success", async () => {
    fake.seedEditor("ed_1", { globalScope: true });
    fake.seedEditor("ed_2", { globalScope: true });
    notify.mode = "fail";

    const res = await notifyEditorsRequestAvailable("er_1", null, "A job");

    expect(res.attempted).toBe(2);
    expect(res.delivered).toBe(0);
    expect(res.failed).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the claim CONFIRMATION goes to the winner, and only the winner", () => {
  it("exactly one editor is confirmed after a two-way race", async () => {
    await seedFundedCreator(ORG_A);
    const created = await submitRequest(ORG_A);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });
    notify.calls = [];

    const [a, b] = await Promise.all([
      claimEditRequest(created.editRequestId, "ed_1", ORG_A),
      claimEditRequest(created.editRequestId, "ed_2", ORG_A),
    ]);

    const winner = [a, b].find((r) => r.ok);
    expect(winner).toBeDefined();

    const confirmed = recipientsOfType("EDITOR_REQUEST_CLAIMED");
    expect(confirmed).toHaveLength(1);
    // …and it is the editor who actually holds the row.
    expect(confirmed[0]).toBe(fake.editRequests.get(created.editRequestId)!.editorUserId);
  });

  it("returns false rather than throwing when the request is gone", async () => {
    await expect(
      notifyEditorClaimConfirmed("er_missing", "ed_1"),
    ).resolves.toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q14 — the two cancellation causes produce two different messages", () => {
  it("CLAIM_TIMEOUT and DELIVERY_TIMEOUT do not share a title or a body", async () => {
    await notifyCreatorRequestCancelled("er_1", CREATOR, 4, "CLAIM_TIMEOUT");
    await notifyCreatorRequestCancelled("er_2", CREATOR, 4, "DELIVERY_TIMEOUT");

    const [unclaimed, undelivered] = notify.calls;
    expect(unclaimed.title).not.toBe(undelivered.title);
    expect(unclaimed.body).not.toBe(undelivered.body);
    expect(unclaimed.body).toContain("No editor picked this up");
    expect(undelivered.body).toContain("didn't deliver in time");
    // Both still say what happened to the money.
    expect(unclaimed.body).toContain("4 credits");
    expect(undelivered.body).toContain("4 credits");
  });

  it("a non-metered creator is told it was cancelled WITHOUT a credit figure", async () => {
    await notifyCreatorRequestCancelled("er_1", CREATOR, 0, "CLAIM_TIMEOUT");
    expect(notify.calls[0].body).not.toContain("credit");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("owner decision 2026-08-03 — the creator is told when their job goes back to the pool", () => {
  it("returns false rather than throwing when the request is gone", async () => {
    await expect(
      notifyCreatorRequestReturnedToPool("er_missing", CREATOR),
    ).resolves.toBe(false);
  });

  it("notifies the CREATOR (not just editors) when a job goes back to the pool", async () => {
    // ⚠️ THE TRIGGER MOVED, THE GUARANTEE DID NOT. Owner decision 2026-08-03:
    // the creator must be told when their job returns to the pool. The SWEEP
    // used to do the re-pooling; since 2026-08-15 the CREATOR does
    // (`repoolLateEditRequest`), so this drives their choice instead. The same
    // notification, the same dedupe key, the same copy.
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    const created = await submitRequest(ORG_A);
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
    notify.calls = [];

    // Past the delivery deadline, which is what unlocks the choice.
    const afterDelivery = new Date(Date.now() + EDIT_REQUEST_DELIVERY_WINDOW_MS + 1000);
    const res = await repoolLateEditRequest(
      created.editRequestId,
      CREATOR,
      afterDelivery,
    );
    expect(res.ok).toBe(true);

    const toCreator = notify.calls.filter(
      (c) => c.type === "EDIT_REQUEST_RETURNED_TO_POOL",
    );
    expect(toCreator).toHaveLength(1);
    expect(toCreator[0].userId).toBe(CREATOR);
    expect(toCreator[0].body).toContain("didn't deliver in time");
    expect(toCreator[0].body).not.toMatch(/\d credits? went back/); // nothing was refunded here
    // Per (request, RECLAIM ATTEMPT) — the `:1` is the first re-pool. See the
    // "told TWICE" test below for why the attempt number had to join the key.
    expect(toCreator[0].dedupeKey).toBe(
      `edit-request-returned-to-pool:${created.editRequestId}:1`,
    );

    // The pre-existing editor-facing re-offer still fires alongside it — this
    // adds a message, it does not replace one.
    expect(
      notify.calls.some((c) => c.type === "EDITOR_REQUEST_AVAILABLE"),
    ).toBe(true);
  });

  it("⚠️ a creator who re-pools TWICE is told TWICE — the dedupe key is per attempt", async () => {
    // ═══ A DEFECT THIS CHANGE INTRODUCED, FOUND BY ENUMERATING CONSUMERS ═══
    // `EDIT_REQUEST_MAX_RECLAIMS = 1` used to guarantee AT MOST ONE
    // return-to-pool event per request, and BOTH dedupe keys were
    // request-scoped *because of that guarantee* — each said so in a comment:
    //
    //     edit-request-returned-to-pool:<id>     (in-app)
    //     creator-request-returned:<id>          (outbox)
    //
    // Creator-driven re-pooling is uncapped, so those keys would have swallowed
    // every re-pool after the first: the creator presses a button, makes a
    // decision about their own money, and hears nothing at all. Both keys now
    // carry `reclaimCount`.
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });
    const created = await submitRequest(ORG_A);
    notify.calls = [];

    // First late job → first re-pool.
    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
    const t1 = new Date(Date.now() + EDIT_REQUEST_DELIVERY_WINDOW_MS + 1000);
    expect((await repoolLateEditRequest(created.editRequestId, CREATOR, t1)).ok).toBe(true);

    // A second editor takes it and is ALSO late → second re-pool.
    await claimEditRequest(created.editRequestId, "ed_2", ORG_A);
    const t2 = new Date(t1.getTime() + EDIT_REQUEST_DELIVERY_WINDOW_MS + 1000);
    expect((await repoolLateEditRequest(created.editRequestId, CREATOR, t2)).ok).toBe(true);

    const returned = notify.calls.filter(
      (c) => c.type === "EDIT_REQUEST_RETURNED_TO_POOL",
    );
    // TWO messages for TWO decisions — under the old request-scoped key the
    // second was deduped into silence.
    expect(returned).toHaveLength(2);
    expect(new Set(returned.map((c) => c.dedupeKey)).size).toBe(2);
    // ...and the keys are per (request, attempt), not random.
    expect(returned[0].dedupeKey).toBe(
      `edit-request-returned-to-pool:${created.editRequestId}:1`,
    );
    expect(returned[1].dedupeKey).toBe(
      `edit-request-returned-to-pool:${created.editRequestId}:2`,
    );
  });

  it("a cancelled-outright late job does NOT send the return-to-pool message", async () => {
    // The two outcomes are different stories and must not collapse into one:
    // "another editor is picking this up" and "this is over, here are your
    // credits" cannot both be true. Driven through the grace-expiry path, which
    // is the only one that still cancels a late job automatically.
    await seedFundedCreator(ORG_A);
    fake.seedEditor("ed_1", { brandId: ORG_A });
    const created = await submitRequest(ORG_A);

    await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
    notify.calls = [];

    const afterGrace = new Date(
      Date.now() +
        EDIT_REQUEST_DELIVERY_WINDOW_MS +
        EDIT_REQUEST_LATE_DECISION_GRACE_MS +
        1000,
    );
    const summary = await sweepEditRequestTimeouts(afterGrace);

    expect(summary.cancelledAbandoned).toBe(1);
    expect(
      notify.calls.some((c) => c.type === "EDIT_REQUEST_RETURNED_TO_POOL"),
    ).toBe(false);
    expect(
      notify.calls.some((c) => c.type === "EDIT_REQUEST_CANCELLED"),
    ).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE POOL HOLD IS ANNOUNCED ONCE PER JOB, NOT ONCE PER POST (review 2026-09-05)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The defect: `notifyCreatorPostHeldByOpenEditRequest` keyed the inbox message
 * `post-held-open-edit-request:<postId>` and the email
 * `creator-post-held:<postId>:OPEN_EDIT_REQUEST`. Both dedupes are PERMANENT —
 * `createNotification` catches P2002 on the unique `dedupeKey`, and the outbox
 * collapses on `messageKey` — while the product deliberately supports sending
 * the SAME row to the pool again (`spentAttempts`, app/api/posts/[id]/route.ts)
 * after a job is cancelled or times out.
 *
 * So on the SECOND hold the creator got no inbox message and no email — only a
 * WARN PostLog. The owner's rule ("a hold nobody is told about is
 * indistinguishable from the post disappearing") broken for every hold after
 * the first. `edit-request-returned-to-pool:<id>:<reclaimCount>` above already
 * carries an id for exactly this reason.
 */
describe("the pool hold's dedupe key carries the HOLDING JOB", () => {
  const POST = "sp_held";

  it("keys both channels on the job, so a second job is a second message", async () => {
    await notifyCreatorPostHeldByOpenEditRequest(POST, CREATOR, "er_first");
    await notifyCreatorPostHeldByOpenEditRequest(POST, CREATOR, "er_second");

    const held = notify.calls.filter((c) => c.type === "POST_HELD_EDIT_GATE");
    expect(held.map((c) => c.dedupeKey)).toEqual([
      `post-held-open-edit-request:${POST}:er_first`,
      `post-held-open-edit-request:${POST}:er_second`,
    ]);

    // ONE suffix, BOTH channels: an inbox key that partitions differently from
    // the outbox key means the creator gets the email and not the in-app
    // message (or the reverse) on their second hold.
    const sent = emails.calls.filter((c) => c.fn === "creatorPostHeld");
    expect(sent.map((c) => c.params.gate)).toEqual([
      "OPEN_EDIT_REQUEST:er_first",
      "OPEN_EDIT_REQUEST:er_second",
    ]);
  });

  it("the SAME job re-announced on the next sweep tick keeps ONE key", async () => {
    // The sweep re-evaluates every tick; the dedupe is what makes that safe.
    await notifyCreatorPostHeldByOpenEditRequest(POST, CREATOR, "er_first");
    await notifyCreatorPostHeldByOpenEditRequest(POST, CREATOR, "er_first");

    const keys = notify.calls
      .filter((c) => c.type === "POST_HELD_EDIT_GATE")
      .map((c) => c.dedupeKey);
    expect(new Set(keys).size).toBe(1);
  });

  it("falls back to the per-post key when no job id was projected", async () => {
    // `openPaidEditRequestId` is total and a caller may not have selected `id`.
    // Worse than per-job, still better than silence — and never a crash.
    await notifyCreatorPostHeldByOpenEditRequest(POST, CREATOR, null);
    const held = notify.calls.filter((c) => c.type === "POST_HELD_EDIT_GATE");
    expect(held[0].dedupeKey).toBe(`post-held-open-edit-request:${POST}`);
    expect(
      emails.calls.filter((c) => c.fn === "creatorPostHeld")[0].params.gate,
    ).toBe("OPEN_EDIT_REQUEST");
  });
});

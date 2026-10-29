/**
 * The CREATOR edit-request HTTP surface:
 *   POST/DELETE /api/editing/requests/upload-url
 *   GET/POST    /api/editing/requests
 *
 * ═══ WHAT IS REAL HERE, AND WHY ════════════════════════════════════════════
 * Only the SESSION, S3 and the rate limiter are mocked. `createEditRequest`,
 * the whole credit engine, the ledger and the ownership guard all run for real
 * against the shared marketplace fake — because the properties under test are
 * exactly the ones a mock would fake away:
 *
 *   - "an insufficient balance leaves NO partial request" is a statement about
 *     a transaction, and is asserted by reading the request store AND the
 *     ledger, not by checking that a spy returned an error;
 *   - "a LITE user never reaches a credit check" is a statement about the ORDER
 *     of real checks, which a mocked `debitCredits` cannot exhibit;
 *   - "contentType/sizeBytes are not client claims" is a statement about which
 *     value reaches the row, and is asserted by making the client's claim and
 *     S3's truth DIFFERENT and then reading the stored row.
 *
 * ═══ NON-VACUITY ═══════════════════════════════════════════════════════════
 * Every guard below was verified by deleting it and observing red. Red counts
 * are recorded in the unit report. The assertions are on STORE STATE (rows,
 * ledger entries, recorded field values) rather than on call counts, because a
 * call-count assertion typically stays green when the guard it "covers" is
 * removed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";
import { PLAN_UPGRADE_ACTION, planRefusalAction } from "@/lib/plan/refusal-action";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

/**
 * The shared marketplace fake covers the EditRequest surface but not the
 * planner-side models this route's GET also reads. Rather than widen a helper
 * another unit owns, the three missing delegates are attached here with real
 * in-memory semantics (a `where` that actually filters, reads that return
 * copies). `Add to Planner`'s own idempotency is proven in
 * lib/editor/__tests__/add-to-planner.test.ts against a fake that additionally
 * models the advisory lock as a mutex — that property needs real serialisation
 * and is not testable here.
 */
const campaigns = new Map<string, Record<string, unknown>>();
const videos = new Map<string, Record<string, unknown>>();
const scheduledPosts = new Map<string, Record<string, unknown>>();

function whereMatches(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where ?? {}).every(([k, v]) => {
    if (v && typeof v === "object" && "in" in (v as object)) {
      return (v as { in: unknown[] }).in.includes(row[k]);
    }
    return row[k] === v;
  });
}

Object.assign(fake.client as Record<string, unknown>, {
  campaign: {
    async findMany({ where }: { where: Record<string, unknown> }) {
      return [...campaigns.values()]
        .filter((c) => whereMatches(c, where))
        .map((c) => ({ ...c }));
    },
  },
  video: {
    async findMany({ where }: { where: Record<string, unknown> }) {
      return [...videos.values()]
        .filter((v) => whereMatches(v, where))
        .map((v) => ({ ...v }));
    },
  },
  scheduledPost: {
    async findMany({ where }: { where: Record<string, unknown> }) {
      return [...scheduledPosts.values()]
        .filter((p) => whereMatches(p, where))
        .map((p) => ({ ...p }));
    },
  },
});

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));

const mockSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockSession(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

// Included monthly edits (2026-10-23). `remaining: 0` = every video is paid,
// which is the money this suite asserts; tests that need included edits set it.
// The real count is proven on Postgres in monthly-edit-budget.db.test.ts.
const monthlyEdits = vi.hoisted(() => ({ remaining: 0 as number | null | "PAUSED" }));
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async () => monthlyEdits.remaining),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

const s3 = vi.hoisted(() => ({
  createSignedUploadUrl: vi.fn(async () => "https://s3.example/signed"),
  headObject: vi.fn(),
  deleteStorageObjects: vi.fn(async () => ({ deleted: 0, errors: [] })),
  listStorageObjects: vi.fn(async () => []),
  deleteStorageObject: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  objectExists: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock("@/lib/storage", () => s3);

import { POST as UPLOAD_URL, DELETE as DISCARD } from "../upload-url/route";
import { GET as BOARD_GET, POST as SUBMIT } from "../route";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";

const CREATOR = "u_creator";
const OTHER = "u_other";

function asCreator(plan = "MAX", userId = CREATOR) {
  mockSession.mockResolvedValue({ userId, plan, error: null });
}

function jsonReq(body: unknown, method = "POST") {
  return new NextRequest("http://localhost/api/editing/requests", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** S3 tells the truth about an object: 4 KB of real MP4. */
function s3Holds(contentType = "video/mp4", contentLength = 4096) {
  s3.headObject.mockResolvedValue({ contentType, contentLength });
}

async function seedCreator(plan = "MAX", credits = 100) {
  fake.seedUser({ id: CREATOR, plan, brandId: null });
  if (credits > 0) await fake.seedCredits(CREATOR, credits);
}

beforeEach(() => {
  fake.reset();
  campaigns.clear();
  videos.clear();
  scheduledPosts.clear();
  vi.clearAllMocks();
  s3.createSignedUploadUrl.mockResolvedValue("https://s3.example/signed");
  s3.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  s3Holds();
  asCreator();
  monthlyEdits.remaining = 0;
});

// ═══════════════════════════════════════════════════════════════════════════
// PRESIGN
// ═══════════════════════════════════════════════════════════════════════════
describe("POST /api/editing/requests/upload-url", () => {
  it("mints a key under THIS creator's prefix — never one the client names", async () => {
    await seedCreator();
    const res = await UPLOAD_URL(
      jsonReq({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 4096 }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.storagePath.startsWith(`edit-requests/${CREATOR}/`)).toBe(true);
    // A client-supplied path is impossible: the request body has no path field
    // at all, and the response's key names this creator only.
    expect(body.storagePath).not.toContain(OTHER);
  });

  it("BINDS THE EXACT BYTE LENGTH INTO THE SIGNATURE", async () => {
    // The defect this closes: a URL minted for a 1-byte file that happily
    // accepts a 2 GB body. Signing Content-Length makes S3 itself refuse a
    // mismatched upload, so the cap is not merely validated — it is enforced.
    await seedCreator();
    await UPLOAD_URL(
      jsonReq({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 4096 }),
    );
    expect(s3.createSignedUploadUrl).toHaveBeenCalledWith(
      expect.stringContaining(`edit-requests/${CREATOR}/`),
      "video/mp4",
      4096,
    );
  });

  it("REJECTS a disallowed type with 415 and mints NO url", async () => {
    await seedCreator();
    const res = await UPLOAD_URL(
      jsonReq({ filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10 }),
    );
    expect(res.status).toBe(415);
    expect(s3.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("REJECTS an oversize file with 413 and mints NO url", async () => {
    await seedCreator();
    const res = await UPLOAD_URL(
      jsonReq({
        filename: "huge.png",
        contentType: "image/png",
        sizeBytes: 900 * 1024 * 1024,
      }),
    );
    expect(res.status).toBe(413);
    expect(s3.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("REJECTS the (N+1)th ingredient with the count cap", async () => {
    await seedCreator();
    const res = await UPLOAD_URL(
      jsonReq({
        filename: "a.png",
        contentType: "image/png",
        sizeBytes: 100,
        existingCount: MAX_INGREDIENTS_PER_REQUEST,
      }),
    );
    expect(res.status).toBe(400);
    expect(s3.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("REFUSES an ineligible plan — a LITE creator gets no storage and no credit check", async () => {
    asCreator("LITE");
    await seedCreator("LITE", 0);
    const res = await UPLOAD_URL(
      jsonReq({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 4096 }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("PLAN_NOT_ELIGIBLE");
    // 2026-09-04, owner: *"Editing is only included in the Pro and Max plans.
    // If that's not reflected in the gating, the interface, and the pricing
    // cards and stuff, make sure it's changed."* The refusal is ACTIONABLE:
    // `planRefusalAction` turns this body into the "Choose a plan" button.
    expect(body.upgradeRequired).toBe(true);
    expect(planRefusalAction(body)).toEqual(PLAN_UPGRADE_ACTION);
    expect(s3.createSignedUploadUrl).not.toHaveBeenCalled();
    // Nothing in the credit system was created for a LITE user.
    expect(fake.credits.accounts.size).toBe(0);
  });

  it("propagates the session error and does no work", async () => {
    mockSession.mockResolvedValue({
      userId: null,
      plan: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await UPLOAD_URL(
      jsonReq({ filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 10 }),
    );
    expect(res.status).toBe(401);
    expect(s3.createSignedUploadUrl).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/editing/requests/upload-url — staged cleanup", () => {
  it("deletes this creator's own staged object", async () => {
    await seedCreator();
    const path = `edit-requests/${CREATOR}/abc/clip.mp4`;
    const res = await DISCARD(jsonReq({ storagePaths: [path] }, "DELETE"));
    expect(res.status).toBe(200);
    expect(s3.deleteStorageObjects).toHaveBeenCalledWith([path], expect.any(AbortSignal));
  });

  it("SILENTLY DROPS a foreign key instead of deleting it", async () => {
    // A delete endpoint that took the client's word for which keys to remove
    // would be an arbitrary-object-deletion primitive aimed at exactly the
    // victim the ownership guard exists to protect.
    await seedCreator();
    const res = await DISCARD(
      jsonReq({ storagePaths: [`edit-requests/${OTHER}/abc/victim.mp4`] }, "DELETE"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 0 });
    expect(s3.deleteStorageObjects).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SUBMIT
// ═══════════════════════════════════════════════════════════════════════════
describe("POST /api/editing/requests", () => {
  const OWN = `edit-requests/${CREATOR}/cuid1/clip.mp4`;

  // ⚠️ EVERY BODY BELOW THAT CARRIES `storagePaths` ALSO CARRIES
  // `autoEdit: true`, AND THAT IS NOT NOISE. Since 2026-08-08 the two are ONE
  // decision — owner: *"material is exclusive to auto edit input… for
  // autoediting material is required not optional, if the toggle is off then
  // dont allow user to upload material"* — so `storagePaths` with the toggle
  // off is a shape this route now REFUSES (`MATERIAL_WITHOUT_AUTO_EDIT`).
  // Without the flag every assertion below would silently have become an
  // assertion about that refusal instead of about the thing it names.
  // The pairing itself is pinned in its own describe at the end of this file.

  it("charges 4 credits and creates the request, with S3's values recorded", async () => {
    await seedCreator("MAX", 100);
    s3Holds("video/quicktime", 987_654);

    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", title: "A cut", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(200);

    expect(fake.editRequests.size).toBe(1);
    const asset = [...fake.editRequestAssets.values()][0]!;
    // THE POINT: the client sent NO contentType and NO sizeBytes at all, and
    // the recorded values are the ones HeadObject reported.
    expect(asset.contentType).toBe("video/quicktime");
    expect(asset.sizeBytes).toBe(987_654);
    expect(asset.kind).toBe("VIDEO");

    const debits = [...fake.credits.ledgerEntries.values()].filter(
      (e) => e.type === "DEBIT",
    );
    expect(debits).toHaveLength(1);
    expect(Math.abs(debits[0]!.amountCredits)).toBe(4);
  });

  // ── Q12.3 ────────────────────────────────────────────────────────────────
  it("REFUSES a submit with no reference video, server-side, charging nothing", async () => {
    await seedCreator();
    for (const bad of [undefined, "", "   "]) {
      const res = await SUBMIT(
        jsonReq({ autoEdit: true, referenceVideoId: bad, storagePaths: [OWN] }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).reason).toBe("NO_REFERENCE_VIDEO");
    }
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  // ── The ownership guard, at the HTTP boundary ────────────────────────────
  it("REJECTS a foreign-prefix path, charges nothing, and DELETES NOTHING", async () => {
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({ autoEdit: true,
        referenceVideoId: "ref_1",
        storagePaths: [`edit-requests/${OTHER}/cuid9/victim.mp4`],
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("INVALID_ASSET_PATH");
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
    // An ownership failure must NEVER trigger a delete — otherwise the guard
    // becomes the attack.
    expect(s3.deleteStorageObjects).not.toHaveBeenCalled();
    // …and it is refused BEFORE any S3 I/O at all.
    expect(s3.headObject).not.toHaveBeenCalled();
  });

  it("REJECTS a traversal path", async () => {
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({ autoEdit: true,
        referenceVideoId: "ref_1",
        storagePaths: [`edit-requests/${CREATOR}/../${OTHER}/victim.mp4`],
      }),
    );
    expect(res.status).toBe(400);
    expect(fake.editRequests.size).toBe(0);
  });

  // ── The headObject re-verify ─────────────────────────────────────────────
  it("REJECTS a type S3 reports as disallowed, and DELETES the bytes", async () => {
    // The client uploaded through a presigned URL signed for image/png but S3
    // holds a PDF. Only a re-verify catches this.
    await seedCreator();
    s3Holds("application/pdf", 1000);
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(415);
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
    expect(s3.deleteStorageObjects).toHaveBeenCalledWith([OWN], expect.any(AbortSignal));
  });

  it("REJECTS an object S3 reports as oversize, and DELETES the bytes", async () => {
    await seedCreator();
    s3Holds("image/png", 900 * 1024 * 1024);
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(413);
    expect(fake.editRequests.size).toBe(0);
    expect(s3.deleteStorageObjects).toHaveBeenCalledWith([OWN], expect.any(AbortSignal));
  });

  it("REJECTS a key whose bytes never landed", async () => {
    await seedCreator();
    s3.headObject.mockResolvedValue(null);
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(404);
    expect(fake.editRequests.size).toBe(0);
    // Nothing to delete — there are no bytes.
    expect(s3.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("DEDUPES a repeated key so one object can never become two asset rows", async () => {
    // The replayable-confirmation defect class: two rows pointing at the SAME
    // object, where deleting either breaks the other.
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN, OWN, OWN] }),
    );
    expect(res.status).toBe(200);
    expect(fake.editRequestAssets.size).toBe(1);
  });

  // ── Q6 ───────────────────────────────────────────────────────────────────
  it("BLOCKS an insufficient balance BEFORE any charge and leaves NO partial request", async () => {
    await seedCreator("MAX", 2); // an edit costs 4
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.reason).toBe("MONTHLY_EDIT_LIMIT");
    expect(body.error).toBe("This month's edits are used. Buy a credit pack for more.");
    expect(body.shortfallCredits).toBe(2);
    expect(body.requiredCredits).toBe(4);

    // NOTHING was written: no request, no asset, no ledger entry — and the
    // balance is untouched.
    expect(fake.editRequests.size).toBe(0);
    expect(fake.editRequestAssets.size).toBe(0);
    expect(
      [...fake.credits.ledgerEntries.values()].filter((e) => e.type === "DEBIT"),
    ).toHaveLength(0);

    // It is refused BEFORE we even HEAD the objects — the block precedes the work.
    expect(s3.headObject).not.toHaveBeenCalled();
  });

  // Owner, 2026-10-23: editing is included with Pro and Max up to the admin's
  // monthly limit. A zero balance must not block an edit the plan includes.
  it("an edit inside the monthly limit goes through on a 0 balance, charging nothing", async () => {
    await seedCreator("MAX", 0);
    monthlyEdits.remaining = 1;
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(fake.editRequests.size).toBe(1);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  // billing-F3 / ui-F2: a limit of 0 pauses editing. No "buy a pack" wall,
  // no debit, no request, whatever the balance.
  it("a paused plan (limit 0) is refused 403 with the paused sentence, never a 402", async () => {
    await seedCreator("MAX", 8);
    monthlyEdits.remaining = "PAUSED";
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("Editing is paused right now.");
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("the pre-check prices only the videos over the limit", async () => {
    await seedCreator("MAX", 2);
    monthlyEdits.remaining = 2;
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN], videoCount: 3 }),
    );
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      reason: "MONTHLY_EDIT_LIMIT",
      error: "This month's edits are used. Buy a credit pack for more.",
      requiredCredits: 4,
      balanceCredits: 2,
      shortfallCredits: 2,
    });
    expect(fake.editRequests.size).toBe(0);
    expect(s3.headObject).not.toHaveBeenCalled();
  });

  /**
   * editing-intake-06 — THE SAME CLEANUP ON BOTH REFUSAL PATHS.
   *
   * There are two places an INSUFFICIENT_CREDITS can be raised: the readiness
   * pre-check above, and `createEditRequest`'s debit when the balance moves
   * between the two. The second discarded the staged objects; the first
   * returned without touching them. So whether a creator's clips survived a
   * "not enough credits" depended on which side of a race they landed — the
   * one thing a cleanup rule must never do.
   */
  it("editing-intake-06 — a READINESS refusal discards the staged clips, like the in-transaction one", async () => {
    await seedCreator("MAX", 2);

    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );

    expect(res.status).toBe(402);
    expect(s3.deleteStorageObjects).toHaveBeenCalledWith([OWN], expect.any(AbortSignal));
  });

  it("editing-intake-06 — a PLAN refusal at readiness discards them too", async () => {
    asCreator("LITE");
    fake.seedUser({ id: CREATOR, plan: "LITE", brandId: null });

    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );

    expect(res.status).toBe(403);
    expect(s3.deleteStorageObjects).toHaveBeenCalledWith([OWN], expect.any(AbortSignal));
  });

  it("a refusal with NO staged clips deletes nothing (the guard is not indiscriminate)", async () => {
    await seedCreator("MAX", 2);

    await SUBMIT(jsonReq({ autoEdit: false, referenceVideoId: "ref_1", storagePaths: [] }));

    expect(s3.deleteStorageObjects).not.toHaveBeenCalled();
  });

  // ── Q8 — the load-bearing one ────────────────────────────────────────────
  it("a LITE creator NEVER reaches a credit check", async () => {
    asCreator("LITE");
    fake.seedUser({ id: CREATOR, plan: "LITE", brandId: null });
    // Deliberately NO credit account seeded.

    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("PLAN_NOT_ELIGIBLE");
    expect(body.error).toBe("Editing comes with Pro and Max.");
    // The upsell half (owner, 2026-09-04: *"Editing is only included in the
    // Pro and Max plans"*) — the sentence AND a way out.
    expect(body.upgradeRequired).toBe(true);
    expect(planRefusalAction(body)).toEqual(PLAN_UPGRADE_ACTION);

    // The proof that no credit code ran: `getOrCreateCreditAccount` would have
    // CREATED an account as a side effect of any balance read, and
    // `debitCredits` would have written a ledger entry or a refusal path. Both
    // stores are empty.
    expect(fake.credits.accounts.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
    expect(fake.editRequests.size).toBe(0);
  });

  it("a FREE creator (expired trial) is refused the same way", async () => {
    asCreator("FREE");
    fake.seedUser({ id: CREATOR, plan: "FREE", brandId: null });
    const res = await SUBMIT(jsonReq({ referenceVideoId: "ref_1" }));
    expect(res.status).toBe(403);
    expect(fake.credits.accounts.size).toBe(0);
  });

  it("REJECTS more keys than the count cap", async () => {
    await seedCreator();
    const paths = Array.from(
      { length: MAX_INGREDIENTS_PER_REQUEST + 1 },
      (_, i) => `edit-requests/${CREATOR}/c${i}/f${i}.png`,
    );
    const res = await SUBMIT(jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: paths }));
    expect(res.status).toBe(400);
    expect(fake.editRequests.size).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE MATERIAL/EDITOR PAIRING, AT THE HTTP BOUNDARY (owner, 2026-08-08)
//
//   *"on the planning flow in the editor material part there should be a toggle
//    for auto editing on then it allows importing material which is required,
//    for autoediting material is required not optional, if the toggle is off
//    then dont allow user to upload material"*
//   *"material is exclusive to auto edit input"*
//
// The UI enforces this too, but a client-only requirement is not a requirement:
// this endpoint is public to any authenticated creator, and a stale browser tab
// left open across the deploy is the ordinary way the old shape still arrives.
// ═══════════════════════════════════════════════════════════════════════════
describe("POST /api/editing/requests — the material/editor pairing", () => {
  const OWN = `edit-requests/${CREATOR}/cuid1/clip.mp4`;

  it("REFUSES the toggle ON with no storagePaths, charging nothing", async () => {
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({ autoEdit: true, referenceVideoId: "ref_1", storagePaths: [] }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
    // Refused BEFORE any S3 I/O — the predicate runs before HeadObject.
    expect(s3.headObject).not.toHaveBeenCalled();
  });

  it("REFUSES the toggle ON with the field OMITTED entirely", async () => {
    // `storagePaths` is optional in the schema, so "absent" and "empty" are two
    // different payloads that must land on the same refusal.
    await seedCreator();
    const res = await SUBMIT(jsonReq({ autoEdit: true, referenceVideoId: "ref_1" }));
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(fake.editRequests.size).toBe(0);
  });

  it("REFUSES material with the toggle OFF — the stale-tab shape", async () => {
    // This is what a browser loaded before the deploy still sends. It is not a
    // 500 and not a silent success: it is a named 400 with copy that tells the
    // creator which control to move.
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({ referenceVideoId: "ref_1", storagePaths: [OWN] }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reason).toBe("MATERIAL_WITHOUT_AUTO_EDIT");
    expect(body.error).toMatch(/turn on editing/i);
    expect(fake.editRequests.size).toBe(0);
    expect(fake.credits.ledgerEntries.size).toBe(0);
  });

  it("STILL accepts the toggle OFF with no material at all", async () => {
    // ⚠️ THE ONE OFF-PATH SHAPE THE API STILL ACCEPTS, and it is deliberate:
    // it is every request the retired /editing board raised, and the domain
    // layer documents it ("a creator may want a re-cut of footage already in
    // Drive"). NO UI PRODUCES IT any more — the composer never calls this
    // endpoint with the toggle off, and the slideout's send button requires it.
    await seedCreator();
    const res = await SUBMIT(jsonReq({ referenceVideoId: "ref_1" }));
    expect(res.status).toBe(200);
    expect(fake.editRequests.size).toBe(1);
  });

  it("carries the creator's notes through to the stored request", async () => {
    // Owner: "allow a place for notes/directions along with material upload".
    // The column and the schema already existed; nothing ever sent it.
    await seedCreator();
    const res = await SUBMIT(
      jsonReq({
        autoEdit: true,
        referenceVideoId: "ref_1",
        storagePaths: [OWN],
        notes: "Punchy first three seconds, no music.",
      }),
    );
    expect(res.status).toBe(200);
    const row = [...fake.editRequests.values()][0]!;
    expect(row.notes).toBe("Punchy first three seconds, no music.");
  });

  it("trims the notes, and whitespace-only notes are stored as null", async () => {
    await seedCreator();
    const req = (notes: string, clientKey: string) =>
      jsonReq({
        autoEdit: true,
        referenceVideoId: "ref_1",
        storagePaths: [OWN],
        notes,
        clientKey,
      });
    const a = await SUBMIT(req("  tight cuts  ", "key-trim-0001"));
    expect(a.status).toBe(200);
    const b = await SUBMIT(req("   \n  ", "key-blank-0002"));
    expect(b.status).toBe(200);
    expect([...fake.editRequests.values()].map((r) => r.notes)).toEqual(["tight cuts", null]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE GATE ON GET — Q6's "before, not after"
// ═══════════════════════════════════════════════════════════════════════════
describe("GET /api/editing/requests — the gate arrives with the FIRST fetch", () => {
  it("returns the balance and price for a metered creator", async () => {
    await seedCreator("MAX", 7);
    const res = await BOARD_GET(new NextRequest("http://localhost/api/editing/requests"));
    const body = await res.json();
    expect(body.gate).toMatchObject({
      planEligible: true,
      creditMetered: true,
      balanceCredits: 7,
      requiredCredits: 4,
    });
  });

  it("a LITE creator gets creditMetered:false and NO balance read", async () => {
    asCreator("LITE");
    fake.seedUser({ id: CREATOR, plan: "LITE" });
    const res = await BOARD_GET(new NextRequest("http://localhost/api/editing/requests"));
    const body = await res.json();
    expect(body.gate.creditMetered).toBe(false);
    expect(body.gate.planEligible).toBe(false);
    expect(body.gate.balanceCredits).toBe(0);
    // No CreditAccount was provisioned as a side effect of rendering the page.
    expect(fake.credits.accounts.size).toBe(0);
  });
});

describe("POST /api/editing/requests — clientKey does not double-charge", () => {
  const OWN = `edit-requests/${CREATOR}/cuid1/clip.mp4`;

  it("the same clientKey twice returns the same request and one 4-credit debit", async () => {
    await seedCreator("MAX", 100);
    s3Holds("video/mp4", 4096);
    const body = {
      autoEdit: true,
      referenceVideoId: "ref_1",
      title: "A cut",
      storagePaths: [OWN],
      clientKey: "11111111-2222-3333-4444-555555555555",
    };
    const first = await SUBMIT(jsonReq(body));
    const second = await SUBMIT(jsonReq(body));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const a = await first.json();
    const b = await second.json();
    expect(a.editRequestId).toBe(b.editRequestId);
    expect(b.duplicate).toBe(true);
    expect(fake.editRequests.size).toBe(1);
    const debits = [...fake.credits.ledgerEntries.values()].filter(
      (e) => e.type === "DEBIT",
    );
    expect(debits).toHaveLength(1);
    expect(Math.abs(debits[0]!.amountCredits)).toBe(4);
  });
  it("recovers a lost success after spending the final four credits without deleting attached files", async () => {
    await seedCreator("MAX", 4);
    s3Holds("video/mp4", 4096);
    const body = {
      autoEdit: true,
      referenceVideoId: "ref_1",
      title: "A cut",
      storagePaths: [OWN],
      clientKey: "11111111-2222-3333-4444-555555555555",
    };
    const first = await SUBMIT(jsonReq(body));
    const second = await SUBMIT(jsonReq(body));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const a = await first.json();
    const b = await second.json();
    expect(a.editRequestId).toBe(b.editRequestId);
    expect(b.duplicate).toBe(true);
    expect(s3.deleteStorageObjects).not.toHaveBeenCalled();
    expect(fake.editRequests.size).toBe(1);
    const debits = [...fake.credits.ledgerEntries.values()].filter(
      (e) => e.type === "DEBIT",
    );
    expect(debits).toHaveLength(1);
    expect(Math.abs(debits[0]!.amountCredits)).toBe(4);
  });
});

it("validates the optional unlinked-only read filter", async () => {
  await seedCreator();
  const response = await BOARD_GET(new NextRequest("http://localhost/api/editing/requests?unlinkedOnly=anything"));
  expect(response.status).toBe(400);
});

/**
 * THE PLAN-PATH EDITOR HANDOFF — the toggle, the link, and the ingredients
 * actually reaching an editor.
 *
 * Owner, 2026-08-03:
 *   *"if someone clicks the plan mode they should be able to upload assets,
 *   images, videos, sound effects, etc, and that should be sent to the editor
 *   for an optional auto editing stage, have a toggle for people to enable it."*
 *   *"on the editor side when they take the job they should be able to download
 *   all the assets."*
 *
 * `auto-edit-lifecycle.test.ts` pins the pure state machine and
 * `asset-access.test.ts` pins who may download. This file pins the three things
 * only the DOMAIN LAYER can be wrong about, against the real credit engine on
 * the marketplace fake:
 *
 *   1. THE TOGGLE DEFAULTS OFF, at the level that actually persists it — and,
 *      since 2026-08-08, that TURNING IT ON WITHOUT MATERIAL IS REFUSED BEFORE
 *      THE DEBIT (owner: *"for autoediting material is required not optional"*).
 *   2. A SOUND EFFECT SURVIVES THE WHOLE ROUND TRIP as an AUDIO ingredient and
 *      is visible to the editor who claims the job.
 *   3. THE PLANNER LINK is stored, and a human claim supersedes a pending
 *      automated pass.
 *
 * ═══ NON-VACUITY ══════════════════════════════════════════════════════════
 * Same two rules as `marketplace-requests.test.ts`: assert STATE (read the row
 * back, read the ledger) never call counts, and let the fake mirror the DB's
 * real constraints — `fake-marketplace-prisma.ts` reproduces
 * `EditRequest_autoEdit_stage_coherent`, so a test cannot pass by writing a row
 * Postgres would reject.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
const fakeRef = fake;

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
  getOrCreatePlatformOrg: vi.fn(async () => ({
    id: "org_platform",
    isPlatformOrg: true,
  })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
  editRequestAssetPrefix,
} from "@/lib/editor/requests";
import { AUTO_EDIT_STAGE } from "@/lib/editor/auto-edit";
import { decideEditRequestAssetAccess } from "@/lib/editor/asset-access";
import { ingredientKindFromMime } from "@/lib/editor/ingredients";

const CREATOR = "u_creator";
const EDITOR = "u_editor";
const OTHER_EDITOR = "u_editor_2";
const ORG_A = "org_a";

/** A sound effect, keyed inside the creator's own ingredient namespace. */
const SFX = {
  kind: "AUDIO" as const,
  storagePath: `${editRequestAssetPrefix(CREATOR)}abc/whoosh.wav`,
  filename: "whoosh.wav",
  contentType: "audio/wav",
  sizeBytes: 240_000,
};

const STILL = {
  kind: "IMAGE" as const,
  storagePath: `${editRequestAssetPrefix(CREATOR)}abc/frame.png`,
  filename: "frame.png",
  contentType: "image/png",
  sizeBytes: 90_000,
};

async function seedFundedCreator() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
  await fake.seedCredits(CREATOR, 100);
}

async function submit(
  overrides: Partial<Parameters<typeof createEditRequest>[0]> = {},
) {
  return createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "ref_1",
    brandId: ORG_A,
    title: "A planned video",
    ...overrides,
  } as Parameters<typeof createEditRequest>[0]);
}

/**
 * A submit that ASKS FOR AN EDITOR, which since 2026-08-08 means it must carry
 * material. Owner, verbatim: *"for autoediting material is required not
 * optional"*, and `createEditRequest` refuses the empty shape BEFORE the debit.
 *
 * ⚠️ EVERY `submitWithEditor()` IN THIS FILE USED TO OMIT ASSETS AND
 * SUCCEED. They now go through here instead of having `assets` sprinkled at
 * each call site, so the reason they carry a file is stated once, here, rather
 * than looking like an incidental fixture detail at five call sites.
 */
async function submitWithEditor(
  overrides: Partial<Parameters<typeof createEditRequest>[0]> = {},
) {
  return submit({ autoEdit: true, assets: [SFX], ...overrides });
}

function rowFor(id: string) {
  const row = fake.editRequests.get(id);
  if (!row) throw new Error(`no request ${id}`);
  return row;
}

function assetsFor(id: string) {
  return [...fake.editRequestAssets.values()].filter(
    (a) => (a as { editRequestId: string }).editRequestId === id,
  ) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the auto-edit toggle defaults OFF where it is actually persisted", () => {
  it("a submit that says NOTHING about auto-edit stores false / null", async () => {
    // THE headline property. Owner: "optional… have a toggle for people to
    // enable it" — enable, not disable. Every pre-existing caller (the /editing
    // board, every test above) omits the field, and must keep producing a
    // request with no automated stage.
    await seedFundedCreator();
    const res = await submit();
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");

    const row = rowFor(res.editRequestId);
    expect(row.autoEdit).toBe(false);
    expect(row.autoEditStage).toBeNull();
  });

  it("false, null and undefined all store OFF", async () => {
    await seedFundedCreator();
    for (const autoEdit of [false, null, undefined]) {
      const res = await submit({ autoEdit });
      if (!res.ok) throw new Error("unreachable");
      const row = rowFor(res.editRequestId);
      expect({ autoEdit, stored: row.autoEdit, stage: row.autoEditStage }).toEqual({
        autoEdit,
        stored: false,
        stage: null,
      });
    }
  });

  it("only an explicit TRUE queues the automated pass", async () => {
    await seedFundedCreator();
    const res = await submitWithEditor();
    if (!res.ok) throw new Error("unreachable");

    const row = rowFor(res.editRequestId);
    expect(row.autoEdit).toBe(true);
    expect(row.autoEditStage).toBe(AUTO_EDIT_STAGE.PENDING);
  });

  it("⚠️ an auto-edit request is STILL created AVAILABLE — never parked out of the pool", async () => {
    // THE SAFETY PROPERTY OF THE WHOLE FEATURE. There is no automated editing
    // engine in this repo. If enabling the toggle moved the request out of
    // AVAILABLE, it would be invisible to the human pool AND to both Q14
    // timeout sweeps — sitting forever with the creator's 4 credits spent and
    // no refund path. The automated stage is an ORTHOGONAL marker precisely so
    // that cannot happen.
    await seedFundedCreator();
    const off = await submit({ autoEdit: false });
    const on = await submitWithEditor();
    if (!off.ok || !on.ok) throw new Error("unreachable");

    expect(rowFor(off.editRequestId).status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
    expect(rowFor(on.editRequestId).status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
    // …and the claim deadline — the sweep's index key — is set on BOTH, so the
    // auto-edit request is genuinely reachable by the refund sweep.
    expect(rowFor(on.editRequestId).claimDeadlineAt).toBeInstanceOf(Date);
  });

  it("does not change what the request COSTS", async () => {
    // Auto-edit is a routing hint, not a product. Charging differently for it
    // would be a pricing decision nobody made.
    await seedFundedCreator();
    const off = await submit({ autoEdit: false });
    const on = await submitWithEditor();
    if (!off.ok || !on.ok) throw new Error("unreachable");
    expect(on.creditsCharged).toBe(off.creditsCharged);
    expect(on.creditsCharged).toBeGreaterThan(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⚠️ NEW 2026-08-08. Owner, verbatim: *"for autoediting material is required
// not optional"* — and *"auto editing is human editing… the editor is doing it
// for them"*, which is what makes the requirement obvious: you cannot hand a
// human nothing and ask them to cut it.
//
// This is the DOMAIN half. The shared predicate refuses it one layer up
// (`edit-request-ingredients.test.ts`) and the route refuses it before that
// (`creator-routes.test.ts`); this is the one that owns the money.
// ═══════════════════════════════════════════════════════════════════════════
describe("an editor job with nothing to edit is refused BEFORE the charge", () => {
  it("REFUSES autoEdit with an empty ingredient bundle", async () => {
    await seedFundedCreator();
    const res = await submit({ autoEdit: true });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(res.status).toBe(400);
  });

  it("writes NOTHING and charges NOTHING when it refuses", async () => {
    // The 4 credits are debited inside the create transaction, so a refusal
    // that happened after it would be a charge for a job that does not exist.
    // Asserting the LEDGER, not a call count.
    await seedFundedCreator();
    await submit({ autoEdit: true });
    expect(fake.editRequests.size).toBe(0);
    expect([...fake.credits.ledgerEntries.values()]).toHaveLength(0);
  });

  it("still accepts an EMPTY bundle when the toggle is OFF", async () => {
    // The half that did NOT change: a request with no material and no editor
    // toggle is every request the retired /editing board raised, and the
    // domain layer is the ingestion point for that shape.
    await seedFundedCreator();
    const res = await submit({ autoEdit: false });
    expect(res.ok).toBe(true);
  });

  it("⚠️ still accepts material with the toggle OFF — the mirror is NOT enforced here", async () => {
    // DELIBERATE, and the reason is written at the check in
    // lib/editor/requests.ts: every pre-2026-08-08 row has this shape, so
    // refusing it in the domain layer would make an already-persisted shape
    // unconstructible. The browser cannot produce it — `POST
    // /api/editing/requests` runs the shared predicate, which does refuse it.
    await seedFundedCreator();
    const res = await submit({ autoEdit: false, assets: [STILL] });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(rowFor(res.editRequestId).autoEdit).toBe(false);
    expect(assetsFor(res.editRequestId)).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a human claim supersedes a PENDING automated pass", () => {
  it("marks the stage SKIPPED when an editor claims it", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true, brandId: "org_platform" });
    const res = await submitWithEditor();
    if (!res.ok) throw new Error("unreachable");
    expect(rowFor(res.editRequestId).autoEditStage).toBe(AUTO_EDIT_STAGE.PENDING);

    const claim = await claimEditRequest(res.editRequestId, EDITOR, null);
    expect(claim.ok).toBe(true);

    const row = rowFor(res.editRequestId);
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(row.autoEditStage).toBe(AUTO_EDIT_STAGE.SKIPPED);
    // Consent is a RECORD of what the creator asked for and is never rewritten
    // — only the stage moves.
    expect(row.autoEdit).toBe(true);
  });

  it("leaves a null stage alone — a claim must not invent consent", async () => {
    // The overwhelmingly common path: the toggle was off. If the claim wrote a
    // stage here it would be claiming the creator opted in, and the DB CHECK
    // `EditRequest_autoEdit_stage_coherent` would reject the row outright.
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true, brandId: "org_platform" });
    const res = await submit();
    if (!res.ok) throw new Error("unreachable");

    await claimEditRequest(res.editRequestId, EDITOR, null);
    const row = rowFor(res.editRequestId);
    expect(row.autoEditStage).toBeNull();
    expect(row.autoEdit).toBe(false);
  });

  it("a FAILED claim changes no stage at all", async () => {
    // The loser of a race must not have side effects. Without the `claim.count
    // > 0` guard around the stage update, an editor who lost the race — or one
    // who is not even in scope — would still mark the winner's job SKIPPED.
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true, brandId: "org_platform" });
    fake.seedEditor(OTHER_EDITOR, { globalScope: true, brandId: "org_platform" });
    const res = await submitWithEditor();
    if (!res.ok) throw new Error("unreachable");

    const first = await claimEditRequest(res.editRequestId, EDITOR, null);
    expect(first.ok).toBe(true);
    // Now put the stage back to PENDING so a spurious write is VISIBLE.
    fake.editRequests.get(res.editRequestId)!.autoEditStage = AUTO_EDIT_STAGE.PENDING;

    const second = await claimEditRequest(res.editRequestId, OTHER_EDITOR, null);
    expect(second.ok).toBe(false);
    expect(rowFor(res.editRequestId).autoEditStage).toBe(AUTO_EDIT_STAGE.PENDING);
    expect(rowFor(res.editRequestId).editorUserId).toBe(EDITOR);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("sound effects survive the whole round trip", () => {
  it("audio/wav is admitted as AUDIO and persisted as an ingredient", async () => {
    // Q12's ingredients explicitly include sound effects, and AUDIO was the one
    // family no MIME allowlist in this repo covered before the marketplace.
    // This asserts the two halves agree: the allowlist calls it AUDIO, and an
    // AUDIO row is what the request actually stores.
    expect(ingredientKindFromMime(SFX.contentType)).toBe("AUDIO");

    await seedFundedCreator();
    const res = await submit({ assets: [SFX, STILL] });
    if (!res.ok) throw new Error("unreachable");

    const stored = assetsFor(res.editRequestId);
    expect(stored).toHaveLength(2);
    const audio = stored.find((a) => a.kind === "AUDIO");
    expect(audio).toBeTruthy();
    expect(audio!.filename).toBe("whoosh.wav");
    expect(audio!.contentType).toBe("audio/wav");
    expect(audio!.sizeBytes).toBe(SFX.sizeBytes);
  });

  it("REFUSES the whole submit when an ingredient key is not the creator's", async () => {
    // The ingredients are the thing being handed to a stranger, so a key
    // outside this creator's namespace must fail BEFORE money moves — otherwise
    // one creator could have another's private object delivered to an editor.
    await seedFundedCreator();
    const res = await submit({
      assets: [{ ...SFX, storagePath: `${editRequestAssetPrefix("someone_else")}x.wav` }],
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("INVALID_ASSET_PATH");
    expect(fake.editRequests.size).toBe(0);
    expect([...fake.credits.ledgerEntries.values()]).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the ingredients reach the editor who claims the job — and nobody else", () => {
  it("the claim holder may read them; an editor who did not claim may not", async () => {
    // The end-to-end shape of the owner's second instruction, asserted over
    // REAL persisted state rather than a hand-built row: submit with
    // ingredients, claim, then ask the access predicate what each principal
    // gets.
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { globalScope: true, brandId: "org_platform" });
    fake.seedEditor(OTHER_EDITOR, { globalScope: true, brandId: "org_platform" });

    const res = await submit({ assets: [SFX, STILL] });
    if (!res.ok) throw new Error("unreachable");

    // BEFORE the claim, the editor gets nothing — "when they take the job".
    const before = rowFor(res.editRequestId);
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: EDITOR,
        request: {
          creatorUserId: before.creatorUserId,
          editorUserId: before.editorUserId,
          status: before.status,
        },
        isStaff: false,
      }).allowed,
    ).toBe(false);

    expect((await claimEditRequest(res.editRequestId, EDITOR, null)).ok).toBe(true);
    const after = rowFor(res.editRequestId);
    const asRow = {
      creatorUserId: after.creatorUserId,
      editorUserId: after.editorUserId,
      status: after.status,
    };

    // AFTER the claim, the holder gets in…
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: EDITOR,
        request: asRow,
        isStaff: false,
      }),
    ).toEqual({ allowed: true, as: "CLAIM_HOLDER" });
    // …and there really is something to download.
    expect(assetsFor(res.editRequestId)).toHaveLength(2);

    // …but the OTHER editor still does not, even though they are in the same
    // global pool and could have claimed it a second earlier.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: OTHER_EDITOR,
        request: asRow,
        isStaff: false,
      }).allowed,
    ).toBe(false);

    // …and the creator always can — it is their own footage.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: CREATOR,
        request: asRow,
        isStaff: false,
      }),
    ).toEqual({ allowed: true, as: "CREATOR" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the planner link", () => {
  it("is stored when the composer supplies it", async () => {
    await seedFundedCreator();
    fake.seedScheduledPost("post_42", null).userId = CREATOR;
    const res = await submit({ scheduledPostId: "post_42" });
    if (!res.ok) throw new Error("unreachable");
    expect(rowFor(res.editRequestId).scheduledPostId).toBe("post_42");
  });

  it("is NULL for the /editing flow, which supplies none", async () => {
    // Q12.6 mints the planner row LATER, from the delivered video. A non-null
    // default here would make `addDeliveredEditToPlanner` try to attach to a
    // row that does not exist.
    await seedFundedCreator();
    const res = await submit();
    if (!res.ok) throw new Error("unreachable");
    expect(rowFor(res.editRequestId).scheduledPostId).toBeNull();
  });
});

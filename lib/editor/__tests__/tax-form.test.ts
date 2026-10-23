/**
 * lib/editor/__tests__/tax-form.test.ts
 *
 * THE SIGNED CERTIFICATE — the whole lifecycle, and every refusal.
 *
 * Owner, 2026-08-09, verbatim: "can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good".
 *
 * The properties that matter most, in order:
 *   1. ⛔ THE STORAGE KEY NEVER ESCAPES. Not into a view, not into a list, not
 *      into the editor's own status. The bucket still answers anonymous GETs
 *      (lib/storage-url.ts), so the key IS the document.
 *   2. ⛔ A LIST CARRIES PRESENCE, NEVER CONTENT — and retrieval is LOGGED.
 *   3. CONFIRMATION USES WHAT STORAGE SAYS, not what the browser claimed.
 *   4. RE-FILING SUPERSEDES; IT NEVER DELETES. Payments were authorised against
 *      the old certificate and that evidence has to survive.
 *
 * ⚠️ NO PROVIDER, NO S3, NO NETWORK. `lib/editor/tax-form.ts` imports neither
 * a payout rail nor `@/lib/storage` — asserted structurally in
 * ./withdrawal-moves-no-money.test.ts and ./tax-form-privacy.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  editorPayoutAccount: { findUnique: vi.fn(), findMany: vi.fn() },
  editorTaxForm: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  editorTaxFormAccess: { create: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  beginEditorTaxFormUpload,
  confirmEditorTaxFormUpload,
  getEditorTaxFormStatus,
  getFiledEditorTaxFormId,
  listEditorTaxFormAccesses,
  listEditorTaxFormSummaries,
  recordEditorTaxFormAccess,
  revealEditorTaxFormForAdmin,
} from "../tax-form";
import { EDITOR_TAX_FORM_PREFIX } from "../tax-form-catalog";

const KEY = `${EDITOR_TAX_FORM_PREFIX}/tok1tok2/form.pdf`;

const FILED = {
  id: "tf_1",
  formType: "W8BEN",
  status: "FILED",
  contentType: "application/pdf",
  sizeBytes: 51200,
  uploadedAt: new Date("2026-08-10T09:00:00Z"),
  supersededAt: null,
  createdAt: new Date("2026-08-10T08:00:00Z"),
};

function account(usPerson: boolean | null) {
  db.editorPayoutAccount.findUnique.mockResolvedValue({
    paypalEmailMasked: "ed****@example.com",
    version: 1,
    updatedAt: new Date("2026-08-09T10:00:00Z"),
    usPerson,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  account(false);
  db.editorTaxForm.findFirst.mockResolvedValue(null);
  db.editorTaxForm.updateMany.mockResolvedValue({ count: 1 });
  db.editorTaxForm.create.mockResolvedValue({ id: "tf_new" });
  db.editorTaxFormAccess.create.mockResolvedValue({ id: "acc_1" });
  db.editorTaxFormAccess.findMany.mockResolvedValue([]);
  db.editorPayoutAccount.findMany.mockResolvedValue([]);
  db.editorTaxForm.findMany.mockResolvedValue([]);
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the editor's own status", () => {
  it("is UNSATISFIED before the question is answered — and offers no form yet", async () => {
    // Serving a W-8BEN to somebody who has not said they are foreign would be
    // Ripple taking a position on their status.
    account(null);
    const status = await getEditorTaxFormStatus("ed_1");
    expect(status.usPerson).toBeNull();
    expect(status.requiredFormType).toBeNull();
    expect(status.allowedFormTypes).toEqual([]);
    expect(status.links).toEqual([]);
    expect(status.satisfied).toBe(false);
  });

  it("is UNSATISFIED when answered but nothing has come back", async () => {
    account(false);
    const status = await getEditorTaxFormStatus("ed_1");
    expect(status.requiredFormType).toBe("W8BEN");
    expect(status.links.map((l) => l.formType)).toEqual(["W8BEN", "W8BENE"]);
    expect(status.filed).toBeNull();
    expect(status.satisfied).toBe(false);
  });

  it("is SATISFIED once a signed copy is FILED", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(FILED);
    const status = await getEditorTaxFormStatus("ed_1");
    expect(status.satisfied).toBe(true);
    expect(status.filed?.label).toBe("W-8BEN");
    expect(status.filed?.uploadedAt).toEqual(FILED.uploadedAt);
  });

  it("⛔ carries NO storage key, not even to the editor who uploaded it", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(FILED);
    const status = await getEditorTaxFormStatus("ed_1");
    const raw = JSON.stringify(status);
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain("formStoragePath");
    expect(Object.keys(status.filed ?? {})).not.toContain("formStoragePath");
  });

  it("⛔ never SELECTS the key in the first place", async () => {
    // Not selecting it is stronger than selecting-and-deleting: no variable
    // holds it for a later spread to pick up.
    await getEditorTaxFormStatus("ed_1");
    const select = db.editorTaxForm.findFirst.mock.calls[0][0].select;
    expect(Object.keys(select)).not.toContain("formStoragePath");
    expect(Object.keys(select)).toContain("formType");
  });

  it("only a FILED row counts — a PENDING upload is not a certificate", async () => {
    await getEditorTaxFormStatus("ed_1");
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where).toEqual({
      userId: "ed_1",
      status: "FILED",
    });
  });

  /**
   * ⚠️ THE SECOND HALF OF THIS CASE REVERSED — editing-assignment-08.
   *
   * It used to assert `satisfied: true` alongside the mismatch, on the
   * reasoning that *"the filed form still records what was true when it was
   * filed … It is a prompt to file the new one, not a block."* The FILING half
   * of that is right and is unchanged below: the certificate is NOT unfiled and
   * the mismatch is still surfaced. The GATE half was wrong. `satisfied` is not
   * a description of the row, it is the predicate the claim gate and
   * `lib/editor/withdrawal.ts` both read, and the owner's rule (2026-08-14) is
   * a signed tax form OF THE REQUIRED TYPE before an editor may accept jobs or
   * be paid. An editor who declared "not a US person" with a W9 on file was
   * claiming jobs on a certificate for the wrong regime, and the same field
   * would have authorised the payment.
   *
   * The state is reachable from the product: `setEditorTaxResidency` updates
   * `usPerson` and deliberately never supersedes the form.
   */
  it("a MISMATCH after the residency answer changes does NOT satisfy the gate, and does not unfile", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(FILED); // a W-8BEN
    account(true); // …but they now say they are a US person
    const status = await getEditorTaxFormStatus("ed_1");
    expect(status.filedFormMismatch).toBe(true);
    expect(status.satisfied).toBe(false);
    expect(status.requiredFormType).toBe("W9");
    // NOT unfiled — the certificate and its date survive, so the editor is
    // prompted to file the right one rather than losing the record of the old.
    expect(status.filed).not.toBeNull();
  });

  it("does not flag a mismatch for the W-8BEN-E alternative", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      ...FILED,
      formType: "W8BENE",
    });
    account(false);
    expect((await getEditorTaxFormStatus("ed_1")).filedFormMismatch).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("opening an upload slot", () => {
  const INPUT = {
    formType: "W8BEN",
    contentType: "application/pdf",
    sizeBytes: 51200,
    storagePath: KEY,
  };

  it("refuses before the ONE question is answered", async () => {
    account(null);
    const result = await beginEditorTaxFormUpload("ed_1", INPUT);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("RESIDENCY_UNANSWERED");
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("refuses a W-9 from an editor who said they are NOT a US person", async () => {
    account(false);
    const result = await beginEditorTaxFormUpload("ed_1", {
      ...INPUT,
      formType: "W9",
    });
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("WRONG_FORM_TYPE");
    expect(result.error).toContain("W-8BEN");
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("refuses a W-8BEN from an editor who said they ARE a US person", async () => {
    account(true);
    const result = await beginEditorTaxFormUpload("ed_1", INPUT);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("WRONG_FORM_TYPE");
    expect(result.error).toContain("W-9");
  });

  it("accepts the W-8BEN-E alternative for a foreign entity", async () => {
    account(false);
    const result = await beginEditorTaxFormUpload("ed_1", {
      ...INPUT,
      formType: "W8BENE",
    });
    expect(result.ok).toBe(true);
    expect(db.editorTaxForm.create.mock.calls[0][0].data.formType).toBe("W8BENE");
  });

  it("refuses an unsupported file type and an oversized one", async () => {
    const bad = await beginEditorTaxFormUpload("ed_1", {
      ...INPUT,
      contentType: "image/svg+xml",
    });
    if (bad.ok) throw new Error("unreachable");
    expect(bad.refusal).toBe("UNSUPPORTED_FILE");

    const huge = await beginEditorTaxFormUpload("ed_1", {
      ...INPUT,
      sizeBytes: 26 * 1024 * 1024,
    });
    if (huge.ok) throw new Error("unreachable");
    expect(huge.refusal).toBe("TOO_LARGE");
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("⛔ THROWS on a key outside the namespace — that is a programming error", async () => {
    // Not reachable from a client (the route mints the key), so it must not be
    // reported as something an editor did wrong. A key outside the prefix would
    // let an admin be handed a signed download of an arbitrary bucket object.
    await expect(
      beginEditorTaxFormUpload("ed_1", {
        ...INPUT,
        storagePath: "edit-deliveries/x/y.mp4",
      }),
    ).rejects.toThrow(/namespace/i);
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("retires any earlier PENDING slot, so an abandoned upload cannot be confirmed", async () => {
    await beginEditorTaxFormUpload("ed_1", INPUT);
    const call = db.editorTaxForm.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "ed_1", status: "PENDING" });
    expect(call.data.status).toBe("SUPERSEDED");
    // SUPERSEDED, not deleted: the row is the only record a key was minted.
    expect(call.data.supersededAt).toBeInstanceOf(Date);
  });

  it("writes the row for the id it is GIVEN and invents no other", async () => {
    await beginEditorTaxFormUpload("ed_session", INPUT);
    expect(db.editorTaxForm.create.mock.calls[0][0].data.userId).toBe(
      "ed_session",
    );
  });

  it("returns the KEY to its caller (the presigner) and the opaque id to nobody else", async () => {
    const result = await beginEditorTaxFormUpload("ed_1", INPUT);
    if (!result.ok) throw new Error("unreachable");
    // The route needs the key to sign the PUT; it must not put it in a body,
    // which the route test asserts.
    expect(result.storagePath).toBe(KEY);
    expect(result.uploadId).toBe("tf_new");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("confirming the upload", () => {
  const OBSERVED = { contentType: "application/pdf", sizeBytes: 51200 };

  beforeEach(() => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_new",
      formType: "W8BEN",
    });
    db.editorTaxForm.updateMany.mockResolvedValue({ count: 1 });
  });

  it("⛔ IS SCOPED TO THE SESSION EDITOR — you cannot confirm someone else's upload", async () => {
    await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where).toEqual({
      id: "tf_new",
      userId: "ed_1",
      status: "PENDING",
    });
  });

  it("refuses when there is no PENDING row for this editor", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(null);
    const result = await confirmEditorTaxFormUpload("ed_1", "tf_x", OBSERVED);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_PENDING");
    expect(db.editorTaxForm.updateMany).not.toHaveBeenCalled();
  });

  it("refuses when the PUT never happened (no bytes in storage)", async () => {
    const result = await confirmEditorTaxFormUpload("ed_1", "tf_new", {
      contentType: null,
      sizeBytes: null,
    });
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_BYTES");
    expect(db.editorTaxForm.updateMany).not.toHaveBeenCalled();
  });

  it("⛔ JUDGES THE OBJECT STORAGE ACTUALLY HOLDS, not what the browser claimed", async () => {
    // The client declared a PDF to get the URL; the object is an HTML file.
    const result = await confirmEditorTaxFormUpload("ed_1", "tf_new", {
      contentType: "text/html",
      sizeBytes: 900,
    });
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("UNSUPPORTED_FILE");
    expect(db.editorTaxForm.updateMany).not.toHaveBeenCalled();
  });

  it("refuses an object that turned out to be over the cap", async () => {
    const result = await confirmEditorTaxFormUpload("ed_1", "tf_new", {
      contentType: "application/pdf",
      sizeBytes: 40 * 1024 * 1024,
    });
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("TOO_LARGE");
  });

  it("records the OBSERVED type and size, overwriting the declared ones", async () => {
    await confirmEditorTaxFormUpload("ed_1", "tf_new", {
      contentType: "IMAGE/JPEG; charset=x",
      sizeBytes: 4242,
    });
    const fileCall = db.editorTaxForm.updateMany.mock.calls.find(
      (c) => c[0]?.data?.status === "FILED",
    );
    expect(fileCall?.[0].data.contentType).toBe("image/jpeg");
    expect(fileCall?.[0].data.sizeBytes).toBe(4242);
    expect(fileCall?.[0].data.uploadedAt).toBeInstanceOf(Date);
  });

  it("⚠️ SUPERSEDES THE OLD FORM **FIRST**, then files the new one", async () => {
    // A crash between the two leaves the editor with NO filed form, which
    // BLOCKS withdrawals until they re-upload. The other order would leave a
    // moment where the gate could be passed by a stale certificate — and two
    // FILED rows, which the partial unique index rejects anyway.
    await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    const calls = db.editorTaxForm.updateMany.mock.calls;
    expect(calls[0][0].where).toEqual({ userId: "ed_1", status: "FILED" });
    expect(calls[0][0].data.status).toBe("SUPERSEDED");
    expect(calls[1][0].where).toEqual({ id: "tf_new", status: "PENDING" });
    expect(calls[1][0].data.status).toBe("FILED");
  });

  it("⛔ NEVER DELETES — the old certificate and its bytes are kept", async () => {
    // Payments were authorised against it (`EditorWithdrawalRequest.taxFormId`
    // points at it); deleting it destroys the evidence this lane exists for.
    await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    expect(db.editorTaxForm).not.toHaveProperty("delete");
    expect(db.editorTaxForm).not.toHaveProperty("deleteMany");
  });

  it("a double-confirm produces exactly ONE filing (CAS on PENDING)", async () => {
    db.editorTaxForm.updateMany
      // supersede + file, first call
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
      // supersede + file, second call — the CAS finds nothing PENDING
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const first = await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    const second = await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.refusal).toBe("NOT_PENDING");
  });

  it("⛔ the success view carries no key", async () => {
    const result = await confirmEditorTaxFormUpload("ed_1", "tf_new", OBSERVED);
    if (!result.ok) throw new Error("unreachable");
    expect(JSON.stringify(result)).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(result.filed.label).toBe("W-8BEN");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the gate predicate the withdrawal path uses", () => {
  it("returns the FILED form's id, so the payment can snapshot it", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({ id: "tf_1" });
    expect(await getFiledEditorTaxFormId("ed_1")).toBe("tf_1");
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where).toEqual({
      userId: "ed_1",
      status: "FILED",
    });
  });

  it("returns null when nothing is filed", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(null);
    expect(await getFiledEditorTaxFormId("ed_1")).toBeNull();
  });

  it("⛔ does not select the key even here", async () => {
    await getFiledEditorTaxFormId("ed_1");
    expect(
      Object.keys(db.editorTaxForm.findFirst.mock.calls[0][0].select),
    ).toEqual(["id"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ THE ADMIN LIST CARRIES PRESENCE, NEVER CONTENT", () => {
  beforeEach(() => {
    db.editorPayoutAccount.findMany.mockResolvedValue([
      {
        userId: "ed_1",
        usPerson: false,
        user: { name: "Juan", email: "juan@example.com" },
      },
      {
        userId: "ed_2",
        usPerson: null,
        user: { name: null, email: "no-form@example.com" },
      },
    ]);
    db.editorTaxForm.findMany.mockResolvedValue([
      {
        userId: "ed_1",
        formType: "W8BEN",
        uploadedAt: new Date("2026-08-10T09:00:00Z"),
      },
    ]);
  });

  it("says WHO has one and who does not", async () => {
    const rows = await listEditorTaxFormSummaries();
    expect(rows.map((r) => [r.editorUserId, r.onFile])).toEqual([
      ["ed_1", true],
      ["ed_2", false],
    ]);
    expect(rows[0].label).toBe("W-8BEN");
    expect(rows[1].label).toBeNull();
  });

  it("⛔ NEVER SELECTS THE KEY — a list is the surface that leaks", async () => {
    // Screenshotted, cached, pasted into support threads, rendered for every
    // row whether anybody needed it or not.
    await listEditorTaxFormSummaries();
    const select = db.editorTaxForm.findMany.mock.calls[0][0].select;
    expect(Object.keys(select)).not.toContain("formStoragePath");
    expect(Object.keys(select).sort()).toEqual([
      "formType",
      "uploadedAt",
      "userId",
    ]);
  });

  it("⛔ the serialised list contains no key and no URL", async () => {
    const raw = JSON.stringify(await listEditorTaxFormSummaries());
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain("http");
  });

  it("only reads FILED rows — a PENDING upload must not read as 'on file'", async () => {
    await listEditorTaxFormSummaries();
    expect(db.editorTaxForm.findMany.mock.calls[0][0].where.status).toBe("FILED");
  });

  it("short-circuits with no editors rather than querying for an empty IN ()", async () => {
    db.editorPayoutAccount.findMany.mockResolvedValue([]);
    expect(await listEditorTaxFormSummaries()).toEqual([]);
    expect(db.editorTaxForm.findMany).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛔ THE ONE EXIT — revealEditorTaxFormForAdmin", () => {
  it("returns the key for a FILED form", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_1",
      formType: "W8BEN",
      status: "FILED",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const result = await revealEditorTaxFormForAdmin("ed_1", null);
    if (!result.ok) throw new Error("unreachable");
    expect(result.storagePath).toBe(KEY);
    expect(result.label).toBe("W-8BEN");
  });

  it("returns a URL for nobody — signing is the ROUTE's job", async () => {
    // Keeping the signer out of this module means there is no function
    // anywhere that turns a user id straight into a fetchable link, and the
    // module stays worker-safe with no storage import.
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_1",
      formType: "W8BEN",
      status: "FILED",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const result = await revealEditorTaxFormForAdmin("ed_1", null);
    expect(Object.keys(result)).not.toContain("downloadUrl");
    expect(JSON.stringify(result)).not.toContain("http");
  });

  it("can fetch a SUPERSEDED form by id — the one a past payment was made under", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_old",
      formType: "W8BEN",
      status: "SUPERSEDED",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const result = await revealEditorTaxFormForAdmin("ed_1", "tf_old");
    expect(result.ok).toBe(true);
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where).toEqual({
      userId: "ed_1",
      id: "tf_old",
    });
  });

  it("⛔ refuses a PENDING row — there may be no bytes behind it", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_p",
      formType: "W8BEN",
      status: "PENDING",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const result = await revealEditorTaxFormForAdmin("ed_1", "tf_p");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NOT_FOUND");
    expect(JSON.stringify(result)).not.toContain(EDITOR_TAX_FORM_PREFIX);
  });

  it("⛔ IS SCOPED TO THE NAMED EDITOR — an id alone names nothing", async () => {
    await revealEditorTaxFormForAdmin("ed_1", "tf_belonging_to_someone_else");
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where.userId).toBe("ed_1");
  });

  it("says nothing at all when there is no form", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(null);
    const result = await revealEditorTaxFormForAdmin("ed_1", null);
    expect(result.ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the access log", () => {
  it("records WHO, and snapshots their email", async () => {
    // ⚠️ No FK on `viewedByUserId` and the email is copied in: an access log
    // whose subject can be erased by deleting a user row is not an access log.
    const result = await recordEditorTaxFormAccess({
      taxFormId: "tf_1",
      editorUserId: "ed_1",
      viewedByUserId: "admin_1",
      viewedByEmail: "owner@rippleugc.com",
    });
    expect(result.logged).toBe(true);
    expect(db.editorTaxFormAccess.create.mock.calls[0][0].data).toEqual({
      taxFormId: "tf_1",
      editorUserId: "ed_1",
      viewedByUserId: "admin_1",
      viewedByEmail: "owner@rippleugc.com",
    });
  });

  it("⛔ records NO copy of, and no key to, the document", async () => {
    await recordEditorTaxFormAccess({
      taxFormId: "tf_1",
      editorUserId: "ed_1",
      viewedByUserId: "admin_1",
      viewedByEmail: "owner@rippleugc.com",
    });
    const raw = JSON.stringify(db.editorTaxFormAccess.create.mock.calls[0][0]);
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
  });

  it("NEVER THROWS — a logging outage must not block a legitimate read", async () => {
    // …but it REPORTS the failure, so the route can say so out loud instead of
    // leaving a read silently unrecorded.
    db.editorTaxFormAccess.create.mockRejectedValue(new Error("db down"));
    const result = await recordEditorTaxFormAccess({
      taxFormId: "tf_1",
      editorUserId: "ed_1",
      viewedByUserId: "admin_1",
      viewedByEmail: "owner@rippleugc.com",
    });
    expect(result.logged).toBe(false);
  });

  it("reads back newest-first, scoped to one editor", async () => {
    db.editorTaxFormAccess.findMany.mockResolvedValue([
      {
        id: "acc_2",
        viewedByEmail: "owner@rippleugc.com",
        viewedAt: new Date("2026-08-12T00:00:00Z"),
      },
    ]);
    const rows = await listEditorTaxFormAccesses("ed_1");
    expect(rows).toHaveLength(1);
    const call = db.editorTaxFormAccess.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ editorUserId: "ed_1" });
    expect(call.orderBy).toEqual({ viewedAt: "desc" });
  });
});

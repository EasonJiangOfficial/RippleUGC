/**
 * app/api/admin/editor-tax-forms/__tests__/route.test.ts
 *
 * THE ADMIN'S TAX FILE. Owner, 2026-08-09: "…and we're good".
 *
 * The properties this endpoint exists to hold:
 *   1. ⛔ A LIST CARRIES PRESENCE, NEVER CONTENT. No key, no URL, no filename —
 *      a list is the surface that is screenshotted, cached and pasted into
 *      support threads.
 *   2. ⛔ EVERY RETRIEVAL IS LOGGED, naming the admin who did it. Retrieval
 *      without a log is a read nobody can account for.
 *   3. THE SIGNED URL IS SHORT-LIVED, and the KEY still never leaves the
 *      server (`createSignedDownloadUrl` gets it; the body does not).
 *   4. ADMIN ONLY. A non-admin gets nothing, and nothing is logged for them.
 *
 * ⚠️ NO NETWORK, NO S3. `@/lib/storage` is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminMock = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  isAdminAuthenticated: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => adminMock);

const storage = vi.hoisted(() => ({ createSignedDownloadUrl: vi.fn() }));
vi.mock("@/lib/storage", () => storage);

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  editorPayoutAccount: { findMany: vi.fn() },
  editorTaxForm: { findFirst: vi.fn(), findMany: vi.fn() },
  editorTaxFormAccess: { create: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { GET, POST } from "../route";
import {
  EDITOR_TAX_FORM_PREFIX,
  TAX_FORM_DOWNLOAD_EXPIRY_SECONDS,
} from "@/lib/editor/tax-form-catalog";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";

const KEY = `${EDITOR_TAX_FORM_PREFIX}/tok1tok2/form.pdf`;
const SIGNED = "https://bucket.example/signed?X-Amz-Expires=120&X-Amz-Signature=z";

function post(body: unknown): Request {
  return new Request("http://localhost/api/admin/editor-tax-forms", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminMock.requireAdmin.mockResolvedValue({ userId: "admin_1", error: null });
  db.user.findUnique.mockResolvedValue({ email: "owner@rippleugc.com" });
  db.editorPayoutAccount.findMany.mockResolvedValue([
    {
      userId: "ed_1",
      usPerson: false,
      user: { name: "Juan", email: "juan@example.com" },
    },
    {
      userId: "ed_2",
      usPerson: null,
      user: { name: null, email: "nothing@example.com" },
    },
  ]);
  db.editorTaxForm.findMany.mockResolvedValue([
    {
      userId: "ed_1",
      formType: "W8BEN",
      uploadedAt: new Date("2026-08-10T09:00:00Z"),
    },
  ]);
  db.editorTaxForm.findFirst.mockResolvedValue({
    id: "tf_1",
    formType: "W8BEN",
    status: "FILED",
    contentType: "application/pdf",
    formStoragePath: KEY,
  });
  db.editorTaxFormAccess.create.mockResolvedValue({ id: "acc_1" });
  db.editorTaxFormAccess.findMany.mockResolvedValue([
    {
      id: "acc_1",
      viewedByEmail: "owner@rippleugc.com",
      viewedAt: new Date("2026-08-12T10:00:00Z"),
    },
  ]);
  storage.createSignedDownloadUrl.mockResolvedValue(SIGNED);
});

describe("⛔ ADMIN ONLY", () => {
  it("GET: a non-admin is refused before any read", async () => {
    adminMock.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await GET(new NextRequest("http://localhost/api/admin/editor-tax-forms"))).status).toBe(403);
    expect(db.editorPayoutAccount.findMany).not.toHaveBeenCalled();
  });

  it("POST: a non-admin gets no URL, and NOTHING is logged for them", async () => {
    adminMock.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(post({ editorUserId: "ed_1" }));
    expect(res.status).toBe(403);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxFormAccess.create).not.toHaveBeenCalled();
  });
});

describe("⛔ GET — PRESENCE ONLY", () => {
  it("says who has a form and who does not", async () => {
    const body = await (await GET(new NextRequest("http://localhost/api/admin/editor-tax-forms"))).json();
    expect(body.editors).toHaveLength(2);
    expect(body.editors[0]).toMatchObject({
      editorUserId: "ed_1",
      onFile: true,
      label: "W-8BEN",
      usPerson: false,
    });
    expect(body.editors[1]).toMatchObject({ onFile: false, usPerson: null });
  });

  it("⛔ CARRIES NO KEY, NO URL AND NO FILENAME", async () => {
    const raw = await (await GET(new NextRequest("http://localhost/api/admin/editor-tax-forms"))).text();
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain("http");
    expect(raw).not.toContain("downloadUrl");
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(raw, `${field} must not appear in a list body`).not.toContain(
        `"${field}"`,
      );
    }
  });

  it("⛔ mints NO signed url and logs NOTHING — a list is not an access", async () => {
    // A GET that minted a URL per row would make "who read whose tax document"
    // answer "everyone, constantly".
    await GET(new NextRequest("http://localhost/api/admin/editor-tax-forms"));
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxFormAccess.create).not.toHaveBeenCalled();
  });

  it("⛔ does not SELECT the key in the underlying query", async () => {
    await GET(new NextRequest("http://localhost/api/admin/editor-tax-forms"));
    const select = db.editorTaxForm.findMany.mock.calls[0][0].select;
    expect(Object.keys(select)).not.toContain("formStoragePath");
  });
});

describe("POST — retrieving ONE document", () => {
  it("mints a SHORT-LIVED signed URL from the key", async () => {
    const res = await POST(post({ editorUserId: "ed_1" }));
    expect(res.status).toBe(200);
    expect(storage.createSignedDownloadUrl).toHaveBeenCalledWith(
      KEY,
      TAX_FORM_DOWNLOAD_EXPIRY_SECONDS,
    );
    const body = await res.json();
    expect(body.downloadUrl).toBe(SIGNED);
    expect(body.expiresInSeconds).toBe(TAX_FORM_DOWNLOAD_EXPIRY_SECONDS);
    expect(TAX_FORM_DOWNLOAD_EXPIRY_SECONDS).toBeLessThanOrEqual(300);
  });

  it("⛔ THE KEY GOES INTO THE SIGNER AND NOWHERE ELSE", async () => {
    // The signed URL necessarily encodes the key — that is what a signed URL
    // is. What must not happen is the RAW key riding in a field of its own,
    // where it would be logged, cached and pasted without the signature's
    // two-minute lifetime attached.
    const res = await POST(post({ editorUserId: "ed_1" }));
    const body = await res.json();
    expect(Object.values(body)).not.toContain(KEY);
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(Object.keys(body), field).not.toContain(field);
    }
  });

  it("⛔ LOGS THE RETRIEVAL — who, whose, and which form", async () => {
    await POST(post({ editorUserId: "ed_1" }));
    expect(db.editorTaxFormAccess.create.mock.calls[0][0].data).toEqual({
      taxFormId: "tf_1",
      editorUserId: "ed_1",
      viewedByUserId: "admin_1",
      // SNAPSHOTTED, so deleting the admin cannot erase who read the document.
      viewedByEmail: "owner@rippleugc.com",
    });
  });

  it("⛔ THE LOG ROW CARRIES NO KEY AND NO EXTRACT FROM THE DOCUMENT", async () => {
    await POST(post({ editorUserId: "ed_1" }));
    const raw = JSON.stringify(db.editorTaxFormAccess.create.mock.calls[0][0]);
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain(SIGNED);
  });

  it("reports a FAILED log out loud rather than reading silently", async () => {
    // The admin is entitled to the document and a logging outage must not block
    // the owner's own compliance file — but an unrecorded read has to be
    // visible, not silent.
    db.editorTaxFormAccess.create.mockRejectedValue(new Error("db down"));
    const body = await (await POST(post({ editorUserId: "ed_1" }))).json();
    expect(body.logged).toBe(false);
    expect(body.downloadUrl).toBe(SIGNED);
  });

  it("shows the whole access history back to the person who just triggered one", async () => {
    const body = await (await POST(post({ editorUserId: "ed_1" }))).json();
    expect(body.accesses).toEqual([
      {
        id: "acc_1",
        viewedByEmail: "owner@rippleugc.com",
        viewedAt: "2026-08-12T10:00:00.000Z",
      },
    ]);
  });

  it("can retrieve a SUPERSEDED form by id — the one a past payment used", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_old",
      formType: "W8BEN",
      status: "SUPERSEDED",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const res = await POST(post({ editorUserId: "ed_1", formId: "tf_old" }));
    expect(res.status).toBe(200);
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where).toEqual({
      userId: "ed_1",
      id: "tf_old",
    });
  });

  it("404s when there is no form, and mints nothing and logs nothing", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(null);
    const res = await POST(post({ editorUserId: "ed_nobody" }));
    expect(res.status).toBe(404);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxFormAccess.create).not.toHaveBeenCalled();
  });

  it("⛔ refuses a PENDING row — there may be no bytes behind it", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_p",
      formType: "W8BEN",
      status: "PENDING",
      contentType: "application/pdf",
      formStoragePath: KEY,
    });
    const res = await POST(post({ editorUserId: "ed_1", formId: "tf_p" }));
    expect(res.status).toBe(404);
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("400s a malformed body without touching storage", async () => {
    for (const body of [{}, { editorUserId: "" }, null]) {
      const res = await POST(post(body));
      expect(res.status).toBe(400);
    }
    expect(storage.createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxFormAccess.create).not.toHaveBeenCalled();
  });

  it("⛔ scopes the lookup to the NAMED editor — an id alone names nothing", async () => {
    await POST(post({ editorUserId: "ed_1", formId: "tf_belongs_to_ed_2" }));
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where.userId).toBe("ed_1");
  });

  it("the sentinel is not vacuous — the forbidden list covers the key", () => {
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "formStoragePath",
    );
  });
});

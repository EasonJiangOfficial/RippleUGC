/**
 * app/api/editor/tax-form/__tests__/route.test.ts
 *
 * Owner, 2026-08-09: "can I just send them a form through ripple and they have
 * to fill it out and reupload it into ripple and we're good".
 *
 * The properties this endpoint exists to hold:
 *   1. ⛔ IT READS AND WRITES THE SESSION EDITOR'S ROW AND NOBODY ELSE'S.
 *   2. ⛔ THE DOCUMENT NEVER COMES BACK — not the key, not a URL, not a
 *      filename, NOT EVEN TO THE PERSON WHO UPLOADED IT. The bucket still
 *      answers anonymous GETs (lib/storage-url.ts), so the key IS the document.
 *   3. THE BLANK FORM IS THE IRS'S, over https, on irs.gov.
 *   4. CONFIRMATION JUDGES WHAT STORAGE HOLDS, not what the browser claimed.
 *
 * ⚠️ NO NETWORK, NO S3. `@/lib/storage` is mocked (as ~130 other test files
 * already do) and no provider is contacted anywhere in this lane.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);

const storage = vi.hoisted(() => ({ headObject: vi.fn() }));
vi.mock("@/lib/storage", () => storage);

const db = vi.hoisted(() => ({
  editorPayoutAccount: { findUnique: vi.fn(), updateMany: vi.fn() },
  editorTaxForm: {
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { GET, PUT, POST } from "../route";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";
import { EDITOR_TAX_FORM_PREFIX } from "@/lib/editor/tax-form-catalog";

const KEY = `${EDITOR_TAX_FORM_PREFIX}/tok1tok2/form.pdf`;

const asEditor = (userId = "ed_session") =>
  authMock.requireEditor.mockResolvedValue({
    userId,
    brandId: "org_a",
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  });

const asStranger = () =>
  authMock.requireEditor.mockResolvedValue({
    userId: null,
    brandId: null,
    creatorUserIds: null,
    isHeadEditor: null,
    error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
  });

function req(method: string, body: unknown): Request {
  return new Request("http://localhost/api/editor/tax-form", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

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
  asEditor();
  account(false);
  db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
  db.editorTaxForm.findFirst.mockResolvedValue(null);
  db.editorTaxForm.updateMany.mockResolvedValue({ count: 1 });
  storage.headObject.mockResolvedValue({
    contentLength: 51200,
    contentType: "application/pdf",
  });
});

describe("auth", () => {
  it("a non-editor is refused before any read or write", async () => {
    asStranger();
    expect((await GET(new NextRequest("http://localhost/api/editor/tax-form"))).status).toBe(403);
    expect((await PUT(req("PUT", { usPerson: false }))).status).toBe(403);
    expect((await POST(req("POST", { uploadId: "x" }))).status).toBe(403);
    expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
    expect(db.editorTaxForm.findFirst).not.toHaveBeenCalled();
  });
});

describe("GET — which form, and where the blank one is", () => {
  it("⛔ links the IRS's OWN pdf over https — Ripple hosts no form", async () => {
    const body = await (await GET(new NextRequest("http://localhost/api/editor/tax-form"))).json();
    expect(body.requiredFormType).toBe("W8BEN");
    const w8 = body.forms.find(
      (f: { formType: string }) => f.formType === "W8BEN",
    );
    expect(new URL(w8.blankFormUrl).hostname).toBe("www.irs.gov");
    expect(new URL(w8.blankFormUrl).protocol).toBe("https:");
    expect(w8.blankFormUrl).toMatch(/\.pdf$/);
  });

  it("serves the W-9 for an editor who says they ARE a US person", async () => {
    account(true);
    const body = await (await GET(new NextRequest("http://localhost/api/editor/tax-form"))).json();
    expect(body.requiredFormType).toBe("W9");
    expect(body.allowedFormTypes).toEqual(["W9"]);
  });

  it("offers NO form before the question is answered", async () => {
    // Serving a W-8BEN to someone who has not said they are foreign is Ripple
    // taking a position on their status.
    account(null);
    const body = await (await GET(new NextRequest("http://localhost/api/editor/tax-form"))).json();
    expect(body.usPerson).toBeNull();
    expect(body.forms).toEqual([]);
    expect(body.satisfied).toBe(false);
  });

  it("⛔ reports PRESENCE ONLY — no key, no URL, no filename", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue({
      id: "tf_1",
      formType: "W8BEN",
      status: "FILED",
      contentType: "application/pdf",
      sizeBytes: 51200,
      uploadedAt: new Date("2026-08-10T09:00:00Z"),
      supersededAt: null,
      createdAt: new Date("2026-08-10T08:00:00Z"),
    });
    const raw = await (await GET(new NextRequest("http://localhost/api/editor/tax-form"))).text();
    expect(JSON.parse(raw).onFile).toBe(true);
    expect(JSON.parse(raw).filedLabel).toBe("W-8BEN");
    // The editor already HAS the file they uploaded; minting them a download
    // would widen the surface for nothing.
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain("downloadUrl");
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key in the body`).not.toContain(
        field,
      );
    }
  });

  it("⛔ never SELECTS the key in the first place", async () => {
    await GET(new NextRequest("http://localhost/api/editor/tax-form"));
    const select = db.editorTaxForm.findFirst.mock.calls[0][0].select;
    expect(Object.keys(select)).not.toContain("formStoragePath");
  });

  it("reads the SESSION editor's rows and nobody else's", async () => {
    await GET(new NextRequest("http://localhost/api/editor/tax-form"));
    expect(db.editorTaxForm.findFirst.mock.calls[0][0].where.userId).toBe(
      "ed_session",
    );
    expect(db.editorPayoutAccount.findUnique.mock.calls[0][0].where).toEqual({
      userId: "ed_session",
    });
  });
});

describe("PUT — THE ONE QUESTION", () => {
  it("records the answer for the SESSION editor", async () => {
    const res = await PUT(req("PUT", { usPerson: false }));
    expect(res.status).toBe(200);
    expect(db.editorPayoutAccount.updateMany.mock.calls[0][0]).toEqual({
      where: { userId: "ed_session" },
      data: { usPerson: false },
    });
  });

  it("⛔ IGNORES a userId in the body", async () => {
    // An editor answering FOR somebody else would decide which certificate
    // that person is asked for.
    await PUT(
      req("PUT", {
        userId: "victim",
        editorUserId: "victim",
        usPerson: true,
      }),
    );
    const call = db.editorPayoutAccount.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ userId: "ed_session" });
    expect(JSON.stringify(call)).not.toContain("victim");
  });

  it("refuses anything that is not a real boolean — no coercion", async () => {
    // "false", 0 and "" are all things a form might send, and every one of them
    // would silently record the WRONG declaration about a person's tax status.
    for (const bad of ["true", "false", 0, 1, "", null, undefined, {}]) {
      db.editorPayoutAccount.updateMany.mockClear();
      const res = await PUT(req("PUT", { usPerson: bad }));
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
    }
  });

  it("refuses when there is no payout account yet, and says what to do", async () => {
    db.editorPayoutAccount.updateMany.mockResolvedValue({ count: 0 });
    const res = await PUT(req("PUT", { usPerson: false }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.refusal).toBe("NO_ACCOUNT");
    expect(body.error).toMatch(/payout email first/i);
  });

  it("400s a body that is not JSON at all", async () => {
    const res = await PUT(
      new Request("http://localhost/api/editor/tax-form", {
        method: "PUT",
        body: "}{",
      }),
    );
    expect(res.status).toBe(400);
    expect(db.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
  });
});

describe("POST — confirming the upload", () => {
  beforeEach(() => {
    db.editorTaxForm.findFirst.mockImplementation(
      async ({ select }: { select: Record<string, boolean> }) =>
        select?.formStoragePath
          ? { formStoragePath: KEY }
          : { id: "tf_new", formType: "W8BEN" },
    );
  });

  it("⛔ TAKES AN OPAQUE uploadId, NEVER A STORAGE KEY", async () => {
    // A client-supplied key would let an editor name any object in the bucket
    // and have it filed as their certificate — or have an admin handed a signed
    // download of somebody else's private upload.
    await POST(req("POST", { uploadId: "tf_new" }));
    const where = db.editorTaxForm.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({
      id: "tf_new",
      userId: "ed_session",
      status: "PENDING",
    });
  });

  it("ignores a storagePath a caller tries to smuggle in", async () => {
    await POST(
      req("POST", {
        uploadId: "tf_new",
        storagePath: "edit-deliveries/someone/secret.mp4",
        formStoragePath: "edit-deliveries/someone/secret.mp4",
      }),
    );
    const calls = JSON.stringify(db.editorTaxForm.findFirst.mock.calls);
    expect(calls).not.toContain("edit-deliveries");
    expect(storage.headObject).toHaveBeenCalledWith(KEY);
  });

  it("⛔ JUDGES WHAT STORAGE HOLDS, not what the browser declared", async () => {
    storage.headObject.mockResolvedValue({
      contentLength: 900,
      contentType: "text/html",
    });
    const res = await POST(req("POST", { uploadId: "tf_new" }));
    expect(res.status).toBe(400);
    expect((await res.json()).refusal).toBe("UNSUPPORTED_FILE");
  });

  it("refuses when the PUT never actually happened", async () => {
    storage.headObject.mockResolvedValue(null);
    const res = await POST(req("POST", { uploadId: "tf_new" }));
    expect(res.status).toBe(400);
    expect((await res.json()).refusal).toBe("NO_BYTES");
  });

  it("404s an uploadId that is not this editor's PENDING row", async () => {
    db.editorTaxForm.findFirst.mockResolvedValue(null);
    const res = await POST(req("POST", { uploadId: "tf_theirs" }));
    expect(res.status).toBe(404);
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  it("400s a missing uploadId without touching storage", async () => {
    for (const body of [{}, { uploadId: "" }, { uploadId: 7 }]) {
      const res = await POST(req("POST", body));
      expect(res.status).toBe(400);
    }
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  it("files it, and the 201 body STILL carries no key", async () => {
    const res = await POST(req("POST", { uploadId: "tf_new" }));
    expect(res.status).toBe(201);
    const raw = await res.text();
    expect(JSON.parse(raw).filed).toBe(true);
    expect(raw).not.toContain(EDITOR_TAX_FORM_PREFIX);
    expect(raw).not.toContain("tok1tok2");
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key in the body`).not.toContain(
        field,
      );
    }
  });

  it("the sentinel is not vacuous — the forbidden list is non-empty", () => {
    expect(EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS.length).toBeGreaterThan(0);
    expect([...EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS]).toContain(
      "formStoragePath",
    );
  });
});

/**
 * Every KEY in a JSON body, at any depth.
 *
 * ⚠️ KEYS, NOT A SUBSTRING SEARCH — the same reason the payout-account route
 * test walks keys: `storagePath` is a substring of nothing legitimate here, but
 * `paypalEmail` is a PREFIX of the legitimate `paypalEmailMasked`, and one
 * shared helper shape keeps the two sentinels comparable.
 */
function bodyKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) bodyKeys(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      bodyKeys(v, out);
    }
  }
  return out;
}

describe("the key-walker is not vacuous", () => {
  it("does see the keys that ARE present", () => {
    const keys = bodyKeys({
      a: 1,
      nested: { formStoragePath: "editor-tax-forms/x/form.pdf" },
      list: [{ paypalEmail: "e@x.com" }],
    });
    expect([...keys]).toContain("formStoragePath");
    expect([...keys]).toContain("paypalEmail");
  });
});

/**
 * app/api/editor/tax-form/upload-url/__tests__/route.test.ts
 *
 * THE PRESIGN. Owner, 2026-08-09: "…and they have to fill it out and reupload
 * it into ripple and we're good".
 *
 * ═══ THE PROPERTY THIS FILE EXISTS FOR ════════════════════════════════════
 * `lib/storage-url.ts` records that the media bucket carries an UNCONDITIONAL
 * public-read grant to `Principal: "*"` (verified 2026-07-25; the lockdown is
 * PLANNED, NOT DONE). So the storage KEY of a signed W-8BEN is a bearer token
 * for a document carrying a legal name, a home address, a date of birth and
 * often a foreign TIN. Everything below is about that key:
 *
 *   · it is MINTED SERVER-SIDE and never accepted from a caller;
 *   · it contains NO userId, NO email, NO timestamp and NO client filename;
 *   · it is NOT in the response body — the client gets an opaque `uploadId`.
 *
 * ⚠️ NO NETWORK, NO S3, NO PROVIDER. `@/lib/storage` is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);

const rateLimit = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => rateLimit);

const storage = vi.hoisted(() => ({ createSignedUploadUrl: vi.fn() }));
vi.mock("@/lib/storage", () => storage);

const db = vi.hoisted(() => ({
  editorPayoutAccount: { findUnique: vi.fn() },
  editorTaxForm: { create: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { POST } from "../route";
import {
  EDITOR_TAX_FORM_PREFIX,
  MAX_TAX_FORM_BYTES,
} from "@/lib/editor/tax-form-catalog";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";
import { NextRequest } from "next/server";

const asEditor = (userId = "ed_session") =>
  authMock.requireEditor.mockResolvedValue({
    userId,
    brandId: "org_a",
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  });

function post(body: unknown): NextRequest {
  return new NextRequest(
    new Request("http://localhost/api/editor/tax-form/upload-url", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

const GOOD = {
  formType: "W8BEN",
  contentType: "application/pdf",
  sizeBytes: 51200,
};

beforeEach(() => {
  vi.clearAllMocks();
  asEditor();
  rateLimit.checkRateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  db.editorPayoutAccount.findUnique.mockResolvedValue({
    paypalEmailMasked: "ed****@example.com",
    version: 1,
    updatedAt: new Date("2026-08-09T10:00:00Z"),
    usPerson: false,
  });
  db.editorTaxForm.updateMany.mockResolvedValue({ count: 0 });
  db.editorTaxForm.create.mockResolvedValue({ id: "tf_new" });
  storage.createSignedUploadUrl.mockResolvedValue(
    "https://bucket.example/signed?X-Amz-Signature=abc",
  );
});

describe("auth and rate limiting", () => {
  it("a non-editor is refused before anything is minted", async () => {
    authMock.requireEditor.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      isHeadEditor: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });
    const res = await POST(post(GOOD));
    expect(res.status).toBe(403);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("429s past the cap — every call leaves a key and possibly bytes behind", async () => {
    rateLimit.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 60 });
    const res = await POST(post(GOOD));
    expect(res.status).toBe(429);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("the rate limit is keyed per EDITOR", async () => {
    await POST(post(GOOD));
    expect(rateLimit.checkRateLimit.mock.calls[0][0]).toBe(
      "editor-tax-form-presign:ed_session",
    );
  });
});

describe("⛔ THE KEY IS MINTED SERVER-SIDE AND CARRIES NOTHING KNOWABLE", () => {
  it("is inside the tax-form namespace with a FIXED filename", async () => {
    await POST(post(GOOD));
    const key = storage.createSignedUploadUrl.mock.calls[0][0] as string;
    expect(key.startsWith(`${EDITOR_TAX_FORM_PREFIX}/`)).toBe(true);
    expect(key.split("/").pop()).toBe("form.pdf");
  });

  it("⛔ contains NO userId — that id is already published in the admin DTO", async () => {
    // `editorUserId` rides in the admin withdrawal list, so a key built from it
    // would be partially reconstructable from a response a browser has held.
    await POST(post(GOOD));
    const key = storage.createSignedUploadUrl.mock.calls[0][0] as string;
    expect(key).not.toContain("ed_session");
  });

  it("⛔ IGNORES a filename entirely — a filename names the person", async () => {
    // `juan-dela-cruz-w8ben-signed.pdf` would put the editor's own name inside
    // the secret. The route's schema has no filename field at all.
    await POST(
      post({ ...GOOD, filename: "juan-dela-cruz-w8ben-signed.pdf" }),
    );
    const key = storage.createSignedUploadUrl.mock.calls[0][0] as string;
    expect(key.toLowerCase()).not.toContain("juan");
    expect(key.toLowerCase()).not.toContain("dela-cruz");
    expect(key.toLowerCase()).not.toContain("signed");
  });

  it("⛔ IGNORES a caller-supplied storagePath", async () => {
    await POST(
      post({ ...GOOD, storagePath: "edit-deliveries/victim/private.mp4" }),
    );
    const key = storage.createSignedUploadUrl.mock.calls[0][0] as string;
    expect(key).not.toContain("edit-deliveries");
    expect(key.startsWith(`${EDITOR_TAX_FORM_PREFIX}/`)).toBe(true);
  });

  it("two calls mint two DIFFERENT keys", async () => {
    // A deterministic key would be guessable from one leak; it would also mean
    // a re-upload silently overwrote the certificate a past payment was made
    // under.
    await POST(post(GOOD));
    await POST(post(GOOD));
    const [a] = storage.createSignedUploadUrl.mock.calls[0];
    const [b] = storage.createSignedUploadUrl.mock.calls[1];
    expect(a).not.toBe(b);
    // …and each is long enough to be unguessable.
    expect((a as string).length).toBeGreaterThan(50);
  });

  it("⛔ THE KEY IS NOT IN THE RESPONSE BODY — only an opaque uploadId", async () => {
    const raw = await (await POST(post(GOOD))).text();
    const key = storage.createSignedUploadUrl.mock.calls[0][0] as string;
    expect(raw).not.toContain(key);
    expect(raw).not.toContain(`${EDITOR_TAX_FORM_PREFIX}/`);
    const body = JSON.parse(raw);
    expect(body.uploadId).toBe("tf_new");
    expect(Object.keys(body).sort()).toEqual([
      "contentLength",
      "contentType",
      "formType",
      "uploadId",
      "uploadUrl",
    ]);
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(Object.keys(body), field).not.toContain(field);
    }
  });
});

describe("what is bound into the signature", () => {
  it("the declared length AND type ride into the signed PUT", async () => {
    // A validated size that never enters the signed operation secures nothing:
    // a URL minted for a 3 MB PDF would otherwise accept 2 GB.
    await POST(post(GOOD));
    expect(storage.createSignedUploadUrl.mock.calls[0][1]).toBe("application/pdf");
    expect(storage.createSignedUploadUrl.mock.calls[0][2]).toBe(51200);
  });
});

describe("what is refused", () => {
  it("415s a file type that is not a PDF or a photo", async () => {
    for (const contentType of [
      "image/svg+xml",
      "text/html",
      "application/zip",
      "video/mp4",
    ]) {
      const res = await POST(post({ ...GOOD, contentType }));
      expect(res.status, contentType).toBe(415);
    }
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
    expect(db.editorTaxForm.create).not.toHaveBeenCalled();
  });

  it("413s a file over the cap", async () => {
    const res = await POST(post({ ...GOOD, sizeBytes: MAX_TAX_FORM_BYTES + 1 }));
    expect(res.status).toBe(413);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("400s before the ONE question is answered", async () => {
    db.editorPayoutAccount.findUnique.mockResolvedValue({
      paypalEmailMasked: "ed****@example.com",
      version: 1,
      updatedAt: new Date(),
      usPerson: null,
    });
    const res = await POST(post(GOOD));
    expect(res.status).toBe(400);
    expect((await res.json()).refusal).toBe("RESIDENCY_UNANSWERED");
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("400s a form type the residency answer does not allow", async () => {
    const res = await POST(post({ ...GOOD, formType: "W9" }));
    expect(res.status).toBe(400);
    expect((await res.json()).refusal).toBe("WRONG_FORM_TYPE");
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("400s a malformed body", async () => {
    for (const body of [{}, { formType: "W8BEN" }, { ...GOOD, sizeBytes: -1 }]) {
      const res = await POST(post(body));
      expect(res.status).toBe(400);
    }
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });
});

describe("the pending row", () => {
  it("is written for the SESSION editor and retires any earlier slot", async () => {
    await POST(post({ ...GOOD, userId: "victim" }));
    expect(db.editorTaxForm.create.mock.calls[0][0].data.userId).toBe(
      "ed_session",
    );
    expect(JSON.stringify(db.editorTaxForm.create.mock.calls[0][0])).not.toContain(
      "victim",
    );
    expect(db.editorTaxForm.updateMany.mock.calls[0][0].where).toEqual({
      userId: "ed_session",
      status: "PENDING",
    });
  });

  it("stores the key it just minted, and opens as PENDING", async () => {
    await POST(post(GOOD));
    const data = db.editorTaxForm.create.mock.calls[0][0].data;
    expect(data.status).toBe("PENDING");
    expect(data.formStoragePath).toBe(
      storage.createSignedUploadUrl.mock.calls[0][0],
    );
  });
});

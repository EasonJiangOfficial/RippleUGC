/**
 * Tests for POST /api/admin/editors — specifically the email→userId
 * resolution added so an admin can grant editor status by the email address
 * on the target's account, without knowing their raw User.id (see the module
 * docstring in ../route.ts). The pre-existing userId path and admin-gating
 * behavior are exercised through it (only `prisma`/`requireAdmin`/the
 * provisioning lib are mocked).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    editorProfile: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const provisioningMock = vi.hoisted(() => ({
  provisionMarketplaceEditor: vi.fn(),
  revokeMarketplaceEditor: vi.fn(),
  setMarketplaceEditorScope: vi.fn(),
}));
vi.mock("@/lib/editor/provisioning", () => ({
  provisionMarketplaceEditor: (...a: unknown[]) =>
    provisioningMock.provisionMarketplaceEditor(...a),
  revokeMarketplaceEditor: (...a: unknown[]) =>
    provisioningMock.revokeMarketplaceEditor(...a),
  setMarketplaceEditorScope: (...a: unknown[]) =>
    provisioningMock.setMarketplaceEditorScope(...a),
}));

const outboxMock = vi.hoisted(() => ({
  enqueueEmail: vi.fn(),
  normaliseEmail: (email: string) => email.trim().toLowerCase(),
}));
vi.mock("@/lib/email/outbox", () => outboxMock);

const emailTemplateMock = vi.hoisted(() => ({
  buildEditorApplicationApprovedEmail: vi.fn(() => ({
    subject: "You're approved to edit on Ripple",
    html: "<p>approved</p>",
  })),
}));
vi.mock("@/lib/email/editor-marketplace", () => emailTemplateMock);

import { POST } from "../route";

function postRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/editors", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  provisioningMock.provisionMarketplaceEditor.mockResolvedValue({
    ok: true,
    editorProfileId: "ep-1",
    globalScope: false,
    created: true,
    platformSeatId: null,
  });
  outboxMock.enqueueEmail.mockResolvedValue({ outboxId: "ob_1", deduped: false });
});

describe("POST /api/admin/editors — email resolution", () => {
  it("resolves email to a userId and passes the RESOLVED id to provisionMarketplaceEditor, never the raw email", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-42" });

    const res = await POST(postRequest({ email: "Editor@Example.com " }));
    expect(res.status).toBe(200);

    // Canonicalised (trim + lowercase) the same way login does.
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { email: "editor@example.com" },
      select: { id: true },
    });
    expect(provisioningMock.provisionMarketplaceEditor).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "user-42" }),
    );
  });

  it("404s when no user matches the email — provisionMarketplaceEditor is never called", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    const res = await POST(postRequest({ email: "ghost@example.com" }));
    expect(res.status).toBe(404);
    expect(provisioningMock.provisionMarketplaceEditor).not.toHaveBeenCalled();
  });

  it("a raw userId still works and skips the email→userId RESOLUTION lookup", async () => {
    // ⚠️ Since the approval email was added, `user.findUnique` IS called once
    // more after a successful provision — to fetch the approved user's
    // contact details (see the "approval email" describe block below), which
    // reads by ID, never by email. What this test still pins is that the
    // email→userId RESOLUTION branch (turning a raw email into a userId)
    // never runs when a userId is supplied directly.
    const res = await POST(postRequest({ userId: "user-7" }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: expect.anything() } }),
    );
    expect(provisioningMock.provisionMarketplaceEditor).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "user-7" }),
    );
  });

  it("400s when neither userId nor email is supplied", async () => {
    const res = await POST(postRequest({ globalScope: true }));
    expect(res.status).toBe(400);
    expect(provisioningMock.provisionMarketplaceEditor).not.toHaveBeenCalled();
  });

  it("403s for a non-admin before any lookup runs", async () => {
    const { NextResponse } = await import("next/server");
    adminAuthMock.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Not authorized" }, { status: 403 }),
    });

    const res = await POST(postRequest({ email: "editor@example.com" }));
    expect(res.status).toBe(403);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/editors — the approval email", () => {
  it("is built and enqueued ONCE on a successful approval", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-7",
      email: "applicant@example.com",
      name: "Ada Applicant",
    });
    const res = await POST(postRequest({ userId: "user-7" }));
    expect(res.status).toBe(200);
    expect(emailTemplateMock.buildEditorApplicationApprovedEmail).toHaveBeenCalledTimes(1);
    expect(outboxMock.enqueueEmail).toHaveBeenCalledTimes(1);
    const call = outboxMock.enqueueEmail.mock.calls[0][0];
    expect(call.to).toBe("applicant@example.com");
    // Keyed on the USER, not the request: a re-approval (or re-granting an
    // already-approved editor) can never re-send it — `enqueueEmail` dedupes
    // on `messageKey`.
    expect(call.messageKey).toBe("editor-application-approved:user-7");
  });

  it("is best-effort — an email failure never fails the approval response", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-7",
      email: "applicant@example.com",
      name: "Ada Applicant",
    });
    outboxMock.enqueueEmail.mockRejectedValueOnce(new Error("outbox down"));
    const res = await POST(postRequest({ userId: "user-7" }));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("sends nothing when the approved user has no email on file", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-7", email: null, name: null });
    const res = await POST(postRequest({ userId: "user-7" }));
    expect(res.status).toBe(200);
    expect(outboxMock.enqueueEmail).not.toHaveBeenCalled();
  });

  it("is never sent when provisioning itself refuses", async () => {
    provisioningMock.provisionMarketplaceEditor.mockResolvedValueOnce({
      ok: false,
      status: 403,
      reason: "NOT_ADMIN",
      message: "Only an admin may add an editor.",
    });
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-7",
      email: "applicant@example.com",
      name: "Ada Applicant",
    });
    const res = await POST(postRequest({ userId: "user-7" }));
    expect(res.status).toBe(403);
    expect(outboxMock.enqueueEmail).not.toHaveBeenCalled();
  });
});

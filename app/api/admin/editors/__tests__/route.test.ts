/**
 * The admin review queue. Pinned: the admin guard, the pending-first order (a
 * queue that buries the rows needing a decision is not a queue), and that an
 * email lookup resolves the same account a case/whitespace variant names.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  profileFindMany: vi.fn(),
  userFindUnique: vi.fn(),
  reviewEditorApplication: vi.fn(),
  provisionMarketplaceEditor: vi.fn(),
  revokeMarketplaceEditor: vi.fn(),
  setMarketplaceEditorScope: vi.fn(),
  createEditorAccount: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: h.requireAdmin }));
vi.mock("@/lib/prisma", () => ({
  prisma: { editorProfile: { findMany: h.profileFindMany }, user: { findUnique: h.userFindUnique } },
}));
vi.mock("@/lib/editor/provisioning", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/editor/provisioning")
  >();
  return {
    ...actual,
    reviewEditorApplication: h.reviewEditorApplication,
    provisionMarketplaceEditor: h.provisionMarketplaceEditor,
    revokeMarketplaceEditor: h.revokeMarketplaceEditor,
    setMarketplaceEditorScope: h.setMarketplaceEditorScope,
    createEditorAccount: h.createEditorAccount,
  };
});

import { GET, POST, PATCH, DELETE } from "@/app/api/admin/editors/route";

/**
 * These handlers go through `routeHandler` (lib/api/json-boundary.ts), whose
 * route-facing type requires the `req` Next always passes — so a zero-argument
 * call is a type error, not a shortcut. None of the verbs exercised here reads
 * the request, so one shared throwaway is the whole fixture.
 */
const anyReq = () => new Request("https://test.local/");


function post(body: unknown) {
  return new Request("http://localhost/api/admin/editors", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  h.profileFindMany.mockResolvedValue([]);
  h.reviewEditorApplication.mockResolvedValue({
    ok: true,
    editorProfileId: "p1",
    status: "APPROVED",
    platformSeatId: "seat-1",
  });
  h.provisionMarketplaceEditor.mockResolvedValue({
    ok: true,
    editorProfileId: "p1",
    globalScope: true,
    created: true,
    platformSeatId: "seat-1",
  });
  h.revokeMarketplaceEditor.mockResolvedValue({
    ok: true,
    editorProfileId: "p1",
    globalScope: true,
    created: false,
    platformSeatId: null,
  });
  h.setMarketplaceEditorScope.mockResolvedValue({
    ok: true,
    editorProfileId: "p1",
    globalScope: false,
    created: false,
    platformSeatId: null,
  });
  h.createEditorAccount.mockResolvedValue({
    ok: true,
    userId: "u-new",
    editorProfileId: "p-new",
    globalScope: true,
    platformSeatId: "seat-new",
  });
});

describe("admin guard", () => {
  it("passes requireAdmin's own error through on both verbs", async () => {
    const { NextResponse } = await import("next/server");
    h.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    expect((await GET(anyReq())).status).toBe(403);
    expect((await POST(post({ userId: "u", decision: "APPROVE" }))).status).toBe(403);
    expect(h.reviewEditorApplication).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("puts PENDING applications FIRST, whatever the DB order was", async () => {
    h.profileFindMany.mockResolvedValue([
      { id: "a", status: "APPROVED" },
      { id: "b", status: "PENDING" },
      { id: "c", status: "REJECTED" },
      { id: "d", status: "PENDING" },
    ]);

    const body = await (await GET(anyReq())).json();
    expect(body.editors.map((e: { id: string }) => e.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
  });
});

describe("POST", () => {
  it("400s without a decision", async () => {
    expect((await POST(post({ userId: "u" }))).status).toBe(400);
    expect(h.reviewEditorApplication).not.toHaveBeenCalled();
  });

  it("400s an invented decision", async () => {
    expect(
      (await POST(post({ userId: "u", decision: "MAYBE" }))).status,
    ).toBe(400);
  });

  it("400s with neither userId nor email", async () => {
    expect((await POST(post({ decision: "APPROVE" }))).status).toBe(400);
  });

  it("resolves a whitespaced, mixed-case email to the account", async () => {
    h.userFindUnique.mockResolvedValue({ id: "user-9" });
    h.reviewEditorApplication.mockResolvedValue({
      ok: true,
      editorProfileId: "p1",
      status: "APPROVED",
      platformSeatId: "seat-1",
    });

    const res = await POST(
      post({ email: " Editor@Example.com ", decision: "APPROVE" }),
    );

    expect(res.status).toBe(200);
    expect(h.userFindUnique.mock.calls[0][0].where.email).toBe(
      "editor@example.com",
    );
    expect(h.reviewEditorApplication).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "user-9", decision: "APPROVE" }),
    );
  });

  it("404s an email nobody has", async () => {
    h.userFindUnique.mockResolvedValue(null);
    expect(
      (await POST(post({ email: "nobody@example.com", decision: "APPROVE" })))
        .status,
    ).toBe(404);
  });

  it("surfaces the provisioning layer's own refusal status", async () => {
    h.reviewEditorApplication.mockResolvedValue({
      ok: false,
      status: 403,
      message: "Only an admin may review an editor application.",
    });

    expect(
      (await POST(post({ userId: "u", decision: "APPROVE" }))).status,
    ).toBe(403);
  });
});

/**
 * ⛔ THE GAP THAT LET THE ADMIN EDITOR TAB BREAK IN PRODUCTION WHILE EVERY TEST
 * STAYED GREEN. app/admin/components/AdminEditorsTab.tsx is tested against a
 * stubbed `fetch`, and this route is tested against mocked provisioning — so
 * after a merge reshaped the route, the tab's four writes 400'd or 405'd and
 * nothing failed. These cases send THIS ROUTE the exact bodies THAT COMPONENT
 * builds, through the real zod schema and the real verb exports.
 *
 * If you change a body in AdminEditorsTab, change it here too — that is the
 * whole point of the duplication.
 */
describe("the bodies AdminEditorsTab actually sends", () => {
  function req(method: string, body: unknown) {
    return new Request("http://localhost/api/admin/editors", {
      method,
      body: JSON.stringify(body),
    });
  }

  it("Approve (handleApprove) reviews the application — the door the approval email is behind", async () => {
    const res = await POST(req("POST", { userId: "u-1", decision: "APPROVE" }));
    expect(res.status).toBe(200);
    expect(h.reviewEditorApplication).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u-1", decision: "APPROVE" }),
    );
  });

  it("Add editor (handleAdd) grants by email", async () => {
    h.userFindUnique.mockResolvedValue({ id: "u-2" });
    const res = await POST(
      req("POST", {
        email: "new@example.com",
        decision: "GRANT",
        globalScope: true,
      }),
    );
    expect(res.status).toBe(200);
    expect(h.provisionMarketplaceEditor).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u-2", globalScope: true }),
    );
    expect(h.reviewEditorApplication).not.toHaveBeenCalled();
  });

  it("Reactivate (handleReactivate) grants by userId", async () => {
    const res = await POST(
      req("POST", { userId: "u-3", decision: "GRANT", globalScope: false }),
    );
    expect(res.status).toBe(200);
    expect(h.provisionMarketplaceEditor).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u-3", globalScope: false }),
    );
  });

  it("Scope badge (handleSetScope) PATCHes — the verb existed, then did not", async () => {
    const res = await PATCH(
      req("PATCH", { userId: "u-4", globalScope: false }),
    );
    expect(res.status).toBe(200);
    expect(h.setMarketplaceEditorScope).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u-4", globalScope: false }),
    );
  });

  it("Revoke / Decline (handleRevoke) DELETEs", async () => {
    const res = await DELETE(req("DELETE", { userId: "u-5" }));
    expect(res.status).toBe(200);
    expect(h.revokeMarketplaceEditor).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u-5" }),
    );
  });

  it("still 400s a POST with no decision at all — forgetting the field never grants a seat", async () => {
    expect((await POST(req("POST", { userId: "u-6" }))).status).toBe(400);
    expect(h.provisionMarketplaceEditor).not.toHaveBeenCalled();
    expect(h.reviewEditorApplication).not.toHaveBeenCalled();
  });

  it("passes requireAdmin's refusal through PATCH and DELETE too", async () => {
    const { NextResponse } = await import("next/server");
    h.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await PATCH(req("PATCH", { userId: "u", globalScope: true }))).status).toBe(403);
    expect((await DELETE(req("DELETE", { userId: "u" }))).status).toBe(403);
    expect(h.setMarketplaceEditorScope).not.toHaveBeenCalled();
    expect(h.revokeMarketplaceEditor).not.toHaveBeenCalled();
  });
});

/**
 * OWNER-CREATED EDITOR ACCOUNTS. The gate is the point: `CREATE` is the only
 * branch that mints a credential-bearing account, so it takes bare
 * `requireAdmin()` (full admin only) on top of the `page:editors` guard every
 * other branch takes.
 */
describe("POST decision: CREATE", () => {
  /** requireAdmin() with NO argument is the full-admin-only shape. */
  async function scopedAdminOnly() {
    const { NextResponse } = await import("next/server");
    h.requireAdmin.mockImplementation(async (grant?: string) =>
      grant === undefined
        ? {
            userId: null,
            error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
          }
        : { userId: "scoped-1", error: null },
    );
  }

  it("creates the account and never echoes the password back", async () => {
    const res = await POST(
      post({
        email: "New.Editor@Example.com ",
        decision: "CREATE",
        password: "hunter2hunter2",
        name: "New Editor",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      userId: "u-new",
      editorProfileId: "p-new",
      globalScope: true,
      platformSeatId: "seat-new",
    });
    expect(JSON.stringify(body)).not.toContain("hunter2hunter2");
    expect(h.createEditorAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "New.Editor@Example.com",
        password: "hunter2hunter2",
        name: "New Editor",
      }),
    );
    // It must NOT go looking for an existing user first: for CREATE, the
    // absence of that user is the point, not a 404.
    expect(h.userFindUnique).not.toHaveBeenCalled();
  });

  it("REFUSES a scoped page:editors admin — minting an account needs full admin", async () => {
    await scopedAdminOnly();
    const res = await POST(
      post({ email: "a@b.com", decision: "CREATE", password: "hunter2hunter2" }),
    );
    expect(res.status).toBe(403);
    expect(h.createEditorAccount).not.toHaveBeenCalled();
  });

  it("still lets that same scoped admin GRANT — the extra gate is CREATE-only", async () => {
    await scopedAdminOnly();
    h.userFindUnique.mockResolvedValue({ id: "u-9" });
    const res = await POST(post({ email: "a@b.com", decision: "GRANT" }));
    expect(res.status).toBe(200);
    expect(h.provisionMarketplaceEditor).toHaveBeenCalled();
  });

  it("400s a short password, and a CREATE with no password at all", async () => {
    expect(
      (await POST(post({ email: "a@b.com", decision: "CREATE", password: "short" })))
        .status,
    ).toBe(400);
    expect((await POST(post({ email: "a@b.com", decision: "CREATE" }))).status).toBe(400);
    expect(h.createEditorAccount).not.toHaveBeenCalled();
  });

  it("passes a 409 for an email that already has an account straight through", async () => {
    h.createEditorAccount.mockResolvedValue({
      ok: false,
      status: 409,
      reason: "EMAIL_TAKEN",
      message: "That email already has an account.",
    });
    const res = await POST(
      post({ email: "a@b.com", decision: "CREATE", password: "hunter2hunter2" }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already has an account");
  });
});

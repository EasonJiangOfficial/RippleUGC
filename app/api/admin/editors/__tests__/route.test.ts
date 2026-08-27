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
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: h.requireAdmin }));
vi.mock("@/lib/prisma", () => ({
  prisma: { editorProfile: { findMany: h.profileFindMany }, user: { findUnique: h.userFindUnique } },
}));
vi.mock("@/lib/editor/provisioning", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/editor/provisioning")
  >();
  return { ...actual, reviewEditorApplication: h.reviewEditorApplication };
});

import { GET, POST } from "@/app/api/admin/editors/route";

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

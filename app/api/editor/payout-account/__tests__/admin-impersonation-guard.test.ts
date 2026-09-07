/**
 * PUT /api/editor/payout-account — ADMIN ACT-AS MUST NOT CHANGE PAYOUT ROUTING.
 *
 * THE ATTACK THIS FILE REPRODUCES. A platform admin starts a legitimate
 * "Log in as" session on an editor (POST /api/admin/impersonate), then PUTs
 * `{"paypalEmail":"attacker@example.com"}` here. Nothing else stops it:
 *  - `requireEditor()` resolves the ACT-AS TARGET (lib/editor/auth.ts calls
 *    `resolveEffectiveSession`), so the write lands on the EDITOR's own row.
 *  - The middleware non-GET wall covers only the community `rc_impersonate`
 *    cookie; admin act-as is documented as full act-as INCLUDING mutations.
 *  - There is no editor-side destination-change audit row, so the swap is
 *    attributed to the editor and leaves no trace of who really made it.
 * The next manual PayPal payout then goes to the attacker's address.
 *
 * ⚠️ THE REAL GUARD RUNS HERE — `@/lib/admin/impersonation` is NOT mocked.
 * jose signs a genuine act-as cookie and the whole chain executes (signature →
 * live-session binding → DB admin re-check → live audit row), so this file
 * proves the route is actually closed, not merely that it calls a stub.
 * Mirrors lib/admin/__tests__/impersonation.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

process.env.NEXTAUTH_SECRET = "test-secret-for-editor-payout-actas-tests";

const ADMIN = "admin-1";
const EDITOR = "ed_target";
const SESSION_ID = "actas-row-1";

const mocks = vi.hoisted(() => ({
  requireEditor: vi.fn(),
  getServerSession: vi.fn(),
  cookieStore: { get: vi.fn() },
  prisma: {
    editorPayoutAccount: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    // Read by the REAL guard while validating the act-as claim.
    user: { findUnique: vi.fn() },
    adminImpersonationSession: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/editor/auth", () => ({ requireEditor: mocks.requireEditor }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  loadTeamMembershipClaims: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => mocks.cookieStore),
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: (plain: string) => `enc(${plain})`,
  decrypt: (cipher: string) => cipher.replace(/^enc\(|\)$/g, ""),
}));

import { GET, PUT } from "../route";
import {
  signAdminImpersonationToken,
  ADMIN_IMPERSONATION_COOKIE,
} from "@/lib/admin/impersonation-cookie";

/** Put a genuine, signed admin act-as cookie on the request. */
async function actingAsEditor() {
  const token = await signAdminImpersonationToken({
    sessionId: SESSION_ID,
    adminId: ADMIN,
    targetUserId: EDITOR,
  });
  mocks.cookieStore.get.mockImplementation((name: string) =>
    name === ADMIN_IMPERSONATION_COOKIE ? { value: token } : undefined,
  );
}

function putRequest(body: unknown): Request {
  return new Request("http://localhost/api/editor/payout-account", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();

  // requireEditor resolves the act-as TARGET — that swap is the whole reason
  // the write would otherwise land on the victim editor's row.
  mocks.requireEditor.mockResolvedValue({
    userId: EDITOR,
    brandId: "org_a",
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  });

  // No cookie by default: the editor acting as themself.
  mocks.cookieStore.get.mockReturnValue(undefined);
  mocks.getServerSession.mockResolvedValue({ user: { id: ADMIN } });
  mocks.prisma.user.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      where.id === ADMIN ? { adminRole: "ADMIN" } : { adminRole: null },
  );
  mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
    endedAt: null,
    adminId: ADMIN,
    targetUserId: EDITOR,
  });

  mocks.prisma.editorPayoutAccount.findUnique.mockResolvedValue(null);
  mocks.prisma.editorPayoutAccount.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.editorPayoutAccount.upsert.mockImplementation(
    async ({ create }: { create: Record<string, unknown> }) => ({
      paypalEmailMasked: create.paypalEmailMasked,
      version: create.version,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
    }),
  );
});

describe("PUT — admin act-as cannot redirect an editor's PayPal", () => {
  it("⛔ 403s the destination rewrite and writes NOTHING", async () => {
    await actingAsEditor();

    const res = await PUT(putRequest({ paypalEmail: "attacker@example.com" }));

    expect(res.status).toBe(403);
    // The row is the point: no upsert means no new ciphertext, no bumped
    // `version`, and nothing for POST /api/editor/withdrawals to snapshot.
    expect(mocks.prisma.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });

  it("⛔ the residency answer riding along is refused by the SAME guard", async () => {
    // The guard sits BEFORE both writes rather than beside one of them, so
    // the second write in this handler cannot be reached on its own.
    await actingAsEditor();

    const res = await PUT(
      putRequest({ paypalEmail: "attacker@example.com", usPerson: true }),
    );

    expect(res.status).toBe(403);
    expect(mocks.prisma.editorPayoutAccount.updateMany).not.toHaveBeenCalled();
  });

  it("a REVOKED act-as session is not a live claim — and the editor still works", async () => {
    // Server-side revocation: closing the audit row kills every copy of the
    // cookie. Proves the 403 above comes from a VALID claim, not from cookie
    // presence alone (a guard that 403s on a stale cookie would lock a normal
    // editor out of their own payout page).
    await actingAsEditor();
    mocks.prisma.adminImpersonationSession.findUnique.mockResolvedValue({
      endedAt: new Date("2026-08-10T00:00:00Z"),
      adminId: ADMIN,
      targetUserId: EDITOR,
    });

    const res = await PUT(putRequest({ paypalEmail: "editor@example.com" }));

    expect(res.status).toBe(200);
    expect(
      mocks.prisma.editorPayoutAccount.upsert.mock.calls[0][0].where,
    ).toEqual({ userId: EDITOR });
  });

  it("the editor acting as themself is untouched", async () => {
    const res = await PUT(putRequest({ paypalEmail: "editor@example.com" }));

    expect(res.status).toBe(200);
    expect(mocks.prisma.editorPayoutAccount.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("GET is deliberately NOT guarded", () => {
  it("still answers during act-as — it returns only the MASK", async () => {
    // Not an oversight: the creator-side GETs are guarded because they return
    // DECRYPTED destinations. This one never selects the ciphertext, so there
    // is no destination to leak and blocking it would only break the admin's
    // ability to see that a destination exists at all.
    await actingAsEditor();
    mocks.prisma.editorPayoutAccount.findUnique.mockResolvedValueOnce({
      paypalEmailMasked: "ed****@example.com",
      version: 1,
      updatedAt: new Date("2026-08-09T12:00:00Z"),
      usPerson: null,
    });

    const res = await GET(
      new NextRequest("http://localhost/api/editor/payout-account"),
    );
    const raw = await res.text();

    expect(res.status).toBe(200);
    expect(raw).not.toContain("enc(");
    expect(JSON.parse(raw).paypalEmailMasked).toBe("ed****@example.com");
  });
});

describe("the guard is wired, not merely imported", () => {
  it("a non-editor is still refused before the guard ever runs", async () => {
    mocks.requireEditor.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      isHeadEditor: null,
      error: NextResponse.json(
        { error: "Editor access required" },
        { status: 403 },
      ),
    });

    const res = await PUT(putRequest({ paypalEmail: "a@b.com" }));

    expect(res.status).toBe(403);
    expect(mocks.prisma.editorPayoutAccount.upsert).not.toHaveBeenCalled();
  });
});

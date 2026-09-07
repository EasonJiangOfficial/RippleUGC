/**
 * ⛔ THE SECURITY BOUNDARY OF THE WHOLE SCOPED-ADMIN FEATURE.
 *
 * Only a FULL admin may grant or revoke a capability. If a scoped admin could
 * reach /api/admin/admins, it could grant itself every capability and the
 * scoping would be decorative. There is deliberately NO capability that
 * unlocks that route, which is why both verbs call `requireAdmin()` with no
 * argument.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getServerSessionMock = vi.fn();
const userFindUnique = vi.fn();
const userFindFirst = vi.fn();
const userFindMany = vi.fn();
const userUpdate = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUnique(...a),
      findFirst: (...a: unknown[]) => userFindFirst(...a),
      findMany: (...a: unknown[]) => userFindMany(...a),
      update: (...a: unknown[]) => userUpdate(...a),
    },
  },
}));

import { GET, POST } from "@/app/api/admin/admins/route";
import { PARTNER_PRESET } from "@/lib/admin/surfaces";

function req(body: unknown) {
  return new Request("http://localhost/api/admin/admins", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindMany.mockResolvedValue([]);
});

describe("a SCOPED admin cannot grant or revoke anything", () => {
  for (const held of [
    ["PARTNER_CALLS"],
    ["BOOSTED_CAMPAIGNS", "SOCIAL_ACCOUNTS", "PARTNER_CALLS"],
  ]) {
    it(`holding ${held.join("+")} is refused on both verbs`, async () => {
      getServerSessionMock.mockResolvedValue({
        user: { id: "partner-1", adminRole: "USER" },
      });
      userFindUnique.mockResolvedValue({
        adminRole: "USER",
        adminCapabilities: held,
      });

      expect((await GET()).status).toBe(403);

      const res = await POST(req({ userId: "partner-1", fullAdmin: true }));
      expect(res.status).toBe(403);
      // ⛔ AND NOTHING WAS WRITTEN. A 403 that already escalated is the bug.
      expect(userUpdate).not.toHaveBeenCalled();
    });
  }

  it("cannot grant itself a capability it does not hold", async () => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "partner-1", adminRole: "USER" },
    });
    userFindUnique.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["PARTNER_CALLS"],
    });
    const res = await POST(
      req({ userId: "partner-1", capabilities: ["BOOSTED_CAMPAIGNS"] }),
    );
    expect(res.status).toBe(403);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("a plain creator is refused", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "c1", adminRole: "USER" } });
    userFindUnique.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
    expect((await POST(req({ email: "c1@x.com", fullAdmin: true }))).status).toBe(403);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("no session at all is 401", async () => {
    getServerSessionMock.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await POST(req({ userId: "x" }))).status).toBe(401);
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

describe("a FULL admin grants and revokes", () => {
  beforeEach(() => {
    getServerSessionMock.mockResolvedValue({
      user: { id: "owner", adminRole: "ADMIN" },
    });
    userFindFirst.mockResolvedValue({ id: "partner-1" });
    userUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: "partner-1",
      email: "partner@example.com",
      name: "Partner",
      adminRole: (args.data.adminRole as string) ?? "USER",
      adminCapabilities: (args.data.adminCapabilities as string[]) ?? [],
    }));
  });

  /**
   * ⚠️ THE STORED VOCABULARY CHANGED, THE CONTRACT DID NOT.
   *
   * Owner (2026-08-27): *"these partner admin accounts need to have toggles and
   * management for all admin pages and toggles"* + *"pages as a higher level
   * thing in case I dont want some admins to see certain pages entirely"*.
   *
   * The column now stores SURFACE GRANTS (`page:<surface>` / `<surface>.<action>`,
   * lib/admin/surfaces.ts) instead of the three flat capability strings. The
   * three legacy strings remain VALID INPUT and are expanded at read time by
   * `sanitizeGrants`, which is what these two cases now assert — the reach is
   * identical, only the spelling on disk is new. Every security property below
   * (403 writes nothing, no self-grant, unknown dropped, empty is the revoke,
   * an omitted field stays out of `data`) is unchanged.
   */
  it("grants the partner preset by email", async () => {
    const res = await POST(
      req({
        email: "Partner@Example.com ",
        capabilities: ["BOOSTED_CAMPAIGNS", "SOCIAL_ACCOUNTS", "PARTNER_CALLS"],
        fullAdmin: false,
      }),
    );
    expect(res.status).toBe(200);
    // Email is normalised before the lookup.
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "partner@example.com" } }),
    );
    const body = (await res.json()) as { admin: { capabilities: string[] } };
    // The legacy trio expands to exactly the PARTNER preset — same reach.
    expect(body.admin.capabilities.sort()).toEqual(
      [...PARTNER_PRESET].sort(),
    );
  });

  it("DROPS an unrecognised capability instead of storing it", async () => {
    await POST(
      req({ userId: "partner-1", capabilities: ["PARTNER_CALLS", "EVERYTHING", "*"] }),
    );
    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ adminCapabilities: ["page:partner-calls"] }),
      }),
    );
  });

  it("cannot store a grant for the Admins page itself, even by hand", async () => {
    await POST(
      req({
        userId: "partner-1",
        capabilities: ["page:admins", "page:partner-calls"],
      }),
    );
    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ adminCapabilities: ["page:partner-calls"] }),
      }),
    );
  });

  it("an ORPHAN action (no page grant) is dropped, so switching a page off is one edit", async () => {
    await POST(
      req({ userId: "partner-1", capabilities: ["escrow.adjust", "settings.payouts"] }),
    );
    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ adminCapabilities: [] }) }),
    );
  });

  it("an empty list is the revoke", async () => {
    const res = await POST(req({ userId: "partner-1", capabilities: [] }));
    expect(res.status).toBe(200);
    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ adminCapabilities: [] }),
      }),
    );
  });

  it("omitting a field leaves it alone, so a capability edit cannot demote a full admin", async () => {
    await POST(req({ userId: "partner-1", capabilities: ["PARTNER_CALLS"] }));
    const data = userUpdate.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("adminRole");
  });

  it("an unknown email is 404, not a silent no-op", async () => {
    userFindFirst.mockResolvedValue(null);
    expect((await POST(req({ email: "nobody@example.com" }))).status).toBe(404);
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("neither userId nor email is 400", async () => {
    expect((await POST(req({ capabilities: [] }))).status).toBe(400);
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

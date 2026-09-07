/**
 * SCOPED ADMIN PRIVILEGES — the gate itself.
 *
 * Owner (2026-08-26): *"allow me to create admin accounts with different
 * priveledges"*, first consumer a PARTNER admin.
 *
 * The three properties that make this safe rather than decorative:
 *   1. `requireAdmin()` with NO argument still means FULL ADMIN ONLY, so every
 *      route that did not opt in behaves exactly as it did before.
 *   2. `requireAdmin(CAP)` passes for a full admin OR a scoped admin holding
 *      CAP, and for nobody else.
 *   3. It FAILS CLOSED: unknown capability, missing row, or a database error
 *      all deny.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getServerSessionMock = vi.fn();
const findUniqueMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUniqueMock(...a) } },
}));

import { requireAdmin, isAdminAuthenticated } from "@/lib/admin-auth";
import {
  ADMIN_CAPABILITIES,
  PARTNER_ADMIN_CAPABILITIES,
  sanitizeCapabilities,
  hasAnyAdminCapability,
} from "@/lib/admin/capabilities";

function session(user: Record<string, unknown> | null) {
  getServerSessionMock.mockResolvedValue(user ? { user } : null);
}

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue(null);
});

describe("requireAdmin() — no capability means FULL ADMIN, exactly as before", () => {
  it("a full admin passes and never touches the database", async () => {
    session({ id: "a1", adminRole: "ADMIN" });
    const r = await requireAdmin();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("a1");
    expect(findUniqueMock).not.toHaveBeenCalled();
  });

  it("a SCOPED admin holding every capability is still refused", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: [...ADMIN_CAPABILITIES],
    });
    const r = await requireAdmin();
    expect(r.error?.status).toBe(403);
    // It did not even look: a route that did not opt in cannot be reached.
    expect(findUniqueMock).not.toHaveBeenCalled();
  });

  it("no session is 401, not 403", async () => {
    session(null);
    expect((await requireAdmin()).error?.status).toBe(401);
    expect((await requireAdmin("PARTNER_CALLS")).error?.status).toBe(401);
  });

  it("isAdminAuthenticated stays full-admin-only", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: [...ADMIN_CAPABILITIES],
    });
    expect(await isAdminAuthenticated()).toBe(false);
    session({ id: "a1", adminRole: "ADMIN" });
    expect(await isAdminAuthenticated()).toBe(true);
  });
});

describe("requireAdmin(CAPABILITY) — GRANT", () => {
  it("a scoped admin holding the capability passes", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["PARTNER_CALLS"],
    });
    const r = await requireAdmin("PARTNER_CALLS");
    expect(r.error).toBeNull();
    expect(r.userId).toBe("p1");
  });

  it("a full admin passes every capability implicitly", async () => {
    session({ id: "a1", adminRole: "ADMIN" });
    for (const cap of ADMIN_CAPABILITIES) {
      expect((await requireAdmin(cap)).error).toBeNull();
    }
  });

  it("the PARTNER preset unlocks exactly the three the owner named", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: [...PARTNER_ADMIN_CAPABILITIES],
    });
    for (const cap of PARTNER_ADMIN_CAPABILITIES) {
      expect((await requireAdmin(cap)).error).toBeNull();
    }
  });

  it("a stale JWT that says USER on a row that says ADMIN is still a full admin", async () => {
    session({ id: "a1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({ adminRole: "ADMIN", adminCapabilities: [] });
    expect((await requireAdmin("PARTNER_CALLS")).error).toBeNull();
  });
});

describe("requireAdmin(CAPABILITY) — DENY, and it fails closed", () => {
  it("a scoped admin NOT holding the capability is refused", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["PARTNER_CALLS"],
    });
    expect((await requireAdmin("BOOSTED_CAMPAIGNS")).error?.status).toBe(403);
    expect((await requireAdmin("SOCIAL_ACCOUNTS")).error?.status).toBe(403);
  });

  it("a plain creator is refused", async () => {
    session({ id: "c1", adminRole: "USER" });
    findUniqueMock.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
    expect((await requireAdmin("PARTNER_CALLS")).error?.status).toBe(403);
  });

  it("an UNKNOWN capability is denied, never allowed", async () => {
    session({ id: "p1", adminRole: "USER" });
    // The row literally holds the string, and it still grants nothing.
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["EVERYTHING", "*", "PARTNER_CALLS "],
    });
    for (const bogus of ["EVERYTHING", "*", "", "partner_calls"]) {
      const r = await requireAdmin(bogus as never);
      expect(r.error?.status).toBe(403);
    }
  });

  it("a missing row is denied", async () => {
    session({ id: "ghost", adminRole: "USER" });
    findUniqueMock.mockResolvedValue(null);
    expect((await requireAdmin("PARTNER_CALLS")).error?.status).toBe(403);
  });

  it("a DATABASE ERROR is denied, not granted", async () => {
    session({ id: "p1", adminRole: "USER" });
    findUniqueMock.mockRejectedValue(new Error("connection lost"));
    expect((await requireAdmin("PARTNER_CALLS")).error?.status).toBe(403);
  });
});

describe("the capability list itself", () => {
  it("sanitize drops anything unrecognised and de-duplicates", () => {
    expect(sanitizeCapabilities(["PARTNER_CALLS", "PARTNER_CALLS", "NOPE"])).toEqual([
      "PARTNER_CALLS",
    ]);
    expect(sanitizeCapabilities(null)).toEqual([]);
    expect(sanitizeCapabilities("PARTNER_CALLS")).toEqual([]);
    expect(sanitizeCapabilities([1, {}, true])).toEqual([]);
  });

  it("holding only junk is not being a scoped admin", () => {
    expect(hasAnyAdminCapability(["NOPE", "EVERYTHING"])).toBe(false);
    expect(hasAnyAdminCapability(["PARTNER_CALLS"])).toBe(true);
    expect(hasAnyAdminCapability([])).toBe(false);
  });

  it("the PARTNER preset is exactly the three the owner named", () => {
    expect([...PARTNER_ADMIN_CAPABILITIES].sort()).toEqual(
      ["BOOSTED_CAMPAIGNS", "PARTNER_CALLS", "SOCIAL_ACCOUNTS"],
    );
  });
});

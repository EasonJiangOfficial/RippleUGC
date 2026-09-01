/**
 * OWNER-CREATED EDITOR ACCOUNTS — `createEditorAccount`.
 *
 * The failure this pins is specific: a form that creates a row but yields an
 * account that cannot log in, or one that is an "editor" by a second, parallel
 * definition that drifts from the approval path. So the assertions are
 *
 *   1. it delegates to `provisionMarketplaceEditor` — the SAME function the
 *      admin Approve button runs — rather than writing `editorProfile` itself;
 *   2. it stores a bcrypt hash and never the plaintext, and never returns it;
 *   3. `emailVerified` is set, because the credentials provider refuses an
 *      unverified account and the owner has no address to verify;
 *   4. a non-admin actor gets 403, and a taken email gets a 409 with a
 *      sentence, not a unique-violation 500.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";

const h = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  profileFindUnique: vi.fn(),
  profileUpsert: vi.fn(),
  seatFindFirst: vi.fn(),
  seatUpsert: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: h.userFindUnique,
      create: h.userCreate,
      update: h.userUpdate,
    },
    editorProfile: {
      findUnique: h.profileFindUnique,
      upsert: h.profileUpsert,
    },
    brandTeamMember: { findFirst: h.seatFindFirst, upsert: h.seatUpsert },
  },
}));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "platform-org" })),
}));

import { createEditorAccount } from "@/lib/editor/provisioning";

const ADMIN = "admin-1";
const PASSWORD = "correct-horse-battery";

/**
 * Three distinct `user.findUnique` calls run in this flow and the mock has to
 * tell them apart by their `select`: the actor's adminRole, the
 * email-uniqueness check (must miss), and provisionMarketplaceEditor's own
 * lookup of the target it is about to grant (must hit).
 */
function adminAndFreeEmail(adminRole: string | null = "ADMIN") {
  h.userFindUnique.mockImplementation(
    async (args: { where?: { id?: string }; select?: Record<string, boolean> }) => {
      if (args.select?.adminRole) return { adminRole };
      if (args.where?.id) return { id: args.where.id };
      return null; // by email: nobody has it yet
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  adminAndFreeEmail();
  h.userCreate.mockResolvedValue({ id: "u-new" });
  h.userUpdate.mockResolvedValue({});
  h.profileFindUnique.mockResolvedValue(null);
  h.profileUpsert.mockResolvedValue({ id: "p-new", globalScope: true });
  h.seatFindFirst.mockResolvedValue(null);
  h.seatUpsert.mockResolvedValue({ id: "seat-new" });
});

describe("createEditorAccount", () => {
  it("creates a loginable account and grants editor status through the approval path", async () => {
    const res = await createEditorAccount({
      actorUserId: ADMIN,
      email: "  New.Editor@Example.COM ",
      password: PASSWORD,
      name: "  New Editor  ",
    });

    expect(res).toEqual({
      ok: true,
      userId: "u-new",
      editorProfileId: "p-new",
      globalScope: true,
      platformSeatId: "seat-new",
    });

    const created = h.userCreate.mock.calls[0][0].data;
    expect(created.email).toBe("new.editor@example.com"); // normalised
    expect(created.name).toBe("New Editor");
    // The credentials provider hard-gates on this; without it the account the
    // owner just made cannot sign in.
    expect(created.emailVerified).toBe(true);
    expect(created.onboardingCompleted).toBe(true);

    // The password is HASHED, never stored, and never handed back.
    expect(created.passwordHash).not.toBe(PASSWORD);
    expect(created.passwordHash.startsWith("$2")).toBe(true);
    expect(bcrypt.compareSync(PASSWORD, created.passwordHash)).toBe(true);
    expect(JSON.stringify(res)).not.toContain(PASSWORD);

    // ── THE APPROVAL PATH, NOT A SECOND ONE ──────────────────────────────
    // provisionMarketplaceEditor is what stamps these, and it ran: an APPROVED
    // profile with approvedAt, plus the platform-org EDITOR seat and the
    // isCreatorEnabled flag middleware.ts reads.
    const upsert = h.profileUpsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ userId: "u-new" });
    expect(upsert.create.status).toBe("APPROVED");
    expect(upsert.create.approvedAt).toBeInstanceOf(Date);
    expect(upsert.create.active).toBe(true);
    expect(h.seatUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ brandId: "platform-org", userId: "u-new" }),
      }),
    );
    expect(h.userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isCreatorEnabled: true } }),
    );
  });

  it("falls back to the local part of the email when no name is given", async () => {
    await createEditorAccount({
      actorUserId: ADMIN,
      email: "solo@example.com",
      password: PASSWORD,
    });
    expect(h.userCreate.mock.calls[0][0].data.name).toBe("solo");
  });

  it("409s a taken email with a sentence, and creates nothing", async () => {
    h.userFindUnique.mockImplementation(async (args: { select?: Record<string, boolean> }) =>
      args.select?.adminRole ? { adminRole: "ADMIN" } : { id: "u-existing" },
    );
    const res = await createEditorAccount({
      actorUserId: ADMIN,
      email: "taken@example.com",
      password: PASSWORD,
    });
    expect(res.ok).toBe(false);
    expect(res).toMatchObject({ status: 409, reason: "EMAIL_TAKEN" });
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.profileUpsert).not.toHaveBeenCalled();
  });

  it("403s a non-admin actor before touching anything", async () => {
    adminAndFreeEmail("USER");
    const res = await createEditorAccount({
      actorUserId: "not-admin",
      email: "x@example.com",
      password: PASSWORD,
    });
    expect(res).toMatchObject({ status: 403, reason: "NOT_ADMIN" });
    expect(h.userCreate).not.toHaveBeenCalled();
  });
});

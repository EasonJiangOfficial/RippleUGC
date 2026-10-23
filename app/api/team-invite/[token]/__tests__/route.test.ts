/**
 * Tests — GET /api/team-invite/[token] (PUBLIC landing-page metadata).
 *
 * A shareable link is seen by people with no account, so the response must be
 * minimal and leak-free: {valid, reason, role, orgName, orgKind,
 * editorsExclusiveNotice} ONLY — never an email, member list, brandId,
 * useCount, or maxUses. Dead tokens return a coarse `reason`
 * (revoked/expired/exhausted); unknown/short tokens 404.
 *
 * `editorsExclusiveNotice` is the JOIN-TIME DISCLOSURE (owner: "the editor
 * should know that when joining the organization"). It must be present BEFORE
 * acceptance, which is why it rides on this pre-accept metadata rather than on
 * the accept response — and it is null for a non-editor role so an org setting
 * is never disclosed to an unrelated invitee.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { teamInvite: { findUnique: mocks.findUnique } },
}));
vi.mock("@/lib/email/app-url", () => ({ appUrl: () => "https://www.rippleugc.com" }));

import { GET } from "@/app/api/team-invite/[token]/route";
import { NextRequest } from "next/server";

const TOKEN = "tok_abcdefgh_long";
const params = (token = TOKEN) => ({ params: Promise.resolve({ token }) });
const greq = () => new NextRequest("http://localhost/api/team-invite/x");

function stubRow(overrides: Record<string, unknown> = {}) {
  mocks.findUnique.mockResolvedValue({
    role: "EDITOR",
    revokedAt: null,
    expiresAt: null,
    maxUses: null,
    useCount: 0,
    brand: {
      brandName: "Acme",
      name: null,
      orgType: "BRAND",
      editorsExclusive: false,
    },
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubRow();
});

describe("GET /api/team-invite/[token] — validity", () => {
  it("returns valid:true with role + org meta for a live token", async () => {
    const res = await GET(greq(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      valid: true,
      reason: null,
      role: "EDITOR",
      orgName: "Acme",
      orgKind: "BRAND",
      editorsExclusiveNotice: null,
    });
  });

  it("DISCLOSES the restriction to an editor when the org is exclusive", async () => {
    stubRow({
      role: "EDITOR",
      brand: {
        brandName: "Strict Co",
        name: null,
        orgType: "BRAND",
        editorsExclusive: true,
      },
    });
    const body = await (await GET(greq(), params())).json();
    // Stated BEFORE the Join button is ever rendered, and it names the org.
    expect(body.editorsExclusiveNotice).toContain("Strict Co");
    expect(body.editorsExclusiveNotice).toMatch(/only take on new editing work/i);
  });

  it("DISCLOSES it to a HEAD_EDITOR too", async () => {
    stubRow({
      role: "HEAD_EDITOR",
      brand: {
        brandName: "Strict Co",
        name: null,
        orgType: "BRAND",
        editorsExclusive: true,
      },
    });
    const body = await (await GET(greq(), params())).json();
    expect(body.editorsExclusiveNotice).toBeTruthy();
  });

  it("stays SILENT for a non-editor invitee of the same exclusive org", async () => {
    // A manager or VA is not governed by the editor setting, so surfacing it
    // would leak an org setting to someone it does not apply to.
    for (const role of ["MANAGER", "VA"]) {
      stubRow({
        role,
        brand: {
          brandName: "Strict Co",
          name: null,
          orgType: "BRAND",
          editorsExclusive: true,
        },
      });
      const body = await (await GET(greq(), params())).json();
      expect(body.editorsExclusiveNotice).toBeNull();
    }
  });

  it("stays SILENT for an editor when the org is NOT exclusive (the default)", async () => {
    stubRow({ role: "EDITOR" }); // editorsExclusive: false from stubRow
    const body = await (await GET(greq(), params())).json();
    expect(body.editorsExclusiveNotice).toBeNull();
  });

  it("reports COMMUNITY orgKind and falls back name → brandName", async () => {
    stubRow({
      brand: {
        brandName: null,
        name: "Creators Club",
        orgType: "COMMUNITY",
        editorsExclusive: false,
      },
    });
    const body = await (await GET(greq(), params())).json();
    expect(body.orgKind).toBe("COMMUNITY");
    expect(body.orgName).toBe("Creators Club");
  });

  it("falls back to 'the team' when both brandName and name are null", async () => {
    stubRow({ brand: { brandName: null, name: null, orgType: "BRAND", editorsMayWorkOutside: true } });
    expect((await (await GET(greq(), params())).json()).orgName).toBe("the team");
  });

  it.each([
    ["revoked", { revokedAt: new Date() }],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
    ["exhausted", { maxUses: 1, useCount: 1 }],
  ])("returns valid:false reason:'%s' for a dead token", async (reason, over) => {
    stubRow(over);
    const body = await (await GET(greq(), params())).json();
    expect(body.valid).toBe(false);
    expect(body.reason).toBe(reason);
    // role/org still returned so the page can say "your EDITOR invite to Acme
    // is no longer valid" — but nothing sensitive.
    expect(body.role).toBe("EDITOR");
  });
});

describe("GET /api/team-invite/[token] — no PII / not-found", () => {
  it("leaks NOTHING beyond {valid,reason,role,orgName,orgKind,editorsExclusiveNotice}", async () => {
    const body = await (await GET(greq(), params())).json();
    expect(Object.keys(body).sort()).toEqual(
      [
        "editorsExclusiveNotice",
        "orgKind",
        "orgName",
        "reason",
        "role",
        "valid",
      ].sort(),
    );
    const raw = JSON.stringify(body).toLowerCase();
    expect(raw).not.toContain("brandid");
    expect(raw).not.toContain("usecount");
    expect(raw).not.toContain("maxuses");
    expect(raw).not.toContain("@"); // no email addresses
  });

  it("404s an unknown token", async () => {
    mocks.findUnique.mockResolvedValue(null);
    const res = await GET(greq(), params());
    expect(res.status).toBe(404);
  });

  it("404s a too-short token WITHOUT querying the DB", async () => {
    const res = await GET(greq(), params("short"));
    expect(res.status).toBe(404);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});

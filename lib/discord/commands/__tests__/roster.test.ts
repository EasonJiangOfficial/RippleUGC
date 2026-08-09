/**
 * lib/discord/commands/roster — identity, authority, and creator resolution.
 *
 * This is the security boundary of the slash-command feature, so the tests are
 * about what must be IMPOSSIBLE, not about the happy path:
 *   · an unlinked snowflake resolves to nobody (no username fallback);
 *   · a STAFF seat (EDITOR/HEAD_EDITOR/VA) is not org authority;
 *   · every creator lookup is scoped `brandId IN (the caller's own orgs)`, so a
 *     forged or stale `<orgId>:<creatorId>` value reaches nothing;
 *   · an unknown name is "none" and an ambiguous one is "ambiguous" — never a
 *     silent pick.
 * Prisma is mocked so the QUERY ARGUMENTS themselves are assertable: the scope
 * predicate is the thing under test, and a test that only checked the returned
 * rows would pass even if the `where` clause dropped the org filter entirely.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const userFindUnique = vi.fn();
const teamFindMany = vi.fn();
const membershipFindMany = vi.fn();
const membershipFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => teamFindMany(...a) },
    brandMembership: {
      findMany: (...a: unknown[]) => membershipFindMany(...a),
      findUnique: (...a: unknown[]) => membershipFindUnique(...a),
    },
  },
}));

import {
  resolveDiscordActor,
  resolveTargetCreator,
  searchRosterCreators,
  encodeTargetValue,
  decodeTargetValue,
  DISCORD_ORG_AUTHORITY_ROLES,
  type DiscordActor,
} from "../roster";

const SNOWFLAKE = "123456789012345678";

const BRAND_ORG = { orgId: "org-brand", orgName: "Acme", orgKind: "brand" as const };
const COMM_ORG = { orgId: "org-comm", orgName: "Skool", orgKind: "community" as const };

function actorWith(orgs: DiscordActor["orgs"]): DiscordActor {
  return { userId: "user-1", userName: "Manager", orgs };
}

function membershipRow(brandId: string, creatorId: string, name: string | null) {
  return { id: `m-${brandId}-${creatorId}`, brandId, creatorId, creator: { name } };
}

beforeEach(() => {
  userFindUnique.mockReset();
  teamFindMany.mockReset();
  membershipFindMany.mockReset();
  membershipFindUnique.mockReset();
  teamFindMany.mockResolvedValue([]);
  membershipFindMany.mockResolvedValue([]);
});

describe("resolveDiscordActor — identity", () => {
  it("returns null for an UNLINKED snowflake (no username fallback, ever)", async () => {
    userFindUnique.mockResolvedValueOnce(null);
    expect(await resolveDiscordActor(SNOWFLAKE)).toBeNull();
    // And it looked the user up by the linked column, not by anything guessable.
    expect(userFindUnique.mock.calls[0][0].where).toEqual({
      discordUserId: SNOWFLAKE,
    });
  });

  it("gives a role=BRAND account its own org (it holds no team row)", async () => {
    userFindUnique.mockResolvedValueOnce({
      id: "org-brand",
      name: "Owner",
      brandName: "Acme",
      role: "BRAND",
      orgType: "BRAND",
    });
    const actor = await resolveDiscordActor(SNOWFLAKE);
    expect(actor?.userId).toBe("org-brand");
    expect(actor?.orgs).toEqual([
      { orgId: "org-brand", orgName: "Acme", orgKind: "brand" },
    ]);
  });

  it("labels a COMMUNITY org as community", async () => {
    userFindUnique.mockResolvedValueOnce({
      id: "org-comm",
      name: "Leader",
      brandName: null,
      role: "BRAND",
      orgType: "COMMUNITY",
    });
    const actor = await resolveDiscordActor(SNOWFLAKE);
    expect(actor?.orgs[0]).toEqual({
      orgId: "org-comm",
      orgName: "Leader",
      orgKind: "community",
    });
  });

  it("resolves OWNER/MANAGER team seats, and asks the DB for NOTHING else", async () => {
    userFindUnique.mockResolvedValueOnce({
      id: "user-1",
      name: "Manager",
      brandName: null,
      role: "CREATOR",
      orgType: null,
    });
    teamFindMany.mockResolvedValueOnce([
      { brandId: "org-brand", brand: { name: "A", brandName: "Acme", orgType: "BRAND" } },
      { brandId: "org-comm", brand: { name: "Skool", brandName: null, orgType: "COMMUNITY" } },
    ]);
    const actor = await resolveDiscordActor(SNOWFLAKE);
    expect(actor?.orgs.map((o) => o.orgId)).toEqual(["org-brand", "org-comm"]);
    // STAFF SEATS ARE NOT ORG AUTHORITY — the role filter is the assertion.
    expect(teamFindMany.mock.calls[0][0].where).toEqual({
      userId: "user-1",
      role: { in: ["OWNER", "MANAGER"] },
    });
  });

  it("keeps the authority role list identical to lib/brand-auth's", async () => {
    // Restated in roster.ts as an INDEPENDENT assertion; it must not drift.
    expect([...DISCORD_ORG_AUTHORITY_ROLES]).toEqual(["OWNER", "MANAGER"]);
  });

  it("a linked user with no seats resolves ZERO orgs (not an error, not a guess)", async () => {
    userFindUnique.mockResolvedValueOnce({
      id: "user-1",
      name: "Nobody",
      brandName: null,
      role: "CREATOR",
      orgType: null,
    });
    const actor = await resolveDiscordActor(SNOWFLAKE);
    expect(actor).not.toBeNull();
    expect(actor?.orgs).toEqual([]);
  });

  it("de-duplicates a self-org that also has a team row", async () => {
    userFindUnique.mockResolvedValueOnce({
      id: "org-brand",
      name: "Owner",
      brandName: "Acme",
      role: "BRAND",
      orgType: "BRAND",
    });
    teamFindMany.mockResolvedValueOnce([
      { brandId: "org-brand", brand: { name: "A", brandName: "Acme", orgType: "BRAND" } },
    ]);
    const actor = await resolveDiscordActor(SNOWFLAKE);
    expect(actor?.orgs).toHaveLength(1);
  });
});

describe("target value encoding", () => {
  it("round-trips", () => {
    expect(decodeTargetValue(encodeTargetValue("o1", "c1"))).toEqual({
      orgId: "o1",
      creatorId: "c1",
    });
  });

  it("fits Discord's 100-char choice-value cap for two cuids", () => {
    const cuid = "c".repeat(25);
    expect(encodeTargetValue(cuid, cuid).length).toBeLessThanOrEqual(100);
  });

  it("rejects anything that isn't exactly two non-empty halves", () => {
    for (const junk of ["", "nocolon", "a:b:c", ":b", "a:", ":"]) {
      expect(decodeTargetValue(junk), junk).toBeNull();
    }
  });
});

describe("searchRosterCreators — org scoping", () => {
  it("scopes to the caller's OWN orgs and matches on NAME only", async () => {
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
    ]);
    await searchRosterCreators(actorWith([BRAND_ORG, COMM_ORG]), "sam", 25);
    const where = membershipFindMany.mock.calls[0][0].where;
    expect(where.brandId).toEqual({ in: ["org-brand", "org-comm"] });
    // Name only — never email. The community lens is documented as never
    // exposing member email, and a search that also matched it would be a way
    // to confirm an address the same manager's roster refuses to show.
    expect(where.creator).toEqual({
      name: { contains: "sam", mode: "insensitive" },
    });
    expect(JSON.stringify(where)).not.toContain("email");
  });

  it("lists the roster (no name filter) for an EMPTY query", async () => {
    membershipFindMany.mockResolvedValueOnce([]);
    await searchRosterCreators(actorWith([BRAND_ORG]), "", 25);
    expect(membershipFindMany.mock.calls[0][0].where.creator).toBeUndefined();
  });

  it("returns nothing, and asks the DB nothing, when the caller has no orgs", async () => {
    expect(await searchRosterCreators(actorWith([]), "sam", 25)).toEqual([]);
    expect(membershipFindMany).not.toHaveBeenCalled();
  });

  it("bounds the search text it sends to the database", async () => {
    membershipFindMany.mockResolvedValueOnce([]);
    await searchRosterCreators(actorWith([BRAND_ORG]), "x".repeat(500), 25);
    const q = membershipFindMany.mock.calls[0][0].where.creator.name.contains;
    expect(q.length).toBeLessThanOrEqual(80);
  });

  it("honours the take limit it is given", async () => {
    membershipFindMany.mockResolvedValueOnce([]);
    await searchRosterCreators(actorWith([BRAND_ORG]), "s", 25);
    expect(membershipFindMany.mock.calls[0][0].take).toBe(25);
  });
});

describe("resolveTargetCreator", () => {
  it("resolves a dropdown value via the (org, creator) unique key", async () => {
    membershipFindUnique.mockResolvedValueOnce(
      membershipRow("org-brand", "cre-1", "Sam Smith"),
    );
    const r = await resolveTargetCreator(
      actorWith([BRAND_ORG]),
      encodeTargetValue("org-brand", "cre-1"),
    );
    expect(r.kind).toBe("ok");
    expect(r.kind === "ok" && r.target.creatorName).toBe("Sam Smith");
    expect(membershipFindUnique.mock.calls[0][0].where).toEqual({
      brandId_creatorId: { brandId: "org-brand", creatorId: "cre-1" },
    });
  });

  it("REFUSES a value naming an org the caller has no authority on", async () => {
    // The forged half is the orgId. It is not merely hidden — the unique-key
    // read is never issued at all, so there is no row to leak.
    const r = await resolveTargetCreator(
      actorWith([BRAND_ORG]),
      encodeTargetValue("org-someone-else", "cre-1"),
    );
    expect(membershipFindUnique).not.toHaveBeenCalled();
    // It falls through to the by-id / by-name paths, which are org-scoped too.
    expect(membershipFindMany.mock.calls[0][0].where.brandId).toEqual({
      in: ["org-brand"],
    });
    expect(r.kind).toBe("none");
  });

  it("a stale dropdown pick (creator since removed) is 'none', not a name retry", async () => {
    membershipFindUnique.mockResolvedValueOnce(null);
    const r = await resolveTargetCreator(
      actorWith([BRAND_ORG]),
      encodeTargetValue("org-brand", "cre-gone"),
    );
    expect(r.kind).toBe("none");
    expect(membershipFindMany).not.toHaveBeenCalled();
  });

  it("resolves a bare creatorId, scoped to the caller's orgs", async () => {
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
    ]);
    const r = await resolveTargetCreator(actorWith([BRAND_ORG]), "cre-1");
    expect(r.kind).toBe("ok");
    expect(membershipFindMany.mock.calls[0][0].where).toEqual({
      brandId: { in: ["org-brand"] },
      creatorId: "cre-1",
    });
  });

  it("resolves a unique typed NAME", async () => {
    membershipFindMany
      .mockResolvedValueOnce([]) // by-id miss
      .mockResolvedValueOnce([membershipRow("org-brand", "cre-1", "Sam Smith")]);
    const r = await resolveTargetCreator(actorWith([BRAND_ORG]), "sam");
    expect(r.kind).toBe("ok");
    expect(r.kind === "ok" && r.target.creatorId).toBe("cre-1");
  });

  it("reports AMBIGUOUS rather than picking one of several matches", async () => {
    membershipFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        membershipRow("org-brand", "cre-1", "Sam Smith"),
        membershipRow("org-brand", "cre-2", "Sam Jones"),
      ]);
    const r = await resolveTargetCreator(actorWith([BRAND_ORG]), "sam");
    expect(r.kind).toBe("ambiguous");
    expect(r.kind === "ambiguous" && r.candidates).toHaveLength(2);
  });

  it("reports AMBIGUOUS across two orgs the caller manages", async () => {
    membershipFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        membershipRow("org-brand", "cre-1", "Sam Smith"),
        membershipRow("org-comm", "cre-1", "Sam Smith"),
      ]);
    const r = await resolveTargetCreator(actorWith([BRAND_ORG, COMM_ORG]), "sam");
    expect(r.kind).toBe("ambiguous");
    expect(
      r.kind === "ambiguous" && r.candidates.map((c) => c.org.orgId),
    ).toEqual(["org-brand", "org-comm"]);
  });

  it("reports NONE for an unknown name — never a silent no-op", async () => {
    membershipFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await resolveTargetCreator(actorWith([BRAND_ORG]), "nobody")).kind).toBe(
      "none",
    );
  });

  it("reports NONE for an empty value, without touching the DB", async () => {
    expect((await resolveTargetCreator(actorWith([BRAND_ORG]), "   ")).kind).toBe(
      "none",
    );
    expect(membershipFindMany).not.toHaveBeenCalled();
    expect(membershipFindUnique).not.toHaveBeenCalled();
  });

  it("reports no-orgs when the caller has lost every seat", async () => {
    expect((await resolveTargetCreator(actorWith([]), "sam")).kind).toBe("no-orgs");
    expect(membershipFindMany).not.toHaveBeenCalled();
  });

  it("never returns a target whose org is outside the actor's list", async () => {
    // Defence in depth: even if the DB handed back a foreign row, the projector
    // drops it rather than emitting a target the caller may not write to.
    membershipFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([membershipRow("org-elsewhere", "cre-x", "Mole")]);
    const r = await resolveTargetCreator(actorWith([BRAND_ORG]), "mole");
    expect(r.kind).toBe("none");
  });
});

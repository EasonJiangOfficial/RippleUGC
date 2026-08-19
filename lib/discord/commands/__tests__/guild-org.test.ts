/**
 * lib/discord/commands/guild-org — resolving the ORG from a Discord guild, and
 * the STAFF-ROLE allowlist that stops that being a privilege escalation.
 *
 * This is the security boundary of the 2026-08-09 change that stopped REQUIRING
 * a personal `User.discordUserId` link, so the tests here are written as attacks
 * rather than as happy paths:
 *
 *   · a STUDENT in the guild (guild membership, no staff role) must be refused —
 *     the per-creator channels exist precisely so students are in these servers,
 *     and "anyone who can type here" would let one student write private notes
 *     about another;
 *   · an UNCONFIGURED allowlist must FAIL CLOSED, never open;
 *   · a forged/garbage `member.roles` must read as NO roles, not as a truthy
 *     list;
 *   · the org must come from the DATABASE (Campaign.userId), never from
 *     anything on the interaction;
 *   · an ambiguous guild (two orgs) must refuse rather than pick.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { campaignMessaging: { findMany: (...a: unknown[]) => findMany(...a) } },
}));

import {
  STAFF_ROLE_ENV,
  callerRoleIds,
  checkStaffRole,
  resolveOrgFromGuild,
  staffRoleAllowlist,
} from "../guild-org";

const STAFF = "111111111111111111";
const OTHER_STAFF = "222222222222222222";
const STUDENT_ROLE = "999999999999999999";

const ORIGINAL = process.env[STAFF_ROLE_ENV];
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env[STAFF_ROLE_ENV];
  else process.env[STAFF_ROLE_ENV] = ORIGINAL;
});

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([]);
  delete process.env[STAFF_ROLE_ENV];
});

describe("staffRoleAllowlist — the configured credential", () => {
  it("is EMPTY when unset, which every caller must read as 'refuse'", () => {
    expect(staffRoleAllowlist()).toEqual([]);
  });

  it("is empty for a blank or whitespace-only value", () => {
    process.env[STAFF_ROLE_ENV] = "   ";
    expect(staffRoleAllowlist()).toEqual([]);
  });

  it("splits on commas, spaces and newlines (a value pasted out of Discord)", () => {
    process.env[STAFF_ROLE_ENV] = ` ${STAFF}, ${OTHER_STAFF}\n${STUDENT_ROLE} `;
    expect(staffRoleAllowlist()).toEqual([STAFF, OTHER_STAFF, STUDENT_ROLE]);
  });

  it("de-duplicates", () => {
    process.env[STAFF_ROLE_ENV] = `${STAFF},${STAFF}`;
    expect(staffRoleAllowlist()).toEqual([STAFF]);
  });

  it("*** drops anything that is not a snowflake — a role NAME is not a role ***", () => {
    // "Staff" looks configured but can never match a role id, so the allowlist
    // would silently be a list that admits nobody while appearing set.
    process.env[STAFF_ROLE_ENV] = `Staff, @Coaches, 123, ${STAFF}`;
    expect(staffRoleAllowlist()).toEqual([STAFF]);
  });

  it("is read at CALL time, so a changed env applies without a rebuild", () => {
    expect(staffRoleAllowlist()).toEqual([]);
    process.env[STAFF_ROLE_ENV] = STAFF;
    expect(staffRoleAllowlist()).toEqual([STAFF]);
  });
});

describe("callerRoleIds — untrusted JSON", () => {
  it("reads a guild member's roles", () => {
    expect(callerRoleIds({ member: { roles: [STAFF, STUDENT_ROLE] } })).toEqual([
      STAFF,
      STUDENT_ROLE,
    ]);
  });

  it("is EMPTY for a DM (Discord omits `member` entirely)", () => {
    expect(callerRoleIds({})).toEqual([]);
  });

  it.each([
    ["a string", "admin"],
    ["an object", { admin: true }],
    ["a number", 7],
    ["null", null],
    ["a truthy non-array", { length: 3 }],
  ])("reads %s as NO roles rather than throwing or trusting it", (_label, roles) => {
    expect(callerRoleIds({ member: { roles } })).toEqual([]);
  });

  it("discards non-string entries inside a real array", () => {
    expect(
      callerRoleIds({ member: { roles: [STAFF, 42, null, "", { x: 1 }] } }),
    ).toEqual([STAFF]);
  });
});

describe("*** checkStaffRole — the whole authorisation decision ***", () => {
  it("*** FAILS CLOSED when nothing is configured, even for a role holder ***", () => {
    // The single most important assertion in this file. An unfinished
    // deployment must not become "everyone in the server is staff".
    expect(checkStaffRole({ member: { roles: [STAFF] } })).toEqual({
      kind: "unconfigured",
    });
  });

  it("*** REFUSES a student who is merely IN the guild ***", () => {
    process.env[STAFF_ROLE_ENV] = STAFF;
    expect(checkStaffRole({ member: { roles: [STUDENT_ROLE] } })).toEqual({
      kind: "not-staff",
    });
  });

  it("*** refuses a caller with NO roles at all ***", () => {
    process.env[STAFF_ROLE_ENV] = STAFF;
    expect(checkStaffRole({ member: { roles: [] } })).toEqual({
      kind: "not-staff",
    });
    expect(checkStaffRole({})).toEqual({ kind: "not-staff" });
  });

  it("allows a caller holding the staff role", () => {
    process.env[STAFF_ROLE_ENV] = STAFF;
    expect(checkStaffRole({ member: { roles: [STUDENT_ROLE, STAFF] } })).toEqual(
      { kind: "ok" },
    );
  });

  it("allows a caller holding ANY of several configured roles", () => {
    process.env[STAFF_ROLE_ENV] = `${STAFF},${OTHER_STAFF}`;
    expect(checkStaffRole({ member: { roles: [OTHER_STAFF] } })).toEqual({
      kind: "ok",
    });
  });

  it("*** a forged non-array roles value cannot pass, whatever is configured ***", () => {
    process.env[STAFF_ROLE_ENV] = STAFF;
    expect(checkStaffRole({ member: { roles: STAFF } })).toEqual({
      kind: "not-staff",
    });
    expect(checkStaffRole({ member: { roles: { 0: STAFF } } })).toEqual({
      kind: "not-staff",
    });
  });

  it("has exactly three outcomes — there is no 'allow because unconfigured'", () => {
    const outcomes = new Set<string>();
    for (const env of [undefined, STAFF]) {
      if (env === undefined) delete process.env[STAFF_ROLE_ENV];
      else process.env[STAFF_ROLE_ENV] = env;
      for (const roles of [[], [STAFF], [STUDENT_ROLE]]) {
        outcomes.add(checkStaffRole({ member: { roles } }).kind);
      }
    }
    expect([...outcomes].sort()).toEqual(["not-staff", "ok", "unconfigured"]);
  });
});

describe("resolveOrgFromGuild", () => {
  const brandRow = {
    campaign: {
      user: { id: "org-1", name: null, brandName: "Acme", orgType: null },
    },
  };

  it("returns null for a DM (no guild id), without touching the DB", async () => {
    expect(await resolveOrgFromGuild(undefined)).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("resolves the org through campaign.userId", async () => {
    findMany.mockResolvedValue([brandRow]);
    const res = await resolveOrgFromGuild("guild-1");
    expect(res).toEqual({
      org: { orgId: "org-1", orgName: "Acme", orgKind: "brand" },
      ownerUserId: "org-1",
    });
  });

  it("*** the org id comes from the DATABASE, never from the guild id ***", async () => {
    findMany.mockResolvedValue([brandRow]);
    const res = await resolveOrgFromGuild("guild-1");
    expect(res!.org.orgId).toBe("org-1");
    expect(res!.org.orgId).not.toBe("guild-1");
    expect(res!.ownerUserId).not.toBe("guild-1");
  });

  it("binds the query to the guild AND to platform DISCORD", async () => {
    await resolveOrgFromGuild("guild-1");
    expect(findMany.mock.calls[0][0].where).toEqual({
      guildId: "guild-1",
      platform: "DISCORD",
    });
  });

  it("labels a COMMUNITY org as community", async () => {
    findMany.mockResolvedValue([
      {
        campaign: {
          user: { id: "org-c", name: "Skool", brandName: null, orgType: "COMMUNITY" },
        },
      },
    ]);
    const res = await resolveOrgFromGuild("guild-1");
    expect(res!.org.orgKind).toBe("community");
    expect(res!.org.orgName).toBe("Skool");
  });

  it("never renders a blank org name", async () => {
    findMany.mockResolvedValue([
      { campaign: { user: { id: "org-x", name: "  ", brandName: "  ", orgType: null } } },
    ]);
    expect((await resolveOrgFromGuild("guild-1"))!.org.orgName).toBe("your org");
  });

  it("returns null for an UNCONNECTED guild", async () => {
    findMany.mockResolvedValue([]);
    expect(await resolveOrgFromGuild("guild-1")).toBeNull();
  });

  it("collapses SEVERAL campaigns of the SAME org to one answer", async () => {
    findMany.mockResolvedValue([brandRow, brandRow]);
    expect((await resolveOrgFromGuild("guild-1"))!.org.orgId).toBe("org-1");
  });

  it("*** REFUSES a guild that maps to TWO orgs rather than picking one ***", async () => {
    findMany.mockResolvedValue([
      brandRow,
      {
        campaign: {
          user: { id: "org-2", name: null, brandName: "Other", orgType: null },
        },
      },
    ]);
    expect(await resolveOrgFromGuild("guild-1")).toBeNull();
  });

  it("survives a row whose campaign or user did not join", async () => {
    findMany.mockResolvedValue([{ campaign: null }, brandRow]);
    expect((await resolveOrgFromGuild("guild-1"))!.org.orgId).toBe("org-1");
  });

  it("bounds the read — an unbounded findMany inside a 3s budget is a hazard", async () => {
    await resolveOrgFromGuild("guild-1");
    expect(findMany.mock.calls[0][0].take).toBeLessThanOrEqual(10);
  });
});

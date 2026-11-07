import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
  findOrg: vi.fn(),
  resolveDiscordActor: vi.fn(),
  resolveTargetCreator: vi.fn(),
  resolveCreatorFromChannel: vi.fn(),
  resolveOrgFromGuild: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    weeklyGoal: { findFirst: mocks.findFirst, create: mocks.create },
    user: { findUnique: mocks.findOrg },
  },
}));
vi.mock("../roster", async (importOriginal) => ({
  ...await importOriginal<typeof import("../roster")>(),
  resolveDiscordActor: mocks.resolveDiscordActor,
  resolveTargetCreator: mocks.resolveTargetCreator,
}));
vi.mock("../channel-map", () => ({ resolveCreatorFromChannel: mocks.resolveCreatorFromChannel }));
vi.mock("../guild-org", async (importOriginal) => ({
  ...await importOriginal<typeof import("../guild-org")>(),
  resolveOrgFromGuild: mocks.resolveOrgFromGuild,
}));

import { handleDiscordCommand } from "../handle";
import { STAFF_ROLE_ENV } from "../guild-org";
import { DISCORD_FLAG_EPHEMERAL, DISCORD_RESPONSE_MESSAGE } from "@/lib/messaging/discord";
import type { InteractionResponse } from "../interaction";

const NOW = new Date("2026-11-11T15:00:00.000Z");
const ORG = { orgId: "org1", orgName: "Coaching", orgKind: "community" as const };
const ACTOR = { userId: "coach", userName: "Coach", orgs: [ORG] };
const TARGET = { membershipId: "membership1", creatorId: "sam", creatorName: "Sam", org: ORG };
const STAFF_ROLE = "111111111111111111";

function command(options: Record<string, unknown> = { goal: "Post 3 videos a day", deadline: "2026-11-20", creator: "org1:sam" }) {
  return {
    type: 2,
    data: { name: "goal", options: Object.entries(options).map(([name, value]) => ({ name, value, type: 3 })) },
    member: { user: { id: "123456789012345678" }, roles: [] as string[] },
    channel_id: "channel1",
    guild_id: "guild1",
  };
}

function content(reply: InteractionResponse): string {
  expect(reply.type).toBe(DISCORD_RESPONSE_MESSAGE);
  expect(reply.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
  expect(reply.data?.allowed_mentions).toEqual({ parse: [] });
  return reply.data?.content as string;
}

function expectNoWrite() {
  expect(mocks.findFirst).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv(STAFF_ROLE_ENV, "");
  mocks.resolveDiscordActor.mockResolvedValue(ACTOR);
  mocks.resolveOrgFromGuild.mockResolvedValue(null);
  mocks.resolveTargetCreator.mockResolvedValue({ kind: "ok", target: TARGET });
  mocks.resolveCreatorFromChannel.mockResolvedValue({ kind: "none" });
  mocks.findOrg.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true, showMemberDashboardTodos: true });
  mocks.findFirst.mockResolvedValue(null);
  // Exercise the real assignment helper through its Prisma write, not a mock
  // of createAssignedWeeklyGoal: dates, tenancy and the reply must agree.
  mocks.create.mockImplementation(async ({ data }) => ({ id: "goal1", completedAt: null, ...data }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("/goal assignments", () => {
  it("writes one assigned goal and confirms the student-visible title and UTC deadline ephemerally", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    const reply = await handleDiscordCommand(command());
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: {
      brandId: "org1", creatorId: "sam", title: "Post 3 videos a day", description: null,
      weekStartDate: new Date("2026-11-09T00:00:00.000Z"),
      dueDate: new Date("2026-11-20T00:00:00.000Z"), sortOrder: 0,
    } }));
    expect(content(reply)).toBe("Goal set for **Sam**: “Post 3 videos a day”. Deadline **Fri, Nov 20**.\nSam sees it in their weekly goals on Ripple. If goal pings are on in your Discord alert settings, their channel gets one within a few minutes, halfway through, and the day before.");
    expect(mocks.resolveTargetCreator).toHaveBeenCalledWith(ACTOR, "org1:sam");
    expect(mocks.resolveCreatorFromChannel).not.toHaveBeenCalled();
    expect(mocks.findOrg).toHaveBeenCalledWith({ where: { id: "org1" }, select: { todosAndWeeklyGoalsEnabled: true } });
    expect(mocks.findOrg).toHaveBeenCalledWith({ where: { id: "org1" }, select: { showMemberDashboardTodos: true } });
    expect(mocks.findOrg).toHaveBeenCalledTimes(2);
  });

  it("still writes when student dashboard goals are hidden and names the Settings toggle", async () => {
    mocks.findOrg.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true, showMemberDashboardTodos: false });
    const reply = await handleDiscordCommand(command());
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ brandId: "org1", creatorId: "sam", title: "Post 3 videos a day" });
    expect(content(reply)).toBe('Goal set for **Sam**: “Post 3 videos a day”. Deadline **Fri, Nov 20**.\nStudents can\'t see weekly goals right now: "Show to-dos & weekly goals on team member dashboards" is off in Settings. If goal pings are on in your Discord alert settings, their channel gets one within a few minutes, halfway through, and the day before.');
    expect(mocks.findOrg).toHaveBeenCalledWith({ where: { id: "org1" }, select: { showMemberDashboardTodos: true } });
  });

  it.each([
    ["today", "2026-11-08T10:00:00Z", "today", "within a few minutes."],
    ["tomorrow after 14:00 UTC", "2026-11-11T15:00:00Z", "tomorrow", "within a few minutes."],
    ["tomorrow before 14:00 UTC", "2026-11-11T10:00:00Z", "tomorrow", "within a few minutes and the day before."],
    ["tomorrow at 13:58 UTC", "2026-11-11T13:58:00Z", "tomorrow", "within a few minutes."],
    ["tomorrow at 12:00 UTC", "2026-11-11T12:00:00Z", "tomorrow", "within a few minutes and the day before."],
    ["two days out", "2026-11-11T15:00:00Z", "2026-11-13", "within a few minutes and the day before."],
    ["nine days out", "2026-11-11T15:00:00Z", "2026-11-20", "within a few minutes, halfway through, and the day before."],
  ])("promises only the pings a %s deadline gets", async (_label, now, deadline, schedule) => {
    vi.setSystemTime(new Date(now));
    const reply = await handleDiscordCommand(command({ goal: "Post 3 videos a day", deadline, creator: "org1:sam" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(content(reply)).toContain(`If goal pings are on in your Discord alert settings, their channel gets one ${schedule}`);
  });

  it("writes a BRAND org's id as brandId", async () => {
    const org = { orgId: "brand1", orgName: "Brand", orgKind: "brand" as const };
    const actor = { ...ACTOR, orgs: [org] };
    mocks.resolveDiscordActor.mockResolvedValue(actor);
    mocks.resolveTargetCreator.mockResolvedValue({ kind: "ok", target: { ...TARGET, org } });
    const reply = await handleDiscordCommand(command({ goal: "Ship", creator: "brand1:sam" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ brandId: "brand1", creatorId: "sam" });
    expect(mocks.findOrg).toHaveBeenCalledWith({ where: { id: "brand1" }, select: { showMemberDashboardTodos: true } });
    expect(content(reply)).toContain("Goal set for **Sam**");
  });

  it("stores mention text while suppressing all Discord mention parsing", async () => {
    const goal = "Ship @everyone <@&123>";
    const reply = await handleDiscordCommand(command({ goal, creator: "Sam" }));
    expect(mocks.create.mock.calls[0][0].data.title).toBe(goal);
    expect(content(reply)).toContain(goal);
    expect(reply.data?.allowed_mentions).toEqual({ parse: [] });
  });

  it("defaults to this week's Sunday, matching the website", async () => {
    const reply = await handleDiscordCommand(command({ goal: "Ship", creator: "Sam" }));
    expect(mocks.create.mock.calls[0][0].data.dueDate).toEqual(new Date("2026-11-15T00:00Z"));
    expect(content(reply)).toContain("Deadline **Sun, Nov 15**");
  });

  it("keeps Sunday's default deadline in the ending UTC week at its last millisecond", async () => {
    vi.setSystemTime(new Date("2026-11-08T23:59:59.999Z"));
    const reply = await handleDiscordCommand(command({ goal: "Ship", creator: "Sam" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      weekStartDate: new Date("2026-11-02T00:00Z"),
      dueDate: new Date("2026-11-08T00:00Z"),
    });
    expect(content(reply)).toContain("Deadline **Sun, Nov 8**");
  });

  it("allows today at the first instant of Monday's UTC week", async () => {
    vi.setSystemTime(new Date("2026-11-09T00:00Z"));
    const reply = await handleDiscordCommand(command({ goal: "Ship", deadline: "today", creator: "Sam" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      weekStartDate: new Date("2026-11-09T00:00Z"),
      dueDate: new Date("2026-11-09T00:00Z"),
    });
    expect(content(reply)).toContain("Deadline **Mon, Nov 9**");
  });

  it("accepts an exact deadline exactly 730 UTC calendar days out", async () => {
    const reply = await handleDiscordCommand(command({ goal: "Ship", deadline: "2028-11-10", creator: "Sam" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data.dueDate).toEqual(new Date("2028-11-10T00:00Z"));
    expect(content(reply)).toContain("Deadline **Fri, Nov 10**");
  });

  it.each([
    ["today", "2026-11-11"],
    ["tomorrow", "2026-11-12"],
    ["friday", "2026-11-13"],
    ["3d", "2026-11-14"],
    ["2w", "2026-11-25"],
  ])("parses deadline %s as a UTC calendar date", async (deadline, date) => {
    await handleDiscordCommand(command({ goal: "Ship", deadline, creator: "Sam" }));
    expect(mocks.create.mock.calls[0][0].data.dueDate).toEqual(new Date(`${date}T00:00Z`));
  });

  it("trims the title and accepts exactly 200 characters", async () => {
    await handleDiscordCommand(command({ goal: `  ${"x".repeat(200)}  `, creator: "Sam" }));
    expect(mocks.create.mock.calls[0][0].data.title).toBe("x".repeat(200));
  });

  it("names the channel-inferred student and the org on a multi-org account", async () => {
    mocks.resolveDiscordActor.mockResolvedValue({ ...ACTOR, orgs: [ORG, { ...ORG, orgId: "org2" }] });
    mocks.resolveCreatorFromChannel.mockResolvedValue({ kind: "ok", target: TARGET });
    const reply = await handleDiscordCommand(command({ goal: "Ship" }));
    expect(content(reply)).toContain("**Sam** in Coaching _(from this channel)_");
    expect(mocks.create.mock.calls[0][0].data.creatorId).toBe("sam");
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
  });

  it("allows guild staff without a linked account and explains the attribution", async () => {
    mocks.resolveDiscordActor.mockResolvedValue(null);
    mocks.resolveOrgFromGuild.mockResolvedValue({ org: ORG, ownerUserId: "org1" });
    vi.stubEnv(STAFF_ROLE_ENV, STAFF_ROLE);
    const input = command();
    input.member.roles = [STAFF_ROLE];
    const reply = await handleDiscordCommand(input);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(content(reply)).toContain("Recorded as **Coaching**");
  });
});

describe("/goal refusals never write", () => {
  it.each([
    [undefined, /can't be empty/i],
    ["   ", /can't be empty/i],
    ["x".repeat(201), /200 characters/i],
  ])("rejects an invalid title before resolving the subject (%s)", async (goal, reason) => {
    const reply = await handleDiscordCommand(command({ goal, creator: "Sam" }));
    expect(content(reply)).toMatch(reason);
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
    expect(mocks.resolveCreatorFromChannel).not.toHaveBeenCalled();
    expect(mocks.findOrg).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    ["2026-11-01", /before today.*UTC/i],
    ["banana", /couldn't read.*banana/i],
    ["2026-02-30", /isn't a real date/i],
    ["2028-11-11", /That's more than 730 days out/],
    ["9999-12-31", /That's more than 730 days out/],
    ["  ", /couldn't read that date/i],
    [42, /couldn't read that date/i],
  ])("rejects deadline %s before resolving the subject", async (deadline, reason) => {
    const reply = await handleDiscordCommand(command({ goal: "Ship", deadline, creator: "Sam" }));
    expect(content(reply)).toMatch(reason);
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
    expect(mocks.resolveCreatorFromChannel).not.toHaveBeenCalled();
    expect(mocks.findOrg).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("refuses the previous Sunday at Monday UTC midnight without writing", async () => {
    vi.setSystemTime(new Date("2026-11-09T00:00Z"));
    const reply = await handleDiscordCommand(command({ goal: "Ship", deadline: "2026-11-08", creator: "Sam" }));
    expect(content(reply)).toMatch(/before today.*UTC/i);
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
    expect(mocks.findOrg).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("refuses a disabled org after resolving the subject and points to Settings → Features", async () => {
    mocks.findOrg.mockResolvedValue({ todosAndWeeklyGoalsEnabled: false });
    const reply = await handleDiscordCommand(command());
    expect(content(reply)).toContain("Turn it on in Settings → Features");
    expect(content(reply)).toContain("haven't saved anything");
    expect(mocks.resolveTargetCreator).toHaveBeenCalledTimes(1);
    expectNoWrite();
  });

  it.each([
    [{ kind: "none" }, /No one on your roster/i],
    [{ kind: "no-orgs" }, /isn't an owner or manager/i],
    [{ kind: "ambiguous", candidates: [TARGET, { ...TARGET, creatorId: "sam2", creatorName: "Sam Jones" }] }, /matches 2 people/i],
  ])("preserves explicit subject refusal %j", async (result, reason) => {
    mocks.resolveTargetCreator.mockResolvedValue(result);
    const reply = await handleDiscordCommand(command());
    expect(content(reply)).toMatch(reason);
    expect(mocks.findOrg).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([
    [{ kind: "none" }, /isn't linked to anyone/i],
    [{ kind: "ambiguous", candidates: [TARGET, { ...TARGET, creatorId: "sam2", creatorName: "Sam Jones" }] }, /linked to 2 people/i],
  ])("preserves channel subject refusal %j", async (result, reason) => {
    mocks.resolveCreatorFromChannel.mockResolvedValue(result);
    const reply = await handleDiscordCommand(command({ goal: "Ship" }));
    expect(content(reply)).toMatch(reason);
    expect(mocks.findOrg).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("refuses an unlinked account outside a connected guild", async () => {
    mocks.resolveDiscordActor.mockResolvedValue(null);
    expect(content(await handleDiscordCommand(command()))).toMatch(/Link this Discord account/i);
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each(["", STAFF_ROLE])("refuses guild callers without staff authority (allowlist %s)", async (allowlist) => {
    mocks.resolveDiscordActor.mockResolvedValue(null);
    mocks.resolveOrgFromGuild.mockResolvedValue({ org: ORG, ownerUserId: "org1" });
    vi.stubEnv(STAFF_ROLE_ENV, allowlist);
    expect(content(await handleDiscordCommand(command()))).toMatch(/staff/i);
    expect(mocks.resolveTargetCreator).not.toHaveBeenCalled();
    expectNoWrite();
  });
});

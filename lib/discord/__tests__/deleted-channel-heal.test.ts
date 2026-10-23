/**
 * A CHANNEL DELETED IN DISCORD MUST NOT DENY SOMEBODY THEIR CHANNELS FOREVER.
 *
 * Reproduced live on 2026-08-29: the owner deleted both of their private
 * channels in Discord. `DiscordMemberProvision` still held both ids, so
 * `isProvisionComplete` said "already", `provisionMemberChannels` created
 * nothing, and every future tick would do the same. Permanent.
 *
 * The fix reads the guild channel listing the sweep ALREADY fetches once per
 * tick (`capacity.channelIds`) — no extra Discord call, no per-member probe.
 *
 * ⚠️ THE DANGEROUS HALF IS THE OTHER DIRECTION. `GET /guilds/{id}/channels`
 * returns only what the BOT can see: a category it has no VIEW_CHANNEL on
 * (real: `Ripple-Creator-support-2`, 403) hides every channel under it while
 * they are all alive. Nulling those would re-create a duplicate for everybody
 * in that category at once. So the last two tests here are the guards, not the
 * feature: no listing => no change, invisible category => no change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

interface Row {
  id: string;
  guildId: string;
  discordUserId: string;
  userId: string | null;
  supportChannelId: string | null;
  editingChannelId: string | null;
  provisionedAt: Date | null;
  failedAttempts: number;
  lastError: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  leftAt: Date | null;
}

const store = vi.hoisted(() => ({ rows: [] as unknown[], seq: 0 }));

const { prismaMock, restMock } = vi.hoisted(() => {
  const key = (g: string, d: string) => `${g}::${d}`;
  return {
    prismaMock: {
      discordMemberProvision: {
        upsert: vi.fn(async ({ where, create, update }: never) => {
          const w = (where as { guildId_discordUserId: { guildId: string; discordUserId: string } })
            .guildId_discordUserId;
          const rows = store.rows as Row[];
          const found = rows.find(
            (r) => key(r.guildId, r.discordUserId) === key(w.guildId, w.discordUserId),
          );
          if (found) {
            Object.assign(found, update);
            return { ...found };
          }
          const row = {
            id: `row-${++store.seq}`,
            guildId: w.guildId,
            discordUserId: w.discordUserId,
            userId: null,
            supportChannelId: null,
            editingChannelId: null,
            provisionedAt: null,
            failedAttempts: 0,
            lastError: null,
            firstSeenAt: new Date(0),
            lastSeenAt: new Date(0),
            leftAt: null,
            ...(create as object),
          } as Row;
          rows.push(row);
          return { ...row };
        }),
        update: vi.fn(async ({ where, data }: never) => {
          const row = (store.rows as Row[]).find((r) => r.id === (where as { id: string }).id);
          if (!row) throw new Error("row not found");
          for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
            if (v && typeof v === "object" && "increment" in (v as object)) {
              (row as unknown as Record<string, number>)[k] =
                ((row as unknown as Record<string, number>)[k] ?? 0) +
                (v as { increment: number }).increment;
            } else {
              (row as unknown as Record<string, unknown>)[k] = v;
            }
          }
          return { ...row };
        }),
        count: vi.fn(async () => 0),
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      brandTeamMember: { findMany: vi.fn(async () => []) },
      editorProfile: { findFirst: vi.fn(async () => null) },
      user: {
        findUnique: vi.fn(async () => null),
        findMany: vi.fn(async ({ where }: { where: { discordUserId: { in: string[] } } }) =>
          where.discordUserId.in.map((discordUserId) => ({
            id: discordUserId, discordUserId, role: "CREATOR", isCreatorEnabled: false, plan: "PRO", trialEndsAt: null,
            stripeSubscriptionId: "sub_paid", stripePriceId: "price_1U4ZLzFDeEerKtlLd6oFkqIb", trialDecisionMade: true,
            creatorTrialGrantedAt: null, scheduledPosts: [], planExpiresAt: null, isCoachingAccount: false,
          }))),
      },
    },
    restMock: {
      listGuildMembers: vi.fn(),
      listGuildChannels: vi.fn(),
      fetchChannel: vi.fn(),
      updateChannelPurpose: vi.fn(),
      createGuildChannel: vi.fn(),
      postChannelMessage: vi.fn(),
      addGuildMemberRole: vi.fn(),
      removeGuildMemberRole: vi.fn(),
      replaceChannelOverwrites: vi.fn(),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  listGuildMembers: restMock.listGuildMembers,
  listGuildChannels: restMock.listGuildChannels,
  fetchChannel: restMock.fetchChannel,
  updateChannelPurpose: restMock.updateChannelPurpose,
  createGuildChannel: restMock.createGuildChannel,
  postChannelMessage: restMock.postChannelMessage,
  addGuildMemberRole: restMock.addGuildMemberRole,
  removeGuildMemberRole: restMock.removeGuildMemberRole,
  replaceChannelOverwrites: restMock.replaceChannelOverwrites,
}));

const cronLock = vi.hoisted(() => ({ deadline: 0 }));
vi.mock("@/lib/cron-lock", () => ({
  getRetryDeadline: vi.fn(async () => cronLock.deadline),
  setRetryDeadline: vi.fn(async (_n: string, until: number) => {
    cronLock.deadline = until;
  }),
}));

import { provisionMemberChannels } from "../provisioning";
import { getDiscordProvisioningConfig } from "../community-config";
import { buildChannelCapacity } from "../capacity";

const GUILD = "111111111111111111";
const ALICE = "222222222222222222";
const BOB = "777777777777777777";
const STAFF = "333333333333333333";
const SUPPORT_1 = "888888888888888888";
const SUPPORT_2 = "888888888888888882";
const EDITING_1 = "999999999999999999";
const NOW = new Date("2026-08-28T09:00:00.000Z");

function member(id: string, name = "Alex") {
  return { user: { id, username: name }, roles: [] as string[] };
}
function configured() {
  const cfg = getDiscordProvisioningConfig();
  if (!cfg.configured) throw new Error(`expected configured: ${cfg.missing.join(",")}`);
  return cfg.value;
}
let savedEnv: Record<string, string | undefined>;
let channelSeq = 0;

const ENV_KEYS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2",
  "DISCORD_EDITOR_CATEGORY_ID",
  "DISCORD_EDITOR_ROLE_ID",
  "DISCORD_CREATOR_ROLE_ID",
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.brandTeamMember.findMany.mockResolvedValue([]);
  prismaMock.editorProfile.findFirst.mockResolvedValue(null);
  restMock.fetchChannel.mockResolvedValue({ok:false,failure:{kind:"not_found",message:"deleted"}});
  restMock.updateChannelPurpose.mockResolvedValue({ok:true,value:null});
  store.rows = [];
  store.seq = 0;
  channelSeq = 0;
  cronLock.deadline = 0;
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.DISCORD_BOT_TOKEN = "bot-tok";
  process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = STAFF;
  process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = SUPPORT_1;
  process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID = EDITING_1;

  restMock.createGuildChannel.mockImplementation(async () => ({
    ok: true,
    value: { id: `chan-${++channelSeq}` },
  }));
  restMock.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "m1" } });
  restMock.addGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.removeGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.replaceChannelOverwrites.mockResolvedValue({ ok: true, value: null });
  restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
  restMock.listGuildChannels.mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** The category a create call was told to use. */
function parentOf(callIndex: number): string | null | undefined {
  return restMock.createGuildChannel.mock.calls[callIndex]?.[2]?.parent_id;
}


/** The guild listing as Discord returns it: categories are channels too. */
function listing(...channels: { id: string; type?: number; parent_id?: string }[]) {
  return channels.map((c) => ({ type: 0, ...c }));
}
/** The two configured categories, visible to the bot. */
const CATEGORIES = [
  { id: SUPPORT_1, type: 4 },
  { id: EDITING_1, type: 4 },
];
/** Seed one already-provisioned row for `id`. */
function provisioned(id: string, support: string | null, editing: string | null) {
  (store.rows as Row[]).push({
    id: `row-seed-${id}`,
    guildId: GUILD,
    discordUserId: id,
    userId: null,
    supportChannelId: support,
    editingChannelId: editing,
    provisionedAt: new Date("2026-08-01T00:00:00.000Z"),
    failedAttempts: 0,
    lastError: null,
    firstSeenAt: new Date(0),
    lastSeenAt: new Date(0),
    leftAt: null,
  });
  return (store.rows as Row[])[0]!;
}
const editors = () => { prismaMock.brandTeamMember.findMany.mockResolvedValue([{user:{id:"ed_1",discordUserId:BOB}}] as never); return new Map([[BOB, "ed_1"]]); };

describe("a recorded channel that no longer exists is re-created", () => {
  it("clears the support column and creates a new support channel", async () => {
    const row = provisioned(ALICE, "dead-support", "live-editing");
    const capacity = buildChannelCapacity(
      listing(...CATEGORIES, { id: "live-editing", parent_id: EDITING_1 }),
    );

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      capacity,
    );

    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(parentOf(0)).toBe(SUPPORT_1);
    // The dead id is gone from the database, not merely ignored in memory.
    expect(row.supportChannelId).not.toBe("dead-support");
    expect(row.supportChannelId).toBe("chan-1");
    expect(row.editingChannelId).toBe("live-editing");
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("clears the editing column and creates a new editing channel", async () => {
    const row = provisioned(ALICE, "live-support", "dead-editing");
    const capacity = buildChannelCapacity(
      listing(...CATEGORIES, { id: "live-support", parent_id: SUPPORT_1 }),
    );

    const out = await provisionMemberChannels(
      configured(), member(ALICE), NOW, new Map(), 2, capacity,
    );

    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(parentOf(0)).toBe(EDITING_1);
    expect(row.supportChannelId).toBe("live-support");
    expect(row.editingChannelId).toBe("chan-1");
  });

  it("repairs an applicant's entitled editing room without replacing their historical support room", async () => {
    prismaMock.editorProfile.findFirst.mockResolvedValue({ id: "application" } as never);
    const row = provisioned(ALICE, "old-support", "dead-editing");
    const capacity = buildChannelCapacity(listing(...CATEGORIES));
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, capacity);
    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(parentOf(0)).toBe(EDITING_1);
    expect(row.supportChannelId).toBe("old-support");
    expect(row.editingChannelId).toBe("chan-1");
  });

  it("heals BOTH columns when both channels were deleted", async () => {
    const row = provisioned(ALICE, "dead-support", "dead-editing");
    const capacity = buildChannelCapacity(listing(...CATEGORIES));

    const out = await provisionMemberChannels(
      configured(), member(ALICE), NOW, new Map(), 2, capacity,
    );

    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
    expect(parentOf(0)).toBe(SUPPORT_1);
    expect(parentOf(1)).toBe(EDITING_1);
    expect(row.supportChannelId).toBe("chan-1");
    expect(row.editingChannelId).toBe("chan-2");
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("heals a RIPPLE EDITOR, who is owed the editing channel only", async () => {
    process.env.DISCORD_EDITOR_CATEGORY_ID = SUPPORT_2;
    const row = provisioned(BOB, null, "dead-editing");
    const capacity = buildChannelCapacity(
      listing(...CATEGORIES, { id: SUPPORT_2, type: 4 }),
    );

    const out = await provisionMemberChannels(
      configured(), member(BOB), NOW, editors(), 2, capacity,
    );

    expect(out.status).toBe("created");
    // ONE channel, in the EDITOR category — not a support channel as well.
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(parentOf(0)).toBe(SUPPORT_2);
    expect(row.editingChannelId).toBe("chan-1");
    expect(row.supportChannelId).toBeNull();
  });
});

describe("the common path does not regress, and neither guard is optional", () => {
  it("channels that ARE in the listing stay 'already', with no write and no create", async () => {
    const row = provisioned(ALICE, "live-support", "live-editing");
    const before = row.provisionedAt;
    const capacity = buildChannelCapacity(
      listing(
        ...CATEGORIES,
        { id: "live-support", parent_id: SUPPORT_1 },
        { id: "live-editing", parent_id: EDITING_1 },
      ),
    );

    const out = await provisionMemberChannels(
      configured(), member(ALICE), NOW, new Map(), 2, capacity,
    );

    expect(out.status).toBe("already");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(prismaMock.discordMemberProvision.update).not.toHaveBeenCalled();
    expect(row.supportChannelId).toBe("live-support");
    expect(row.editingChannelId).toBe("live-editing");
    expect(row.provisionedAt).toBe(before);
  });

  it("NO LISTING (capacity null) clears nothing — a Discord outage is not a delete", async () => {
    const row = provisioned(ALICE, "dead-support", "dead-editing");

    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);

    expect(out.status).toBe("already");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(prismaMock.discordMemberProvision.update).not.toHaveBeenCalled();
    expect(row.supportChannelId).toBe("dead-support");
    expect(row.editingChannelId).toBe("dead-editing");
  });

  it("a category the BOT CANNOT SEE clears nothing — invisible is not deleted", async () => {
    // The support category is absent from the listing: the bot has no
    // VIEW_CHANNEL on it, so every channel inside it is invisible and alive.
    const row = provisioned(ALICE, "invisible-support", "live-editing");
    const capacity = buildChannelCapacity(
      listing(
        { id: EDITING_1, type: 4 },
        { id: "live-editing", parent_id: EDITING_1 },
      ),
    );

    const out = await provisionMemberChannels(
      configured(), member(ALICE), NOW, new Map(), 2, capacity,
    );

    expect(out.status).toBe("already");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(row.supportChannelId).toBe("invisible-support");
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));

vi.mock("@/lib/discord/create-owned-channel", () => ({ createOwnedChannel: async (config: {botToken:string;guildId:string}, _id:string, rowId:string, field:string, _editor:boolean, payload:unknown) => {
  const rest = await import("@/lib/discord/rest"); const {prisma} = await import("@/lib/prisma");
  const result = await rest.createGuildChannel(config.botToken, config.guildId, payload as never);
  if(result.ok) await prisma.discordMemberProvision.update({where:{id:rowId},data:{[field]:result.value.id}});
  return result;
} }));

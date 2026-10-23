/**
 * THE DISCORD CHANNEL CEILING — overflow categories, and the members it
 * stranded.
 *
 * This is not a hypothetical limit. Discord caps a CATEGORY at 50 channels and
 * a GUILD at 500; this product creates TWO private channels per member across
 * TWO categories, so the support category fills on the 50th creator. Production
 * on 2026-08-28 held 54 rows: 50 with a full pair, ONE half provisioned
 * (support created, editing refused), and three with nothing — every one of the
 * three failing on `[HTTP 400] Invalid Form Body (code 50035)`, which is how
 * Discord says "that category is full" and which names no cause at all.
 *
 * So the properties asserted here are the ones that were actually violated:
 *   · a channel lands in the FIRST category with room, and rolls to the next,
 *   · a row blocked on capacity is NOT parked and retries once room exists,
 *   · a HALF provisioned row gets its missing channel and not a second pair,
 *   · the 500-per-GUILD ceiling refuses in a sentence instead of thrashing,
 *   · and with no overflow vars set, nothing changes at all.
 *
 * NO REAL DISCORD CALLS: the rest layer is mocked outright.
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

import {
  provisionMemberChannels,
  runDiscordMemberProvisioning,
  MAX_PROVISION_ATTEMPTS,
  isGuildWideFailureKind,
  failureKindOf,
} from "../provisioning";
import {
  getDiscordProvisioningConfig,
  resolveChannelCategoryIds,
  nextOverflowCategoryEnvVar,
} from "../community-config";
import {
  buildChannelCapacity,
  pickCategoryWithRoom,
  categoryRoom,
  guildRoom,
  DISCORD_CATEGORY_CHANNEL_CAP,
  DISCORD_GUILD_CHANNEL_CAP,
} from "../capacity";
import { discordErrorMessage, discordFieldErrors, isCategoryFullMessage } from "../rest";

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
/** `n` text channels filed under `parent`, as Discord's listing returns them. */
function children(parent: string, n: number, offset = 0) {
  return Array.from({ length: n }, (_, i) => ({
    id: `c-${parent}-${offset + i}`,
    type: 0,
    parent_id: parent,
  }));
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

describe("a new channel lands in the first category with room", () => {
  it("uses the base category while it has room, and never the overflow", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    const capacity = buildChannelCapacity(children(SUPPORT_1, 49));

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      capacity,
    );

    expect(out.status).toBe("created");
    expect(parentOf(0)).toBe(SUPPORT_1);
  });

  it("rolls to the next category the moment the first one is full", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    const capacity = buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP));

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      capacity,
    );

    expect(out.status).toBe("created");
    expect(parentOf(0)).toBe(SUPPORT_2);
    // The EDITING channel is a different chain and is unaffected by a full
    // support category — this is the pair that must not be split by accident.
    expect(parentOf(1)).toBe(EDITING_1);
  });

  it("counts the channels it created THIS tick, so the 50th does not overflow the 49th", async () => {
    // One slot left in SUPPORT_1. The first member takes it; the second must
    // see a full category even though the snapshot said otherwise.
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    const capacity = buildChannelCapacity(
      children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP - 1),
    );

    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, capacity);
    await provisionMemberChannels(configured(), member(BOB), NOW, new Map(), 2, capacity);

    expect(parentOf(0)).toBe(SUPPORT_1);
    expect(parentOf(2)).toBe(SUPPORT_2);
    expect(categoryRoom(capacity, SUPPORT_1)).toBe(0);
  });

  it("refuses, naming the exact variable to set, when every category is full", async () => {
    const capacity = buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP));

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      capacity,
    );

    expect(out).toMatchObject({ status: "skipped", capacityBlocked: true });
    expect(out.status === "skipped" && out.reason).toContain(
      "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
    );
    // ⚠️ NOTHING WAS ATTEMPTED. A member with nowhere to go must not spend a
    // retry, and must not get half a pair on the way to finding that out.
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect((store.rows as Row[])[0].failedAttempts).toBe(0);
  });
});

describe("a capacity-blocked member recovers by themselves", () => {
  it("is never parked, and provisions on the first tick that has room", async () => {
    const full = buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP));

    // Six ticks against a full category — one more than MAX_PROVISION_ATTEMPTS.
    for (let i = 0; i <= MAX_PROVISION_ATTEMPTS; i++) {
      const out = await provisionMemberChannels(
        configured(),
        member(ALICE),
        NOW,
        new Map(),
        2,
        buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP)),
      );
      expect(out).toMatchObject({ status: "skipped", capacityBlocked: true });
    }
    expect((store.rows as Row[])[0].failedAttempts).toBe(0);
    expect(categoryRoom(full, SUPPORT_1)).toBe(0);

    // The operator sets the overflow variable. No deploy, no re-connect.
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP)),
    );
    expect(out.status).toBe("created");
    expect(parentOf(0)).toBe(SUPPORT_2);
  });

  it("un-parks a row that Discord's own category-full 400 had already parked", async () => {
    // This is the production shape: rows sitting at failedAttempts 5 with
    // `unavailable: [HTTP 400] …`. `unavailable` is a GUILD-WIDE kind, so the
    // park check must let it through the moment there is room.
    expect(isGuildWideFailureKind(failureKindOf("unavailable: [HTTP 400] Invalid Form Body"))).toBe(
      true,
    );
    (store.rows as Row[]).push({
      id: "row-parked",
      guildId: GUILD,
      discordUserId: ALICE,
      userId: null,
      supportChannelId: null,
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: MAX_PROVISION_ATTEMPTS,
      lastError: "unavailable: [HTTP 400] Invalid Form Body (code 50035)",
      firstSeenAt: new Date(0),
      lastSeenAt: new Date(0),
      leftAt: null,
    });

    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);

    expect(out.status).toBe("created");
    expect((store.rows as Row[])[0].failedAttempts).toBe(0);
  });
});

describe("a HALF provisioned row gets its missing channel", () => {
  it("creates only the editing channel, and never a second support channel", async () => {
    (store.rows as Row[]).push({
      id: "row-half",
      guildId: GUILD,
      discordUserId: ALICE,
      userId: null,
      supportChannelId: "already-created",
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: MAX_PROVISION_ATTEMPTS,
      lastError: "unavailable: [HTTP 400] Invalid Form Body (code 50035)",
      firstSeenAt: new Date(0),
      lastSeenAt: new Date(0),
      leftAt: null,
    });

    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);

    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editing-/);
    expect(parentOf(0)).toBe(EDITING_1);
    const row = (store.rows as Row[])[0];
    expect(row.supportChannelId).toBe("already-created");
    expect(row.editingChannelId).toBe("chan-1");
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("is judged ONLY on the category it still needs", async () => {
    // The SUPPORT category is full. The half row does not need it, so a full
    // support category must not hold its editing channel hostage.
    (store.rows as Row[]).push({
      id: "row-half",
      guildId: GUILD,
      discordUserId: ALICE,
      userId: null,
      supportChannelId: "already-created",
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: 0,
      lastError: null,
      firstSeenAt: new Date(0),
      lastSeenAt: new Date(0),
      leftAt: null,
    });

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      buildChannelCapacity(children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP)),
    );

    expect(out.status).toBe("created");
    expect(parentOf(0)).toBe(EDITING_1);
  });
});

describe("the 500-per-GUILD ceiling refuses clearly instead of thrashing", () => {
  it("skips the member with a sentence saying more categories will not help", async () => {
    const capacity = buildChannelCapacity([
      ...children(SUPPORT_1, 10),
      ...children("other", DISCORD_GUILD_CHANNEL_CAP - 10),
    ]);
    expect(guildRoom(capacity)).toBe(0);

    const out = await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map(),
      2,
      capacity,
    );

    expect(out).toMatchObject({ status: "skipped", capacityBlocked: true });
    expect(out.status === "skipped" && out.reason).toContain("500-channel ceiling");
    expect(out.status === "skipped" && out.reason).toMatch(/does NOT raise this/);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
  });

  it("reports it on the sweep summary, so a tick with nothing failed is not called clean", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({ ok: true, value: [member(ALICE)] });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: children("other", DISCORD_GUILD_CHANNEL_CAP),
    });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.failed).toBe(0);
    expect(summary.capacityBlocked).toBe(1);
    expect(summary.channelsUsed).toBe(DISCORD_GUILD_CHANNEL_CAP);
    // `stoppedReason` is what worker/discord-member-provision.ts alerts on.
    expect(summary.stoppedReason).toContain("nowhere to put a channel");
  });
});

describe("unconfigured overflow degrades to exactly today's behaviour", () => {
  it("resolves a single-element chain when no _2 is set", () => {
    const cfg = configured();
    expect(resolveChannelCategoryIds(cfg, "support", false)).toEqual([SUPPORT_1]);
    expect(resolveChannelCategoryIds(cfg, "editing", false)).toEqual([EDITING_1]);
    // An editor with no category configured at all: an EMPTY chain, which the
    // provisioner reads as "refuse", never as "create at the guild root".
    expect(resolveChannelCategoryIds(cfg, "support", true)).toEqual([]);
  });

  it("provisions into the base category with no capacity listing at all", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out.status).toBe("created");
    expect(parentOf(0)).toBe(SUPPORT_1);
    expect(parentOf(1)).toBe(EDITING_1);
  });

  it("still provisions when the channel listing FAILS — a read we could not make is not a refusal", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({ ok: true, value: [member(ALICE)] });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
    restMock.listGuildChannels.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "no" },
    });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.provisioned).toBe(1);
    expect(summary.capacityBlocked).toBe(0);
    expect(summary.channelsUsed).toBeUndefined();
    expect(parentOf(0)).toBe(SUPPORT_1);
  });

  it("takes a numbering GAP as a shorter chain, not as a stop", () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3 = SUPPORT_2;
    expect(resolveChannelCategoryIds(configured(), "support", false)).toEqual([
      SUPPORT_1,
      SUPPORT_2,
    ]);
    expect(nextOverflowCategoryEnvVar("support", false)).toBe(
      "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
    );
  });
});

describe("pickCategoryWithRoom", () => {
  it("returns the first id when there is no capacity reading (today's behaviour)", () => {
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], null)).toBe(SUPPORT_1);
  });
  it("returns null when the chain is empty", () => {
    expect(pickCategoryWithRoom([], null)).toBeNull();
  });
  it("returns null when every category in the chain is full", () => {
    const capacity = buildChannelCapacity([
      ...children(SUPPORT_1, DISCORD_CATEGORY_CHANNEL_CAP),
      ...children(SUPPORT_2, DISCORD_CATEGORY_CHANNEL_CAP),
    ]);
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBeNull();
  });
  it("counts a category itself against the GUILD budget but not against its own", () => {
    const capacity = buildChannelCapacity([
      { id: SUPPORT_1, type: 4, parent_id: null },
      ...children(SUPPORT_1, 3),
    ]);
    expect(capacity.guildTotal).toBe(4);
    expect(categoryRoom(capacity, SUPPORT_1)).toBe(DISCORD_CATEGORY_CHANNEL_CAP - 3);
  });
});

describe("Discord's category-full 400 is finally legible", () => {
  // THE ROOT CAUSE OF THE OPAQUE ERROR. Discord puts the sentence that matters
  // one level down, under the field it applies to; we only ever read the top.
  const BODY = {
    code: 50035,
    message: "Invalid Form Body",
    errors: {
      parent_id: {
        _errors: [
          {
            code: "CHANNEL_PARENT_MAX_CHANNELS",
            message: "Maximum number of channels in category reached (50)",
          },
        ],
      },
    },
  };

  it("quotes the nested field error instead of the useless top-level one", () => {
    expect(discordFieldErrors(BODY)).toEqual([
      "parent_id: Maximum number of channels in category reached (50)",
    ]);
    const message = discordErrorMessage(BODY);
    expect(message).toContain("Maximum number of channels in category reached");
    expect(message).toContain("(code 50035)");
  });

  it("recognises a stored lastError as a capacity failure", () => {
    expect(isCategoryFullMessage(discordErrorMessage(BODY))).toBe(true);
    expect(isCategoryFullMessage("Invalid Form Body (code 50035)")).toBe(false);
    expect(isCategoryFullMessage(null)).toBe(false);
  });

  it("leaves a body with no nested errors exactly as it was", () => {
    expect(discordErrorMessage({ code: 30013, message: "Maximum number of channels reached" })).toBe(
      "Maximum number of channels reached (code 30013)",
    );
    expect(discordFieldErrors({})).toEqual([]);
    expect(discordFieldErrors(null)).toEqual([]);
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));

vi.mock("@/lib/discord/create-owned-channel", () => ({ createOwnedChannel: async (config: {botToken:string;guildId:string}, _id:string, rowId:string, field:string, _editor:boolean, payload:unknown) => {
  const rest = await import("@/lib/discord/rest"); const {prisma} = await import("@/lib/prisma");
  const result = await rest.createGuildChannel(config.botToken, config.guildId, payload as never);
  if(result.ok) await prisma.discordMemberProvision.update({where:{id:rowId},data:{[field]:result.value.id}});
  return result;
} }));

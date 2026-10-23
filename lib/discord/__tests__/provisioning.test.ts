/**
 * lib/discord/provisioning — IDEMPOTENCY, and the leave policy.
 *
 * The failure this file exists to prevent is a member ending up with two
 * support channels (or four) because an event was delivered twice, a tick
 * overlapped, a rejoin happened, or a crash landed between the two creates.
 * So the tests are written as scenarios, not as unit assertions: run the sweep
 * twice, kill it halfway, make them leave and come back, and count the
 * channels created.
 *
 * Prisma is a small in-memory store keyed exactly like the real unique index,
 * so "the second upsert finds the first row" is a real property of the fake
 * rather than something the fake is told to do.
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

const store = vi.hoisted(() => ({
  rows: [] as unknown[],
  users: [] as unknown[],
  /** Ripple EDITORS with a linked Discord account (owner 2026-08-14). */
  editors: [] as { userId: string; discordUserId: string }[],
  applicants: [] as { discordUserId: string; status: string; active: boolean }[],
  seq: 0,
}));

const { prismaMock, restMock } = vi.hoisted(() => {
  const key = (g: string, d: string) => `${g}::${d}`;
  return {
    prismaMock: {
      discordMemberProvision: {
        findUnique: vi.fn(async ({where}: {where:{id:string}}) => (store.rows as Row[]).find(row => row.id === where.id) ?? null),
        upsert: vi.fn(async ({ where, create, update }: never) => {
          const w = (where as { guildId_discordUserId: { guildId: string; discordUserId: string } })
            .guildId_discordUserId;
          const rows = store.rows as Row[];
          const found = rows.find((r) => key(r.guildId, r.discordUserId) === key(w.guildId, w.discordUserId));
          if (found) {
            Object.assign(found, update);
            return { ...found };
          }
          const row: Row = {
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
          const rows = store.rows as Row[];
          const row = rows.find((r) => r.id === (where as { id: string }).id);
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
        count: vi.fn(async ({ where }: never) => {
          const w = where as { guildId: string; provisionedAt?: { not: null } };
          return (store.rows as Row[]).filter(
            (r) => r.guildId === w.guildId && (!w.provisionedAt || r.provisionedAt !== null),
          ).length;
        }),
        findMany: vi.fn(async ({ where, orderBy, skip, take }: never) => {
          const w = where as {
            guildId: string;
            leftAt?: null;
            provisionedAt?: { not: null };
          };
          let rows = (store.rows as Row[]).filter((r) => r.guildId === w.guildId);
          // The OVERWRITE REPAIR rotation: provisioned rows, ordered however
          // the caller asks (id — the real, time-derived rotation cursor; or
          // lastSeenAt — kept for any caller still asking for that), bounded
          // by `skip`/`take`. Modelled rather than ignored so the "bounded,
          // rotating work per tick" property is actually exercised.
          if (w.provisionedAt) {
            rows = rows.filter((r) => r.provisionedAt !== null);
            const orderKey = orderBy && (orderBy as { id?: "asc" }).id ? "id" : "lastSeenAt";
            rows = [...rows].sort((a, b) =>
              orderKey === "id"
                ? a.id.localeCompare(b.id)
                : a.lastSeenAt.getTime() - b.lastSeenAt.getTime(),
            );
            if (typeof skip === "number") rows = rows.slice(skip);
            if (typeof take === "number") rows = rows.slice(0, take);
            return rows.map((r) => ({
              id: r.id,
              discordUserId: r.discordUserId,
              supportChannelId: r.supportChannelId,
              editingChannelId: r.editingChannelId,
            }));
          }
          // markDepartedMembers.
          return rows
            .filter((r) => r.leftAt === null)
            .map((r) => ({ id: r.id, discordUserId: r.discordUserId }));
        }),
        updateMany: vi.fn(async ({ where, data }: never) => {
          const ids = new Set((where as { id: { in: string[] } }).id.in);
          let count = 0;
          for (const r of store.rows as Row[]) {
            if (ids.has(r.id)) {
              Object.assign(r, data);
              count++;
            }
          }
          return { count };
        }),
      },
      brandTeamMember: {
        // `loadRippleEditorsByDiscordId` asks for EDITOR-role memberships whose
        // user has a linked Discord id, and reads `{ user: { id, discordUserId } }`.
        findMany: vi.fn(async () =>
          store.editors.map((e) => ({
            user: { id: e.userId, discordUserId: e.discordUserId },
          })),
        ),
      },
      editorProfile: {
        findFirst: vi.fn(async ({ where }: { where: { user: { discordUserId: string }; status: { in: string[] }; active: boolean } }) =>
          store.applicants.find((a) => a.discordUserId === where.user.discordUserId &&
            where.status.in.includes(a.status) && a.active === where.active) ?? null),
      },
      user: {
        // Provisioning scenarios below model linked Pro clients by default;
        // eligibility's real plan/trial rules are covered in editing-entitlement.test.
        findMany: vi.fn(async ({ where }: { where: { discordUserId: { in: string[] } } }) =>
          where.discordUserId.in.map((discordUserId) => ({
            id: `paid-${discordUserId}`, discordUserId, role: "CREATOR", isCreatorEnabled: false, plan: "PRO",
            trialEndsAt: null, stripeSubscriptionId: "sub_paid", stripePriceId: "price_1U4ZLzFDeEerKtlLd6oFkqIb", trialDecisionMade: true,
            creatorTrialGrantedAt: null, scheduledPosts: [], planExpiresAt: null, isCoachingAccount: false,
          }))),
        findUnique: vi.fn(async ({ where }: never) => {
          const w = where as { discordUserId?: string };
          return (
            (store.users as { id: string; discordUserId: string }[]).find(
              (u) => u.discordUserId === w.discordUserId,
            ) ?? null
          );
        }),
      },
    },
    restMock: {
      listGuildMembers: vi.fn(),
      // ⚠️ MOCKED FOR THE SAME REASON AS THE ROLE WRITES BELOW: the sweep now
      // reads the guild's channel list once per tick to know which categories
      // still have room, and `importOriginal` would otherwise send that GET to
      // the live Discord API from this suite.
      listGuildChannels: vi.fn(),
      fetchChannel: vi.fn(),
      updateChannelPurpose: vi.fn(),
      createGuildChannel: vi.fn(),
      postChannelMessage: vi.fn(),
      // ⚠️ MUST BE MOCKED. `vi.mock("../rest")` below spreads the REAL module,
      // so a call this suite forgot to override would reach the live Discord
      // API through the real `fetch`.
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

// A fake, in-memory stand-in for the Redis-backed deadline in lib/cron-lock —
// NO real Redis connection from this suite. Behaves like the real thing
// (0 = no deadline) so runDiscordMemberProvisioning's gating logic is
// exercised exactly as it runs in production.
const cronLock = vi.hoisted(() => ({ deadline: 0 }));
vi.mock("@/lib/cron-lock", () => ({
  getRetryDeadline: vi.fn(async () => cronLock.deadline),
  setRetryDeadline: vi.fn(async (_name: string, untilMs: number) => {
    cronLock.deadline = untilMs;
  }),
}));

import {
  runDiscordMemberProvisioning,
  MAX_ROLE_WRITES_PER_TICK,
  repairChannelOverwrites,
  REPAIR_ROTATION_TICK_MS,
  provisionMemberChannels,
  markDepartedMembers,
  fetchAllGuildMembers,
  MAX_PROVISION_ATTEMPTS,
  MAX_PROVISIONS_PER_TICK,
  isGuildWideFailureKind,
  failureKindOf,
} from "../provisioning";
import {
  getDiscordProvisioningConfig,
  resolveChannelCategoryId,
} from "../community-config";
import { getRetryDeadline, setRetryDeadline } from "@/lib/cron-lock";

const GUILD = "111111111111111111";
const ALICE = "222222222222222222";
const BOB = "777777777777777777";
const STAFF = "333333333333333333";
// Hoisted from the editor-role block below: the DEFAULT fixture now needs a
// member category, because the sweep refuses to create a loose channel at the
// guild root without one. A `const` used in `beforeEach` has to be declared
// above it, not 500 lines down.
const EDITOR_CATEGORY = "666666666666666666";
const MEMBER_CATEGORY = "888888888888888888";
// "Editor-chats" — a CREATOR's editing channel. NOT the editors' own category.
const CREATOR_EDITOR_CHAT_CATEGORY = "999999999999999999";
// Declared up here (they were local to the editor-role block) because the
// default fixture now needs a member category — see the beforeEach.
const NOW = new Date("2026-08-03T09:00:00.000Z");

let savedEnv: Record<string, string | undefined>;

/**
 * A guild member as Discord actually returns one.
 *
 * ⚠️ `roles` IS ALWAYS PRESENT ON A REAL PAYLOAD, and the fixture has to match
 * or it silently exercises a path production never takes.
 * `reconcileMemberRole` treats a MISSING `roles` array as "we cannot tell what
 * they have" and deliberately writes nothing — that is the guard that stops a
 * garbled page from re-issuing a write for every member and bringing the
 * hammering straight back. A fixture without `roles` would therefore assert
 * that role management does nothing, which is the opposite of the intent.
 */
function member(id: string, name = "Alex", roles: string[] = []) {
  return { user: { id, username: name }, roles };
}

function configured() {
  const cfg = getDiscordProvisioningConfig();
  if (!cfg.configured) throw new Error(`expected configured: ${cfg.missing.join(",")}`);
  return cfg.value;
}

let channelSeq = 0;

beforeEach(() => {
  restMock.fetchChannel.mockResolvedValue({ok:false,failure:{kind:"forbidden",message:"not visible"}});
  restMock.updateChannelPurpose.mockResolvedValue({ok:true,value:null});
  vi.clearAllMocks();
  restMock.fetchChannel.mockResolvedValue({ok:false,failure:{kind:"forbidden",message:"not visible"}});
  store.rows = [];
  store.users = [];
  store.editors = [];
  store.applicants = [];
  store.seq = 0;
  channelSeq = 0;
  cronLock.deadline = 0;
  savedEnv = {
    DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
    DISCORD_COMMUNITY_GUILD_ID: process.env.DISCORD_COMMUNITY_GUILD_ID,
    DISCORD_COMMUNITY_STAFF_ROLE_IDS: process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS,
    DISCORD_COMMUNITY_MEMBER_CATEGORY_ID: process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID,
    DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID: process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID,
    DISCORD_EDITOR_ROLE_ID: process.env.DISCORD_EDITOR_ROLE_ID,
    DISCORD_EDITOR_CATEGORY_ID: process.env.DISCORD_EDITOR_CATEGORY_ID,
    DISCORD_CREATOR_ROLE_ID: process.env.DISCORD_CREATOR_ROLE_ID,
    DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2:
      process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2,
    DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2:
      process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2,
  };
  process.env.DISCORD_BOT_TOKEN = "bot-tok";
  process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = STAFF;
  // ⚠️ NOW SET BY DEFAULT (2026-08-14). This used to be deleted here, because
  // the category was documented as cosmetic and unset meant "created at the
  // guild root". `provisionMemberChannels` now REFUSES to provision a member it
  // has no category for — a few hundred loose channels at the top level of the
  // guild is not a cosmetic outcome, and it is silent (nothing errors, the
  // sweep reports success, and undoing it means hand-deleting each one).
  //
  // So the baseline fixture is a CONFIGURED deployment, and the "no category"
  // case is asserted explicitly in its own block below rather than being the
  // accidental default of every other test in this file.
  process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = MEMBER_CATEGORY;
  // ⚠️ THE CONFIGURED PATH IS NOW THE EVERYDAY ONE (owner, 2026-08-15: the bot
  // is live in the guild at position 3, every category reachable, every
  // variable set on Vercel and Railway). The baseline fixture matches
  // production, and the UNCONFIGURED cases are asserted explicitly in their own
  // blocks rather than being the accidental default of every other test.
  process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID = CREATOR_EDITOR_CHAT_CATEGORY;
  delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2;
  delete process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2;
  delete process.env.DISCORD_EDITOR_ROLE_ID;
  delete process.env.DISCORD_EDITOR_CATEGORY_ID;
  delete process.env.DISCORD_CREATOR_ROLE_ID;

  restMock.createGuildChannel.mockImplementation(async () => ({
    ok: true,
    value: { id: `chan-${++channelSeq}` },
  }));
  restMock.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "m1" } });
  restMock.addGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.removeGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.replaceChannelOverwrites.mockResolvedValue({ ok: true, value: null });
  restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
  // An EMPTY guild: every category has all 50 slots free, so capacity never
  // changes the outcome of any test that is not about capacity.
  restMock.listGuildChannels.mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("a first-time member gets exactly two private channels", () => {
  it("the direct OAuth provisioning path refuses editing for an unlinked Discord account", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect((store.rows[0] as Row).editingChannelId).toBeNull();
  });

  it("the sweep refreshes entitlements even after a support-only member was completed", async () => {
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });
    // Tick 1 reads users four times: free-tier access, sweep eligibility,
    // confirmed-Lite candidates, then this member's own eligibility.
    prismaMock.user.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await runDiscordMemberProvisioning(NOW);
    expect((store.rows[0] as Row).editingChannelId).toBeNull();
    await runDiscordMemberProvisioning(NOW);
    expect((store.rows[0] as Row).editingChannelId).toBeTruthy();
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
  });

  it("creates only support for a creator without Pro/Max entitlement", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, null, new Set());
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect((store.rows[0] as Row).supportChannelId).toBeTruthy();
    expect((store.rows[0] as Row).editingChannelId).toBeNull();
  });

  it("reconsiders a support-only creator after upgrade without duplicating support", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, null, new Set());
    const supportId = (store.rows[0] as Row).supportChannelId;
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, null, new Set([ALICE]));
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
    expect((store.rows[0] as Row).supportChannelId).toBe(supportId);
    expect((store.rows[0] as Row).editingChannelId).toBeTruthy();
  });

  it("does not delete an existing editing conversation on downgrade", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, null, new Set([ALICE]));
    const editingId = (store.rows[0] as Row).editingChannelId;
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map(), 2, null, new Set());
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
    expect((store.rows[0] as Row).editingChannelId).toBe(editingId);
  });

  it("creates a support channel and an editing channel", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out).toMatchObject({ status: "created", editorRoleGranted: false });
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);

    const names = restMock.createGuildChannel.mock.calls.map((c) => c[2].name);
    expect(names[0]).toMatch(/^support-/);
    expect(names[1]).toMatch(/^editing-/);
  });

  it("makes both channels private to the member + staff", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    for (const call of restMock.createGuildChannel.mock.calls) {
      const overwrites = call[2].permission_overwrites;
      expect(overwrites.find((o: { id: string }) => o.id === GUILD).deny).toBe("1024");
      expect(overwrites.some((o: { id: string }) => o.id === ALICE)).toBe(true);
      expect(overwrites.some((o: { id: string }) => o.id === STAFF)).toBe(true);
    }
  });

  it("records BOTH channel ids and stamps provisionedAt", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    const row = (store.rows as Row[])[0];
    expect(row.supportChannelId).toBe("chan-1");
    expect(row.editingChannelId).toBe("chan-2");
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("posts a welcome message into each new channel", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(restMock.postChannelMessage).toHaveBeenCalledTimes(2);
    expect(restMock.postChannelMessage.mock.calls[0][2]).toContain(`<@${ALICE}>`);
  });

  it("attaches the Ripple account when this Discord id is linked to one", async () => {
    store.users = [{ id: "user-9", discordUserId: ALICE }];
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect((store.rows as Row[])[0].userId).toBe("user-9");
  });

  it("still provisions a member with NO linked Ripple account", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out.status).toBe("created");
    expect((store.rows as Row[])[0].userId).toBeNull();
  });
});

describe("IDEMPOTENCY — the property this whole model exists for", () => {
  it("a SECOND identical event creates NO further channels", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    restMock.createGuildChannel.mockClear();

    const again = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(again).toMatchObject({ status: "already", editorRoleGranted: false });
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(1);
  });

  it("running the whole sweep twice creates two channels total, not four", async () => {
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });
    await runDiscordMemberProvisioning(NOW);
    await runDiscordMemberProvisioning(NOW);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
  });

  it("RESUMES after a crash between the two creates — one more channel, not two", async () => {
    // First attempt: support succeeds, editing fails (the crash window).
    restMock.createGuildChannel
      .mockImplementationOnce(async () => ({ ok: true, value: { id: "chan-support" } }))
      .mockImplementationOnce(async () => ({
        ok: false,
        failure: { kind: "unavailable", message: "boom" },
      }));
    const first = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(first.status).toBe("failed");

    const row = (store.rows as Row[])[0];
    expect(row.supportChannelId).toBe("chan-support"); // persisted IMMEDIATELY
    expect(row.editingChannelId).toBeNull();
    expect(row.provisionedAt).toBeNull();

    // Retry: only the MISSING channel is created.
    restMock.createGuildChannel.mockClear();
    restMock.createGuildChannel.mockImplementation(async () => ({
      ok: true,
      value: { id: "chan-editing" },
    }));
    const second = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(second.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editing-/);
    expect(row.supportChannelId).toBe("chan-support");
  });

  it("a REJOIN reuses the same pair and clears leftAt", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    const row = (store.rows as Row[])[0];
    row.leftAt = new Date("2026-08-04T00:00:00.000Z");

    restMock.createGuildChannel.mockClear();
    const rejoin = await provisionMemberChannels(
      configured(),
      member(ALICE),
      new Date("2026-08-05T00:00:00.000Z"),
    );
    expect(rejoin).toMatchObject({ status: "already", editorRoleGranted: false });
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(row.leftAt).toBeNull();
    expect(row.supportChannelId).toBe("chan-1");
  });

  it("back-fills provisionedAt on a legacy row that has both channels", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    const row = (store.rows as Row[])[0];
    row.provisionedAt = null;
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("skips a member with no user id instead of creating an anonymous pair", async () => {
    const out = await provisionMemberChannels(configured(), { user: {} }, NOW);
    expect(out.status).toBe("skipped");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
  });

  /**
   * BOTS ARE NOT PEOPLE. Discord's member listing returns every application in
   * the guild exactly like a human, and until 2026-08-24 the sweep provisioned
   * them: two private channels and the creator role apiece. Harmless in
   * isolation, expensive in aggregate — a category holds 50 channels, and that
   * ceiling is what parked two real members on `[HTTP 400]`.
   *
   * The row assertion is the half that matters most: skipping AFTER the upsert
   * would still leave a DiscordMemberProvision row per bot, which is the same
   * bookkeeping junk one layer down.
   */
  it("provisions nothing at all for a bot, not even a row", async () => {
    const out = await provisionMemberChannels(
      configured(),
      { user: { id: "900000000000000001", username: "MEE6", bot: true }, roles: [] },
      NOW,
    );
    expect(out).toMatchObject({ status: "skipped", reason: "member is a bot" });
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  /**
   * The other direction, and the reason the guard reads `=== true`: Discord
   * OMITS `bot` on a human rather than sending `false`, so an absent flag must
   * provision normally or every real creator loses their channels.
   */
  it("still provisions a human, whose payload carries no bot flag at all", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out.status).toBe("created");
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
  });
});

describe("failures are bounded, not retried forever", () => {
  it("counts a MEMBER-SPECIFIC failure and records why", async () => {
    // Deliberately not a 401/403/5xx: those are guild-wide and must NOT be
    // counted — see the block below and `isGuildWideFailureKind`. `not_found`
    // is the one kind that really is about THIS member.
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "not_found", message: "Discord returned not found." },
    });
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    const row = (store.rows as Row[])[0];
    expect(row.failedAttempts).toBe(1);
    expect(row.lastError).toContain("not_found");
  });

  // ── REGRESSION, 2026-08-23. The Ripple guild had 13 of 13 members parked at
  //    exactly MAX_PROVISION_ATTEMPTS, every one of them on `forbidden` —
  //    ONE misconfigured bot, not 13 poison members. Because the reset to 0
  //    lives in the success path, which the park check returns before ever
  //    reaching, fixing the bot's guild permissions in Discord would have
  //    provisioned NOBODY. Nothing unparks a row: no cron, no route, no decay.
  describe("a guild-wide failure never parks the whole guild", () => {
    it.each(["unauthorized", "forbidden"] as const)(
      "does not spend the member's retry budget on a %s",
      async (kind) => {
        restMock.createGuildChannel.mockResolvedValue({
          ok: false,
          failure: { kind, message: "Missing Permissions" },
        });
        for (let i = 0; i < MAX_PROVISION_ATTEMPTS + 3; i++) {
          await provisionMemberChannels(configured(), member(ALICE), NOW);
        }
        const row = (store.rows as Row[])[0];
        expect(row.failedAttempts).toBe(0);
        // Still RECORDED — the operator has to be able to see why.
        expect(row.lastError).toContain(kind);
      },
    );

    it("un-parks a row already stranded on a 403, so fixing Discord is enough", async () => {
      // The exact shape found in production: parked at the cap, lastError 403.
      restMock.createGuildChannel.mockResolvedValue({
        ok: false,
        failure: { kind: "forbidden", message: "Missing Permissions" },
      });
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      const row = (store.rows as Row[])[0];
      row.failedAttempts = MAX_PROVISION_ATTEMPTS;

      // Operator grants the bot MANAGE_CHANNELS. Nothing in our DB changed.
      restMock.createGuildChannel.mockImplementation(async () => ({
        ok: true,
        value: { id: `chan-${++store.seq}` },
      }));
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(out.status).toBe("created");
      expect(row.supportChannelId).toBeTruthy();
      expect(row.editingChannelId).toBeTruthy();
      expect(row.failedAttempts).toBe(0);
    });

    it("still parks a genuinely poison row whose failures are its own", async () => {
      restMock.createGuildChannel.mockResolvedValue({
        ok: false,
        failure: { kind: "not_found", message: "no" },
      });
      for (let i = 0; i < MAX_PROVISION_ATTEMPTS; i++) {
        await provisionMemberChannels(configured(), member(ALICE), NOW);
      }
      restMock.createGuildChannel.mockClear();
      const parked = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(parked.status).toBe("skipped");
      expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    });

    it("classifies exactly the three not-the-member's-fault kinds, and parses our own lastError", () => {
      expect(isGuildWideFailureKind("forbidden")).toBe(true);
      expect(isGuildWideFailureKind("unauthorized")).toBe(true);
      // 2026-08-24: `unavailable` is a network throw, a 5xx, OR a guild that
      // hit a Discord channel ceiling — never one member's own problem.
      expect(isGuildWideFailureKind("unavailable")).toBe(true);
      for (const k of ["not_found", "rate_limited", null, undefined, ""]) {
        expect(isGuildWideFailureKind(k)).toBe(false);
      }
      expect(failureKindOf("forbidden: Discord refused the request.")).toBe("forbidden");
      expect(failureKindOf("unavailable: [HTTP 400] nope")).toBe("unavailable");
      expect(failureKindOf(null)).toBeNull();
      expect(failureKindOf("no colon here")).toBeNull();
      expect(failureKindOf(": leading colon")).toBeNull();
    });

    // ── REGRESSION, 2026-08-24. Hours after the 403 above was fixed, the last
    //    TWO members of the last tick — and only those two, with all 50 before
    //    them provisioned — parked at exactly MAX_PROVISION_ATTEMPTS on
    //    `unavailable`. That is the shape of a guild-level ceiling, not of two
    //    poison members, and it was the same permanent park in a new coat.
    it("does not spend the member's retry budget on an `unavailable`", async () => {
      restMock.createGuildChannel.mockResolvedValue({
        ok: false,
        failure: { kind: "unavailable", message: "Discord is unreachable right now.", status: 400 },
      });
      for (let i = 0; i < MAX_PROVISION_ATTEMPTS + 3; i++) {
        await provisionMemberChannels(configured(), member(ALICE), NOW);
      }
      const row = (store.rows as Row[])[0];
      expect(row.failedAttempts).toBe(0);
      // ...and the STATUS is recorded, so 400 "you hit a limit" is
      // distinguishable from a transient 502 without calling Discord.
      expect(row.lastError).toContain("unavailable");
      expect(row.lastError).toContain("[HTTP 400]");
    });

    it("omits the status bracket for a network throw, whose fate is unknown", async () => {
      restMock.createGuildChannel.mockResolvedValue({
        ok: false,
        failure: { kind: "unavailable", message: "Discord is unreachable right now." },
      });
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      const row = (store.rows as Row[])[0];
      expect(row.lastError).toBe("unavailable: Discord is unreachable right now.");
    });
  });

  it("parks a poison row after MAX_PROVISION_ATTEMPTS", async () => {
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "not_found", message: "no" },
    });
    for (let i = 0; i < MAX_PROVISION_ATTEMPTS; i++) {
      await provisionMemberChannels(configured(), member(ALICE), NOW);
    }
    restMock.createGuildChannel.mockClear();
    const parked = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(parked.status).toBe("skipped");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
  });

  it("a failed WELCOME MESSAGE does not fail the provision — the channel is real", async () => {
    restMock.postChannelMessage.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "no" },
    });
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out.status).toBe("created");
    expect((store.rows as Row[])[0].provisionedAt).toEqual(NOW);
  });
});

describe("LEAVE POLICY — keep the channels, keep the history", () => {
  it("stamps leftAt and calls NOTHING on Discord", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    restMock.createGuildChannel.mockClear();
    restMock.postChannelMessage.mockClear();

    const departed = await markDepartedMembers(GUILD, [], NOW);
    expect(departed).toBe(1);

    const row = (store.rows as Row[])[0];
    expect(row.leftAt).toEqual(NOW);
    // The conservative promise, asserted: no delete, no edit, no permission churn.
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.postChannelMessage).not.toHaveBeenCalled();
  });

  it("KEEPS the channel ids so a rejoin lands back in the same rooms", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    await markDepartedMembers(GUILD, [], NOW);
    const row = (store.rows as Row[])[0];
    expect(row.supportChannelId).toBe("chan-1");
    expect(row.editingChannelId).toBe("chan-2");
  });

  it("leaves a member who is still present alone", async () => {
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(await markDepartedMembers(GUILD, [ALICE], NOW)).toBe(0);
    expect((store.rows as Row[])[0].leftAt).toBeNull();
  });

  it("never marks departures from a PARTIAL member listing", async () => {
    // A rate limit mid-pagination would otherwise make every unlisted member
    // look like they left — and mass-stamp people who never went anywhere.
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    restMock.listGuildMembers.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 1000, message: "429" },
    });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.departed).toBe(0);
    expect((store.rows as Row[])[0].leftAt).toBeNull();
  });
});

describe("the sweep", () => {
  it("is a logged NO-OP when unconfigured — no Discord call, no DB write", async () => {
    delete process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS;
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.stoppedReason).toContain("DISCORD_COMMUNITY_STAFF_ROLE_IDS");
    expect(restMock.listGuildMembers).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it("counts provisioned / already / departed across a mixed guild", async () => {
    restMock.listGuildMembers.mockResolvedValue({
      ok: true,
      value: [member(ALICE), member(BOB, "Bo")],
    });
    const first = await runDiscordMemberProvisioning(NOW);
    expect(first.provisioned).toBe(2);
    expect(first.alreadyProvisioned).toBe(0);

    const second = await runDiscordMemberProvisioning(NOW);
    expect(second.provisioned).toBe(0);
    expect(second.alreadyProvisioned).toBe(2);
  });

  it("STOPS the tick on a 429 rather than collecting more of them", async () => {
    restMock.listGuildMembers.mockResolvedValue({
      ok: true,
      value: [member(ALICE), member(BOB, "Bo")],
    });
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 3000, message: "429" },
    });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.failed).toBe(1);
    expect(summary.stoppedReason).toMatch(/rate limited/i);
    // One attempt, not one per member.
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
  });

  it("STOPS the tick on a misconfigured bot", async () => {
    restMock.listGuildMembers.mockResolvedValue({
      ok: true,
      value: [member(ALICE), member(BOB, "Bo")],
    });
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "Missing Permissions" },
    });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.stoppedReason).toMatch(/misconfigured/i);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
  });

  it("caps how many members one tick provisions (a slow backfill beats a 429 storm)", async () => {
    const many = Array.from({ length: MAX_PROVISIONS_PER_TICK + 5 }, (_, i) =>
      member(`22222222222222${String(1000 + i)}`, `m${i}`),
    );
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: many });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.provisioned).toBe(MAX_PROVISIONS_PER_TICK);
    expect(summary.stoppedReason).toMatch(/per-tick cap/);
  });
});

describe("the persisted rate-limit deadline — never retry before Discord's real interval", () => {
  it("PERSISTS a deadline for the full retry-after when a member 429s, and ENDS the tick without sleeping", async () => {
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 20 * 60_000, global: false, message: "429" },
    });
    const start = Date.now();
    const summary = await runDiscordMemberProvisioning(NOW);
    // No real sleep happened — the tick returned immediately.
    expect(Date.now() - start).toBeLessThan(1000);
    expect(summary.stoppedReason).toMatch(/rate limited/i);
    expect(setRetryDeadline).toHaveBeenCalledWith(
      "discord-member-provision",
      NOW.getTime() + 20 * 60_000,
    );
  });

  it("a SUBSEQUENT tick before the deadline skips Discord entirely — no early re-check", async () => {
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 20 * 60_000, global: false, message: "429" },
    });
    await runDiscordMemberProvisioning(NOW); // sets the deadline
    restMock.listGuildMembers.mockClear();

    // 10 minutes later (the cron's own tick interval) — still inside the
    // 20-minute window Discord actually asked for.
    const tenMinutesLater = new Date(NOW.getTime() + 10 * 60_000);
    const summary = await runDiscordMemberProvisioning(tenMinutesLater);
    expect(summary.stoppedReason).toMatch(/waiting out a Discord rate limit/i);
    expect(restMock.listGuildMembers).not.toHaveBeenCalled();

    // Past the deadline, the tick resumes normally.
    restMock.createGuildChannel.mockResolvedValue({ ok: true, value: { id: "chan-x" } });
    const afterDeadline = new Date(NOW.getTime() + 21 * 60_000);
    const resumed = await runDiscordMemberProvisioning(afterDeadline);
    expect(restMock.listGuildMembers).toHaveBeenCalledTimes(1);
    expect(resumed.stoppedReason).toBeUndefined();
  });

  it("a rate-limited (partial) member LISTING also persists a deadline, not just a per-member 429", async () => {
    restMock.listGuildMembers.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 15 * 60_000, global: true, message: "429" },
    });
    await runDiscordMemberProvisioning(NOW);
    expect(setRetryDeadline).toHaveBeenCalledWith(
      "discord-member-provision",
      NOW.getTime() + 15 * 60_000,
    );
  });

  it("a GLOBAL 429 is called out in the stopped reason distinctly from a route-scoped one", async () => {
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 1000, global: true, message: "429" },
    });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.stoppedReason).toMatch(/global/i);
  });

  it("checks the deadline before touching Discord at all", async () => {
    cronLock.deadline = NOW.getTime() + 60_000;
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(getRetryDeadline).toHaveBeenCalled();
    expect(restMock.listGuildMembers).not.toHaveBeenCalled();
    expect(summary.stoppedReason).toMatch(/waiting out a Discord rate limit/i);
  });
});

/**
 * ⛳ THE HOLE THE DEADLINE ALONE DID NOT CLOSE (2026-08-13, Codex).
 *
 * `runDiscordMemberProvisioning` recorded a listing rate limit and then decided
 * whether to STOP with a SEPARATE, WEAKER test:
 *
 *   if (listing.failure?.kind === "rate_limited") { await setRetryDeadline(…) }
 *   if (listing.members.length === 0 && !listing.complete) { return … }
 *
 * The stop only fired on a listing that came back COMPLETELY EMPTY. A PARTIAL
 * one — page 1 returns a full 1000 members, page 2 takes the 429 — recorded the
 * deadline and then fell straight through into the provisioning loop, making up
 * to `MAX_PROVISIONS_PER_TICK` channel-create calls against the exact token
 * Discord had just told us to stop using. The per-member loop's own 429 break
 * (tested above) cannot help: it stops a tick that has already started, and this
 * is the tick that should never have started.
 *
 * The tests above cannot see it — every one of them either has an EMPTY listing
 * (so the weak guard happens to fire) or a SUCCESSFUL listing with a per-member
 * 429 (a different branch entirely). The partial listing is the only shape that
 * separates "deadline recorded" from "tick stopped", which is why it is pinned
 * here as its own case.
 */
describe("a PARTIAL listing that ended in a 429 stops the tick, not just the clock (2026-08-13)", () => {
  /** A full first page — anything short of 1000 makes `fetchAllGuildMembers`
   *  report `complete` and never ask for page 2. Ids are fixed-width and
   *  ascending so the `after` cursor genuinely advances. */
  const fullPage = () =>
    Array.from({ length: 1000 }, (_, i) =>
      member(String(200000000000000000 + i), `m${i}`),
    );

  it("makes ZERO channel-create calls on a token under a fresh backoff", async () => {
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: fullPage() })
      .mockResolvedValueOnce({
        ok: false,
        failure: {
          kind: "rate_limited",
          retryAfterMs: 30 * 60_000,
          global: false,
          message: "429",
        },
      });

    const summary = await runDiscordMemberProvisioning(NOW);

    // ⛳ THE DEFECT. Pre-fix this was `MAX_PROVISIONS_PER_TICK * 2` create calls
    // (two channels per member) against a token inside its backoff window.
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.postChannelMessage).not.toHaveBeenCalled();
    expect(summary.provisioned).toBe(0);
    expect(summary.failed).toBe(0);
    expect(store.rows).toHaveLength(0);

    // The clock half still works — it was never the broken half.
    expect(setRetryDeadline).toHaveBeenCalledWith(
      "discord-member-provision",
      NOW.getTime() + 30 * 60_000,
    );
    expect(summary.stoppedReason).toMatch(/rate limited/i);
    // A partial listing must never be read as "everyone else left".
    expect(summary.departed).toBe(0);
  });

  it("a GLOBAL listing 429 is named as such, and the next tick still waits it out", async () => {
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: fullPage() })
      .mockResolvedValueOnce({
        ok: false,
        failure: {
          kind: "rate_limited",
          retryAfterMs: 30 * 60_000,
          global: true,
          message: "429",
        },
      });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.stoppedReason).toMatch(/global/i);

    // The deadline the stopped tick persisted is what the NEXT tick honours —
    // proving the early return did not skip the write it returns after.
    restMock.listGuildMembers.mockClear();
    const soon = await runDiscordMemberProvisioning(
      new Date(NOW.getTime() + 10 * 60_000),
    );
    expect(restMock.listGuildMembers).not.toHaveBeenCalled();
    expect(soon.stoppedReason).toMatch(/waiting out a Discord rate limit/i);
  });

  it("a partial listing that did NOT rate limit still provisions — the stop is 429-specific", async () => {
    // NON-VACUITY. If the new return fired on any incomplete listing, this case
    // would silently stop too and the assertion above would prove nothing about
    // rate limiting in particular.
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: fullPage() })
      .mockResolvedValueOnce({
        ok: false,
        failure: { kind: "unavailable", message: "502" },
      });
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.provisioned).toBe(MAX_PROVISIONS_PER_TICK);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(
      MAX_PROVISIONS_PER_TICK * 2,
    );
    expect(setRetryDeadline).not.toHaveBeenCalled();
  });
});

describe("fetchAllGuildMembers pagination", () => {
  it("stops on a short page and reports complete", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({ ok: true, value: [member(ALICE)] });
    const out = await fetchAllGuildMembers("t", GUILD);
    expect(out.complete).toBe(true);
    expect(out.members).toHaveLength(1);
    expect(restMock.listGuildMembers).toHaveBeenCalledTimes(1);
  });

  it("pages with the HIGHEST id seen as the cursor", async () => {
    // Discord paginates by `after=<user id>`, never by an offset, so the cursor
    // must be the largest id on the page. A wrong cursor is an INFINITE LOOP
    // (or silently skipped members), not an error — hence the explicit case.
    const full = Array.from({ length: 1000 }, (_, i) =>
      member(`2222222222222${String(10000 + i)}`),
    );
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: full })
      .mockResolvedValueOnce({ ok: true, value: [] });
    const out = await fetchAllGuildMembers("t", GUILD);
    expect(out.complete).toBe(true);
    expect(out.members).toHaveLength(1000);
    expect(restMock.listGuildMembers.mock.calls[1][2].after).toBe("222222222222210999");
  });

  it("takes the numerically-largest id even if Discord returns a page unsorted", async () => {
    const page = Array.from({ length: 1000 }, (_, i) =>
      member(`2222222222222${String(10000 + i)}`),
    ).reverse();
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: page })
      .mockResolvedValueOnce({ ok: true, value: [] });
    await fetchAllGuildMembers("t", GUILD);
    expect(restMock.listGuildMembers.mock.calls[1][2].after).toBe("222222222222210999");
  });

  it("stops instead of looping forever when the cursor makes no progress", async () => {
    // A full page whose ids are all <= the current cursor would otherwise be
    // requested again, and again.
    const stuck = Array.from({ length: 1000 }, () => member("222222222222210000"));
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: stuck });
    const out = await fetchAllGuildMembers("t", GUILD);
    expect(out.complete).toBe(true);
    expect(restMock.listGuildMembers.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("returns complete:false with whatever it had when a page fails", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 1000, message: "429" },
    });
    const out = await fetchAllGuildMembers("t", GUILD);
    expect(out.complete).toBe(false);
    expect(out.members).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE EDITOR HALF — owner 2026-08-14: *"there should be an automation that
 * assigns them an editor role and creates a private chat under the editor
 * category"*.
 *
 * Two properties beyond "it works": it must not grant the role to people who
 * are not editors, and it MUST still reach an editor whose channels already
 * exist — being promoted months after joining is the normal case.
 */
const EDITOR_ROLE = "555555555555555555";

describe("the editor role and the editor category", () => {
  beforeEach(() => {
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = MEMBER_CATEGORY;
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
  });

  const editors = () => new Map([[ALICE, "ed_1"]]);

  it("grants the role to an editor and files their channels under the EDITOR category", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

    expect(out).toMatchObject({ status: "created", editorRoleGranted: true });
    expect(restMock.addGuildMemberRole).toHaveBeenCalledWith(
      "bot-tok",
      GUILD,
      ALICE,
      EDITOR_ROLE,
    );
    for (const call of restMock.createGuildChannel.mock.calls) {
      expect(call[2].parent_id).toBe(EDITOR_CATEGORY);
    }
  });

  it("does NOT give the editor role read on an editor's OWN new channels — creators' editing channels only", async () => {
    // The two rooms share one `kind`. An editor's own editing channel is where
    // they talk to the ADMINS; their colleagues do not belong in it.
    await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
    for (const call of restMock.createGuildChannel.mock.calls) {
      expect(call[2].permission_overwrites.map((o: { id: string }) => o.id)).not.toContain(
        EDITOR_ROLE,
      );
    }

    // A CREATOR's editing channel is the opposite case, on the same tick.
    restMock.createGuildChannel.mockClear();
    await provisionMemberChannels(configured(), member(BOB), NOW, editors());
    const byCategory = new Map(
      restMock.createGuildChannel.mock.calls.map((c) => [
        c[2].parent_id as string,
        (c[2].permission_overwrites as Array<{ id: string }>).map((o) => o.id),
      ]),
    );
    expect(byCategory.get(CREATOR_EDITOR_CHAT_CATEGORY)).toContain(EDITOR_ROLE);
    expect(byCategory.get(MEMBER_CATEGORY)).not.toContain(EDITOR_ROLE);
  });

  it("grants NOTHING to a member who is not a Ripple editor", async () => {
    const out = await provisionMemberChannels(configured(), member(BOB), NOW, editors());

    expect(out).toMatchObject({ status: "created", editorRoleGranted: false });
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
    // …and NEITHER of their channels lands in the EDITORS' category, which is
    // the property this test is really about.
    //
    // ⚠️ UPDATED 2026-08-15. It used to assert both channels sat in
    // MEMBER_CATEGORY. A creator's two channels now go to two DIFFERENT
    // categories (support → "Ripple-Creator", editing → "Editor-chats"), so
    // the old assertion was made false by an intended change rather than by a
    // regression. The staff-category exclusion is the part that must not move.
    for (const call of restMock.createGuildChannel.mock.calls) {
      expect(call[2].parent_id).not.toBe(EDITOR_CATEGORY);
    }
    expect(restMock.createGuildChannel.mock.calls.map((c) => c[2].parent_id).sort()).toEqual(
      [MEMBER_CATEGORY, CREATOR_EDITOR_CHAT_CATEGORY].sort(),
    );
  });

  it("⚠️ STILL GRANTS THE ROLE TO AN EDITOR WHOSE CHANNELS ALREADY EXIST", async () => {
    // Somebody joins the Discord in March and is made an editor in August. The
    // provisioning half has nothing left to do for them — and a role granted
    // only during first provisioning would never reach them at all.
    store.editors = [];
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map());
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
    store.editors = [{userId:"ed_1",discordUserId:ALICE}];

    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
    expect(out).toMatchObject({ status: "already", editorRoleGranted: true });
    expect(restMock.addGuildMemberRole).toHaveBeenCalledTimes(1);
  });

  it("does nothing at all when DISCORD_EDITOR_ROLE_ID is unset — never guesses", async () => {
    delete process.env.DISCORD_EDITOR_ROLE_ID;
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
    expect(out).toMatchObject({ status: "created", editorRoleGranted: false });
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("a FAILED role grant does not cost the editor their channel", async () => {
    // The realistic failure: the bot's role sits below the editor role, so
    // Discord answers 403 forever. That is an operator problem and must not
    // deny somebody the channel they came for.
    //
    // ⚠️ THE COUNT MOVED FROM 2 TO 1 ON 2026-08-28, THE PROPERTY DID NOT. An
    // editor is now provisioned with the editing channel ONLY (owner: *"why did
    // it create a support one and editing one, it shouldve just created the
    // editing one"*). What this test is about — a failed role write never costs
    // somebody their room — is asserted exactly as hard against the new plan.
    restMock.addGuildMemberRole.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "Missing Permissions" },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

    expect(out).toMatchObject({ status: "created", editorRoleGranted: false });
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editor-/);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ⚠️ ONE CHANNEL FOR AN EDITOR — owner, 2026-08-28, verbatim: *"why did it
  // create a support one and editing one, it shouldve just created the editing
  // one"* / *"the request shoudlve been put in the edintg one, it shouldnt of
  // created a support one"*.
  //
  // A creator's two rooms answer two different questions and both stay: the
  // support chat is theirs with the Ripple team, the editing chat is theirs
  // with their editor. A Ripple editor IS the Ripple team, so a staff-support
  // room is a room with themselves.
  // ═════════════════════════════════════════════════════════════════════════
  describe("a Ripple editor gets ONE channel, a creator still gets two", () => {
    it.each(["PENDING", "APPROVED"])("opens only the entitled creator editing room for a %s applicant without a staff seat", async (status) => {
      store.editors = [];
      store.applicants = [{ discordUserId: ALICE, status, active: true }];
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(out.status).toBe("created");
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
      expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editing-/);
      expect((store.rows as Row[])[0].supportChannelId).toBeNull();
      expect((store.rows as Row[])[0].editingChannelId).toBeTruthy();
    });

    it("opens no room for a pending applicant without creator editing entitlement", async () => {
      store.editors = [];
      store.applicants = [{ discordUserId: ALICE, status: "PENDING", active: true }];
      prismaMock.user.findMany.mockResolvedValueOnce([]);
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(out.status).toBe("already");
      expect(restMock.createGuildChannel).not.toHaveBeenCalled();
      expect((store.rows as Row[])[0].supportChannelId).toBeNull();
      expect((store.rows as Row[])[0].editingChannelId).toBeNull();
      expect((store.rows as Row[])[0].provisionedAt).toBeNull();
      const later = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(later.status).toBe("created");
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
      expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editing-/);
    });

    it("preserves an applicant's existing support room history", async () => {
      store.editors = [];
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      const room = (store.rows as Row[])[0].supportChannelId;
      const provisionedAt = (store.rows as Row[])[0].provisionedAt;
      store.applicants = [{ discordUserId: ALICE, status: "PENDING", active: true }];
      restMock.createGuildChannel.mockClear();
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect((store.rows as Row[])[0].supportChannelId).toBe(room);
      expect((store.rows as Row[])[0].provisionedAt).toEqual(provisionedAt);
      expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    });

    it("clears the departed marker when an applicant rejoins", async () => {
      store.editors = [];
      store.applicants = [{ discordUserId: ALICE, status: "PENDING", active: true }];
      prismaMock.user.findMany.mockResolvedValueOnce([]);
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      (store.rows as Row[])[0].leftAt = new Date(0);
      prismaMock.user.findMany.mockResolvedValueOnce([]);
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect((store.rows as Row[])[0].leftAt).toBeNull();
    });

    it("provisions the staff room after a zero-room applicant is approved and seated", async () => {
      store.editors = [];
      store.applicants = [{ discordUserId: ALICE, status: "PENDING", active: true }];
      prismaMock.user.findMany.mockResolvedValueOnce([]);
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect((store.rows as Row[])[0].provisionedAt).toBeNull();
      store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(out.status).toBe("created");
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
      expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editor-/);
    });

    it("keeps creator support for rejected or inactive applicants", async () => {
      store.editors = [];
      store.applicants = [{ discordUserId: ALICE, status: "REJECTED", active: true }];
      await provisionMemberChannels(configured(), member(ALICE), NOW);
      expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^support-/);
      store.applicants = [{ discordUserId: BOB, status: "APPROVED", active: false }];
      await provisionMemberChannels(configured(), member(BOB), NOW);
      expect(restMock.createGuildChannel.mock.calls[2][2].name).toMatch(/^support-/);
    });

    it("uses the staff seat for an approved dual creator/editor account", async () => {
      store.applicants = [{ discordUserId: ALICE, status: "APPROVED", active: true }];
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
      expect(out.status).toBe("created");
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
      expect(restMock.createGuildChannel.mock.calls[0][2].name).toMatch(/^editor-/);
    });

    it("creates the EDITING channel only — no support channel at all", async () => {
      const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

      expect(out).toMatchObject({ status: "created" });
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);

      const names = restMock.createGuildChannel.mock.calls.map((c) => c[2].name);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^editor-/);
      expect(names.some((n: string) => n.startsWith("support-"))).toBe(false);

      // And the row proves it: the support column is never written.
      const row = (store.rows as Row[])[0];
      expect(row.editingChannelId).toBeTruthy();
      expect(row.supportChannelId).toBeNull();
      expect(row.provisionedAt).toEqual(NOW);
    });

    it("⛔ reads as DONE on the next tick and is never re-processed", async () => {
      // ⚠️ THE TRAP THIS EXISTS TO STOP. The done-check used to be a hard-coded
      // `supportChannelId && editingChannelId`, which can NEVER be true for an
      // editor — so every editor would fall through to the plan on every
      // ten-minute tick forever, spending provisioning budget and re-running
      // role writes to change nothing. `isProvisionComplete` reads the same
      // plan that decides what gets created.
      await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
      const row = (store.rows as Row[])[0];
      expect(row.supportChannelId).toBeNull();

      restMock.createGuildChannel.mockClear();
      const again = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

      expect(again).toMatchObject({ status: "already" });
      expect(restMock.createGuildChannel).not.toHaveBeenCalled();
      // Still exactly one row, and still no support channel — a second tick
      // must not quietly back-fill the room the ruling removed.
      expect(store.rows).toHaveLength(1);
      expect((store.rows as Row[])[0].supportChannelId).toBeNull();
    });

    it("a CREATOR still gets BOTH — the ruling is about editors only", async () => {
      const out = await provisionMemberChannels(configured(), member(BOB), NOW, editors());

      expect(out).toMatchObject({ status: "created" });
      expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
      const names = restMock.createGuildChannel.mock.calls.map((c) => c[2].name);
      expect(names[0]).toMatch(/^support-/);
      expect(names[1]).toMatch(/^editing-/);

      const row = (store.rows as Row[])[0];
      expect(row.supportChannelId).toBeTruthy();
      expect(row.editingChannelId).toBeTruthy();
    });

    it("an editor provisioned BEFORE the ruling keeps the support channel they have", async () => {
      // ⛔ NOTHING IS DELETED. Removing live Discord channels is destructive and
      // out of scope; this change only stops NEW ones being created. Such a row
      // must also read as DONE rather than being re-processed forever.
      store.editors = [];
      await provisionMemberChannels(configured(), member(ALICE), NOW, new Map());
      store.editors = [{userId:"ed_1",discordUserId:ALICE}];
      const legacy = (store.rows as Row[])[0];
      expect(legacy.supportChannelId).toBeTruthy();
      expect(legacy.editingChannelId).toBeTruthy();

      restMock.createGuildChannel.mockClear();
      const again = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

      expect(again).toMatchObject({ status: "already" });
      expect(restMock.createGuildChannel).not.toHaveBeenCalled();
      expect((store.rows as Row[])[0].supportChannelId).toBe(legacy.supportChannelId);
    });
  });

  it("the SWEEP refreshes staff identity under each member lock and reports grants", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({
      ok: true,
      value: [member(ALICE), member(BOB)],
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });

    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.provisioned).toBe(2);
    expect(summary.editorRolesGranted).toBe(1);
    // Initial snapshot plus fresh identity reads for provisioning and ACL repair.
    expect(prismaMock.brandTeamMember.findMany).toHaveBeenCalledTimes(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * REPRODUCTION — the role reconciler hammers Discord (Codex review of
 * 9d9ce810: *"the new role reconciler can hammer Discord and retain stale
 * privileged access"*).
 *
 * The regression is mine and it is precise. `grantEditorRole` used to run ONLY
 * for members in the editors map — a few dozen people — and the docblock said
 * so in as many words. Adding the creator role turned that into a call for
 * EVERY member, and the per-tick cap does not save it: `MAX_PROVISIONS_PER_TICK`
 * only breaks the loop when `provisioned` increments, and `provisioned` only
 * increments on `status === "created"`. On a guild that is already provisioned
 * every member returns `"already"`, so the loop runs to the end of the member
 * list on every single tick, forever.
 */
describe("the creator role beside the editor role (owner 2026-10-17)", () => {
  // REPRO, production 2026-10-17: an editor signed up at /become-editor (PENDING,
  // no seat), linked Discord, got the creator role, and the owner's hand-added
  // editor role was removed by the next tick. He wants both roles.
  const CREATOR_ROLE = "444444444444444444";
  const customer = {
    role: "CREATOR", isCreatorEnabled: true, plan: "PRO", stripeSubscriptionId: "sub_paid",
    trialDecisionMade: true, trialEndsAt: null, creatorTrialAcceptedAt: null,
    creatorTrialCompletedAt: null, creatorTrialGrantedAt: null, scheduledPosts: [],
  };
  const editorOnly = { ...customer, plan: "FREE", stripeSubscriptionId: null };
  const raven = (roles: string[]) => member(ALICE, "Raven", roles);

  beforeEach(() => {
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;
    process.env.DISCORD_CREATOR_ROLE_ID = CREATOR_ROLE;
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
  });

  it("a PENDING applicant without a seat keeps the creator role and loses a hand-added editor role", async () => {
    // The editor role reads every creator's editing channel, so only the seat
    // that approval mints may grant it. Approval is the fix, not the sweep.
    store.applicants = [{ discordUserId: ALICE, status: "PENDING", active: true }];
    await provisionMemberChannels(configured(), raven([CREATOR_ROLE, EDITOR_ROLE]), NOW);
    expect(restMock.removeGuildMemberRole).toHaveBeenCalledTimes(1);
    expect(restMock.removeGuildMemberRole).toHaveBeenCalledWith("bot-tok", GUILD, ALICE, EDITOR_ROLE);
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("once approved and seated, a creator customer is GIVEN the editor role and KEEPS the creator role", async () => {
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
    store.users = [{ id: "ed_1", discordUserId: ALICE, ...customer }];
    const out = await provisionMemberChannels(configured(), raven([CREATOR_ROLE]), NOW);
    expect(out).toMatchObject({ editorRoleGranted: true });
    expect(restMock.addGuildMemberRole).toHaveBeenCalledTimes(1);
    expect(restMock.addGuildMemberRole).toHaveBeenCalledWith("bot-tok", GUILD, ALICE, EDITOR_ROLE);
    expect(restMock.removeGuildMemberRole).not.toHaveBeenCalled();
  });

  it("the SWEEP never strips an entitled role: a dual member holding both is zero writes", async () => {
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
    store.users = [{ id: "ed_1", discordUserId: ALICE, ...customer }];
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [raven([CREATOR_ROLE, EDITOR_ROLE])] });
    await runDiscordMemberProvisioning(NOW);
    expect(restMock.removeGuildMemberRole).not.toHaveBeenCalled();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("an editor-only seat (not a creator customer) still trades the creator role for the editor role", async () => {
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
    store.users = [{ id: "ed_1", discordUserId: ALICE, ...editorOnly }];
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [raven([CREATOR_ROLE])] });
    await runDiscordMemberProvisioning(NOW);
    expect(restMock.removeGuildMemberRole).toHaveBeenCalledWith("bot-tok", GUILD, ALICE, CREATOR_ROLE);
    expect(restMock.addGuildMemberRole).toHaveBeenCalledWith("bot-tok", GUILD, ALICE, EDITOR_ROLE);
  });
});

describe("REPRO: role writes per tick on a steady-state guild", () => {
  const CREATOR_ROLE = "777777777777777777";

  function bigGuild(n: number, opts: { withRole?: boolean } = {}) {
    return Array.from({ length: n }, (_, i) => ({
      user: { id: String(900000000000000000 + i), username: `m${i}` },
      // What the member ALREADY has. The listing returns this for free, which
      // is what makes the fix a read-nothing-extra fix.
      roles: opts.withRole ? [CREATOR_ROLE] : [],
    }));
  }

  /** Pre-provision every member so the tick is pure steady state. */
  function seedProvisioned(members: { user: { id: string } }[]) {
    (store.rows as Row[]).push(
      ...members.map((m, i) => ({
        id: `row-seed-${i}`,
        guildId: GUILD,
        discordUserId: m.user.id,
        userId: null,
        supportChannelId: `c-s-${i}`,
        editingChannelId: `c-e-${i}`,
        provisionedAt: new Date(0),
        failedAttempts: 0,
        lastError: null,
        firstSeenAt: new Date(0),
        lastSeenAt: new Date(0),
        leftAt: null,
      })) as Row[],
    );
  }

  beforeEach(() => {
    process.env.DISCORD_CREATOR_ROLE_ID = CREATOR_ROLE;
  });

  it("makes ZERO role writes when every member ALREADY holds the desired role", async () => {
    // THE CORE PROPERTY. "Idempotent at Discord" means the RESULT is the same;
    // it does not make the CALL free. A no-op PUT still costs a request and
    // still counts against a bucket shared with the user-facing membership
    // check, so a steady-state tick must write nothing at all.
    const members = bigGuild(100, { withRole: true });
    seedProvisioned(members);
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.addGuildMemberRole).toHaveBeenCalledTimes(0);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(0);
  });

  it("writes ONCE PER MEMBER MISSING THE ROLE, and never more than the per-tick cap", async () => {
    const members = bigGuild(100, { withRole: false });
    seedProvisioned(members);
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });

    await runDiscordMemberProvisioning(NOW);

    // Bounded. Before the fix this was 100 (and 1,000 on a 1,000-member guild,
    // every ten minutes, forever).
    expect(restMock.addGuildMemberRole.mock.calls.length).toBeLessThanOrEqual(
      MAX_ROLE_WRITES_PER_TICK,
    );
  });

  it("a 429 on a ROLE write stops the tick and persists the backoff", async () => {
    // Before the fix a role-grant failure was swallowed by returning `false`,
    // so a 429 never surfaced as a tick failure, never set the deadline, and
    // the next tick hit the same limited bucket again immediately.
    const members = bigGuild(20, { withRole: false });
    seedProvisioned(members);
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });
    restMock.addGuildMemberRole.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 5000, global: false },
    });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.stoppedReason).toMatch(/rate limited/i);
    // ONE attempt, not one per member: the bucket is guild-wide.
    expect(restMock.addGuildMemberRole).toHaveBeenCalledTimes(1);
    expect(cronLock.deadline).toBe(NOW.getTime() + 5000);
  });

  it("cannot starve the user-facing membership check: a limited tick makes no further calls", async () => {
    // The two systems share ONE bot token and ONE bucket, and `rate_limited` is
    // an INDETERMINATE state in the creator gate — so a reconciler that
    // exhausts the bucket silently degrades the join check for real people
    // signing up at that moment.
    const members = bigGuild(500, { withRole: false });
    seedProvisioned(members);
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });
    restMock.addGuildMemberRole.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 1000, global: true },
    });

    await runDiscordMemberProvisioning(NOW);
    const afterFirst = restMock.addGuildMemberRole.mock.calls.length;

    // The very next tick, still inside the window, must not touch Discord.
    const soon = new Date(NOW.getTime() + 500);
    const second = await runDiscordMemberProvisioning(soon);
    expect(second.stoppedReason).toMatch(/waiting out/i);
    expect(restMock.addGuildMemberRole.mock.calls.length).toBe(afterFirst);
    expect(restMock.listGuildMembers).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * REPRO — STALE PRIVILEGED ACCESS. The grant half of this system had no
 * revocation half at all: nothing anywhere removed a role once the grounds for
 * it ended.
 */
describe("REPRO: revoking a role whose grounds have ended", () => {
  const CREATOR_ROLE = "777777777777777777";

  beforeEach(() => {
    process.env.DISCORD_CREATOR_ROLE_ID = CREATOR_ROLE;
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
  });

  it("takes the EDITOR role back from someone who is no longer a Ripple editor", async () => {
    // They hold the editor role in Discord; the editors map (derived from
    // BrandTeamMember) no longer contains them. Nothing used to notice.
    const members = [{ user: { id: ALICE, username: "alice" }, roles: [EDITOR_ROLE] }];
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });
    (store.rows as Row[]).push({
      id: "row-1", guildId: GUILD, discordUserId: ALICE, userId: null,
      supportChannelId: "c1", editingChannelId: "c2", provisionedAt: new Date(0),
      failedAttempts: 0, lastError: null, firstSeenAt: new Date(0),
      lastSeenAt: new Date(0), leftAt: null,
    } as Row);
    store.editors = [];

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMemberRole).toHaveBeenCalledWith(
      "bot-tok", GUILD, ALICE, EDITOR_ROLE,
    );
  });

  it("takes the CREATOR role back from someone who becomes an editor", async () => {
    const members = [{ user: { id: ALICE, username: "alice" }, roles: [CREATOR_ROLE] }];
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: members });
    (store.rows as Row[]).push({
      id: "row-1", guildId: GUILD, discordUserId: ALICE, userId: null,
      supportChannelId: "c1", editingChannelId: "c2", provisionedAt: new Date(0),
      failedAttempts: 0, lastError: null, firstSeenAt: new Date(0),
      lastSeenAt: new Date(0), leftAt: null,
    } as Row);
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMemberRole).toHaveBeenCalledWith(
      "bot-tok", GUILD, ALICE, CREATOR_ROLE,
    );
    expect(restMock.addGuildMemberRole).toHaveBeenCalledWith(
      "bot-tok", GUILD, ALICE, EDITOR_ROLE,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE OVERWRITE REVOCATION PATH — the more serious half of the Codex review.
 *
 * A role in DISCORD_COMMUNITY_STAFF_ROLE_IDS got a read overwrite on every
 * private channel at CREATE time and nothing ever removed it, so removing a
 * role from the list changed only what NEW channels look like.
 */
describe("repairChannelOverwrites — taking staff access back", () => {
  const OLD_STAFF = "333333333333333333";
  const NEW_STAFF = "444444444444444444";

  function seedRow(i: number, discordUserId: string, touched: Date) {
    (store.rows as Row[]).push({
      id: `row-${i}`, guildId: GUILD, discordUserId, userId: null,
      supportChannelId: `sup-${i}`, editingChannelId: `edt-${i}`,
      provisionedAt: new Date(0), failedAttempts: 0, lastError: null,
      firstSeenAt: new Date(0), lastSeenAt: touched, leftAt: null,
    } as Row);
  }

  it("re-applies the CURRENT staff list, dropping a role that was removed from it", async () => {
    seedRow(1, ALICE, new Date(0));
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = NEW_STAFF;

    const out = await repairChannelOverwrites(configured(), 5, NOW);

    expect(out.repaired).toBe(2); // support + editing
    const sent = restMock.replaceChannelOverwrites.mock.calls[0][2] as Array<{ id: string }>;
    const ids = sent.map((o) => o.id);
    expect(ids).toContain(NEW_STAFF);
    // THE POINT: the role the owner removed is gone from the channel, not just
    // from the config that future channels are built from.
    expect(ids).not.toContain(OLD_STAFF);
  });

  /**
   * THE BACKFILL. ~15 editing channels already existed when the editor role was
   * added, and changing the CREATE path alone would never reach them. The
   * rotating repair is the backfill — no one-off script, and idempotent because
   * it PATCHes the full desired set from the same pure builder every tick.
   */
  it("backfills the editor role onto an EXISTING editing channel, and not onto the support channel", async () => {
    seedRow(1, ALICE, new Date(0));
    store.editors = []; // ALICE is a CREATOR here — the other case is below.
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;

    const out = await repairChannelOverwrites(configured(), 5, NOW);
    expect(out.repaired).toBe(2);

    const byChannel = new Map(
      restMock.replaceChannelOverwrites.mock.calls.map((c) => [
        c[1] as string,
        (c[2] as Array<{ id: string }>).map((o) => o.id),
      ]),
    );
    expect(byChannel.get("edt-1")).toContain(EDITOR_ROLE);
    expect(byChannel.get("sup-1")).not.toContain(EDITOR_ROLE);
    // Both stay private: the @everyone deny is still the first overwrite.
    for (const ids of byChannel.values()) expect(ids[0]).toBe(GUILD);
  });

  /**
   * THE CORRECTION TO #1459. Both rooms are kind "editing", so granting on kind
   * alone let every editor read every other editor's private admin room. The
   * repair PATCHes the FULL desired set (not a merge), so tightening the
   * builder actively REMOVES the over-broad grant from channels that already
   * have it — asserted here rather than assumed, because a repair that only
   * ever added would leave it in place forever.
   */
  it("does NOT put the editor role on a RIPPLE EDITOR's own editing channel, and strips it if present", async () => {
    seedRow(1, ALICE, new Date(0));
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;

    const out = await repairChannelOverwrites(configured(), 5, NOW);
    expect(out.repaired).toBe(2);

    for (const call of restMock.replaceChannelOverwrites.mock.calls) {
      const ids = (call[2] as Array<{ id: string }>).map((o) => o.id);
      expect(ids).not.toContain(EDITOR_ROLE);
      // Still their room, and still private.
      expect(ids).toContain(ALICE);
      expect(ids[0]).toBe(GUILD);
    }
  });

  it("ignores a stale non-editor snapshot when repairing a promoted editor's private room", async () => {
    seedRow(1, ALICE, new Date(0)); store.editors=[{userId:"ed_1",discordUserId:ALICE}];
    await repairChannelOverwrites(configured(),5,NOW,new Map());
    for(const call of restMock.replaceChannelOverwrites.mock.calls) expect((call[2] as Array<{id:string}>).some(o=>o.id===EDITOR_ROLE)).toBe(false);
  });
  it("does not patch a channel mapping removed after the rotation snapshot", async () => {
    seedRow(1,ALICE,new Date(0));prismaMock.discordMemberProvision.findUnique.mockResolvedValueOnce(null);
    expect((await repairChannelOverwrites(configured(),5,NOW)).repaired).toBe(0);
    expect(restMock.replaceChannelOverwrites).not.toHaveBeenCalled();
  });

  it("adds nothing when DISCORD_EDITOR_ROLE_ID is unset — the repair is unchanged", async () => {
    seedRow(1, ALICE, new Date(0));
    delete process.env.DISCORD_EDITOR_ROLE_ID;

    const config = configured();
    await repairChannelOverwrites(config, 5, NOW);
    for (const call of restMock.replaceChannelOverwrites.mock.calls) {
      expect((call[2] as Array<{ id: string }>).map((o) => o.id)).toEqual([
        GUILD, ALICE, STAFF, ...(config.botUserId ? [config.botUserId] : []),
      ]);
    }
  });

  it("is BOUNDED per tick and rotates, so cost is constant rather than per-member", async () => {
    for (let i = 0; i < 20; i++) seedRow(i, `90000000000000000${i}`, new Date(i));
    const out = await repairChannelOverwrites(configured(), 3, NOW);
    // 3 rows x 2 channels. Never 20, and never proportional to the guild.
    expect(out.repaired).toBe(6);
    expect(restMock.replaceChannelOverwrites).toHaveBeenCalledTimes(6);
  });

  it("a repair failure does not pin the rotation — the NEXT tick still advances with no per-row cursor to unstick", async () => {
    // The unbounded-retry shape: one deleted channel, or one above the bot in
    // the role hierarchy, must not pin the cursor and starve every other row.
    // (Was asserted via `touchRow`'s `lastSeenAt` write; the fixed rotation
    // is purely time-derived, so there is no per-row write left to assert —
    // the property is now "the next tick's window moved on its own".)
    seedRow(1, ALICE, new Date(0));
    seedRow(2, BOB, new Date(1));
    restMock.replaceChannelOverwrites.mockResolvedValueOnce({
      ok: false,
      failure: { kind: "forbidden", message: "no" },
    });

    const first = await repairChannelOverwrites(configured(), 5, NOW);
    expect(first.repaired).toBe(0); // failed on the very first channel touched

    restMock.replaceChannelOverwrites.mockResolvedValue({ ok: true, value: null });
    restMock.replaceChannelOverwrites.mockClear();
    const second = await repairChannelOverwrites(
      configured(),
      5,
      new Date(NOW.getTime() + REPAIR_ROTATION_TICK_MS),
    );
    // Nothing had to be written to "unstick" the cursor — the clock alone
    // moved the window forward, and this tick actually did work.
    expect(second.repaired).toBeGreaterThan(0);
  });

  it("REPRO (E-2): does NOT collapse to the same 5 rows forever when every row's lastSeenAt/updatedAt is bumped on every tick", async () => {
    // This is exactly what `provisionMemberChannels`'s per-member upsert does
    // in production: it runs for EVERY member before the repair step, so
    // every row's cursor moves together on every tick. An `updatedAt`/
    // `lastSeenAt`-ordered cursor collapses to a fixed tie-break order (here,
    // insertion order) and repairs the SAME rows forever; the fix must not.
    const ROW_COUNT = 20;
    for (let i = 0; i < ROW_COUNT; i++) {
      seedRow(i, `9000000000000000${String(i).padStart(2, "0")}`, new Date(0));
    }

    const repairedRowIndices = new Set<number>();
    let tick = NOW.getTime();
    for (let t = 0; t < 8; t++) {
      // Simulate provisionMemberChannels touching EVERY row before this
      // tick's repair step runs — the actual production ordering.
      for (const row of store.rows as Row[]) row.lastSeenAt = new Date(tick);

      restMock.replaceChannelOverwrites.mockClear();
      await repairChannelOverwrites(configured(), 5, new Date(tick));
      for (const call of restMock.replaceChannelOverwrites.mock.calls) {
        const channelId = call[1] as string;
        const m = /^(?:sup|edt)-(\d+)$/.exec(channelId);
        if (m) repairedRowIndices.add(Number(m[1]));
      }

      tick += REPAIR_ROTATION_TICK_MS;
    }

    // The bug: with the old `updatedAt asc` cursor this stays at 5 (rows
    // 0-4) forever. The fix must actually rotate through the guild.
    expect(repairedRowIndices.size).toBeGreaterThan(5);
  });

  it("a 429 during repair stops the tick and persists the backoff", async () => {
    seedRow(1, ALICE, new Date(0));
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
    restMock.replaceChannelOverwrites.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 7000, global: false },
    });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.stoppedReason).toMatch(/rate limited/i);
    expect(cronLock.deadline).toBe(NOW.getTime() + 7000);
  });

  it("does NOT run when the tick already stopped — it never spends a limited bucket", async () => {
    seedRow(1, ALICE, new Date(0));
    restMock.listGuildMembers.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 3000, global: true },
    });

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.replaceChannelOverwrites).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ WHAT IS DELIBERATELY RETAINED, PINNED SO IT IS A DECISION AND NOT AN
 * OVERSIGHT (the coordinator asked for exactly this).
 *
 * Two grants are NOT revoked, and the reasoning is recorded here rather than
 * only in prose, so changing either one has to argue with a red test.
 */
describe("RETAINED BY DECISION: what leaving does NOT take away", () => {
  it("a member who LEAVES keeps their channels and their member overwrite", async () => {
    // The channel holds a support transcript that is routinely the only record
    // of what was promised to a creator, and deleting it is unrecoverable.
    // Retaining the overwrite is SAFE BY CONSTRUCTION rather than by trust: a
    // person who is not in the guild cannot see any channel in it, overwrite or
    // not. If they rejoin, they land back in their own history.
    (store.rows as Row[]).push({
      id: "row-1", guildId: GUILD, discordUserId: ALICE, userId: null,
      supportChannelId: "c1", editingChannelId: "c2", provisionedAt: new Date(0),
      failedAttempts: 0, lastError: null, firstSeenAt: new Date(0),
      lastSeenAt: new Date(0), leftAt: null,
    } as Row);

    await markDepartedMembers(GUILD, [], NOW);

    const row = (store.rows as Row[]).find((r) => r.id === "row-1");
    expect(row?.leftAt).toEqual(NOW);
    // Nothing in Discord was touched.
    expect(restMock.replaceChannelOverwrites).not.toHaveBeenCalled();
    expect(restMock.removeGuildMemberRole).not.toHaveBeenCalled();
    expect(row?.supportChannelId).toBe("c1");
  });

  it("a DEPARTED member's role is not chased down after they leave", async () => {
    // Discord removes every role when someone leaves the guild, so there is
    // nothing to revoke; issuing a DELETE for a non-member would be a wasted
    // request against the shared bucket and would 404.
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
    (store.rows as Row[]).push({
      id: "row-1", guildId: GUILD, discordUserId: ALICE, userId: null,
      supportChannelId: "c1", editingChannelId: "c2", provisionedAt: new Date(0),
      failedAttempts: 0, lastError: null, firstSeenAt: new Date(0),
      lastSeenAt: new Date(0), leftAt: null,
    } as Row);

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMemberRole).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * TWO CHANNELS, TWO CATEGORIES (owner, 2026-08-15: *"when the creator onboards
 * onto the discord they shuold get thier private support chat and their editor
 * chat"*, with the editor chat in its own category).
 *
 * ⚠️ THREE SIMILARLY-NAMED CATEGORIES EXIST and getting them wrong is a
 * privacy incident, not a cosmetic slip: a creator's editing channel filed
 * into the EDITORS' category would put a customer's room among staff rooms.
 * Every one of the six member-kind combinations is pinned.
 */
describe("channel categories: creator support vs creator editor-chat vs editors' own", () => {
  it("a CREATOR's support chat goes to Ripple-Creator and their editor chat to Editor-chats", async () => {
    await provisionMemberChannels(configured(), member(BOB), NOW, new Map());

    const byName = Object.fromEntries(
      restMock.createGuildChannel.mock.calls.map((c) => [
        (c[2] as { name: string }).name.split("-")[0],
        (c[2] as { parent_id?: string }).parent_id,
      ]),
    );
    expect(byName.support).toBe(MEMBER_CATEGORY);
    expect(byName.editing).toBe(CREATOR_EDITOR_CHAT_CATEGORY);
    // THE TRAP: the creator's editing channel must NOT land in the editors'
    // own category, which is where staff rooms live.
    expect(byName.editing).not.toBe(EDITOR_CATEGORY);
  });

  it("a RIPPLE EDITOR's own pair both stay in the editors' category", async () => {
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
    process.env.DISCORD_EDITOR_ROLE_ID = EDITOR_ROLE;
    store.editors = [{ userId: "ed_1", discordUserId: ALICE }];

    await provisionMemberChannels(
      configured(),
      member(ALICE),
      NOW,
      new Map([[ALICE, "ed_1"]]),
    );

    for (const call of restMock.createGuildChannel.mock.calls) {
      expect((call[2] as { parent_id?: string }).parent_id).toBe(EDITOR_CATEGORY);
    }
  });

  it("REFUSES BOTH when the creator editor-chat category is unset — never half a pair", async () => {
    // Half a pair is worse than none: the creator sees one channel and assumes
    // that is all they get, so the missing one is never reported.
    delete process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID;

    const out = await provisionMemberChannels(configured(), member(BOB), NOW, new Map());

    expect(out.status).toBe("skipped");
    expect((out as { reason: string }).reason).toContain(
      "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
    );
    // NOTHING was created, not even the support channel whose category IS set.
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
  });

  it("REFUSES BOTH when the support category is unset", async () => {
    delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID;

    const out = await provisionMemberChannels(configured(), member(BOB), NOW, new Map());

    expect(out.status).toBe("skipped");
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
  });

  it("a refusal does not count as a failure — nothing is wrong with this member", async () => {
    delete process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID;
    await provisionMemberChannels(configured(), member(BOB), NOW, new Map());
    const row = (store.rows as Row[]).find((r) => r.discordUserId === BOB);
    expect(row?.failedAttempts).toBe(0);
    expect(row?.provisionedAt).toBeNull();
  });

  it("resolves all six combinations from ONE function", () => {
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CATEGORY;
    const cfg = configured();
    expect(resolveChannelCategoryId(cfg, "support", false)).toBe(MEMBER_CATEGORY);
    expect(resolveChannelCategoryId(cfg, "editing", false)).toBe(CREATOR_EDITOR_CHAT_CATEGORY);
    expect(resolveChannelCategoryId(cfg, "support", true)).toBe(EDITOR_CATEGORY);
    expect(resolveChannelCategoryId(cfg, "editing", true)).toBe(EDITOR_CATEGORY);

    delete process.env.DISCORD_EDITOR_CATEGORY_ID;
    expect(resolveChannelCategoryId(cfg, "support", true)).toBeNull();
    expect(resolveChannelCategoryId(cfg, "editing", true)).toBeNull();
  });
});

/**
 * ═══ CATEGORY OVERFLOW, AT THE SWEEP ═══════════════════════════════════════
 *
 * Discord caps a category at 50 channels. On 2026-08-23 the owner's support and
 * editing categories were both 50/50, five real members got no channels at all
 * (one of them half provisioned), and the alert stayed open for days. The owner
 * had already created replacement categories and set the `_2` variables — and
 * `main` had no code that read them.
 *
 * Every test below fails against the pre-fix behaviour EXCEPT the two that
 * pin the degrade paths, which is the point: no listing and no `_2` must both
 * be indistinguishable from today.
 */
const SUPPORT_CATEGORY_2 = "555555555555555555";
const EDITING_CATEGORY_2 = "444444444444444444";

/** `n` channels filed under `parent`, as `GET /guilds/{id}/channels` returns them. */
function filled(parent: string, n: number) {
  const out: Array<{ id: string; type: number; parent_id: string | null }> = [
    { id: `cat-${parent}`, type: 4, parent_id: null },
  ];
  for (let i = 0; i < n; i++) out.push({ id: `${parent}-${i}`, type: 0, parent_id: parent });
  return out;
}

/** The category each `createGuildChannel` call was told to file into. */
function parents() {
  return restMock.createGuildChannel.mock.calls.map((c) => c[2].parent_id);
}

describe("category overflow", () => {
  it("files into the FIRST category while it still has room", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_CATEGORY_2;
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: filled(MEMBER_CATEGORY, 49),
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.provisioned).toBe(1);
    expect(parents()[0]).toBe(MEMBER_CATEGORY);
  });

  it("⛳ THE PRODUCTION BUG: rolls into _2 when the first category is at 50", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_CATEGORY_2;
    process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2 = EDITING_CATEGORY_2;
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: [...filled(MEMBER_CATEGORY, 50), ...filled(CREATOR_EDITOR_CHAT_CATEGORY, 50)],
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary).toMatchObject({ provisioned: 1, failed: 0, capacityBlocked: 0 });
    expect(parents()).toEqual([SUPPORT_CATEGORY_2, EDITING_CATEGORY_2]);
  });

  it("counts the channels IT creates, so a run of members spills over mid-tick", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_CATEGORY_2;
    process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2 = EDITING_CATEGORY_2;
    // One slot left in each first category, and two members needing one each.
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: [...filled(MEMBER_CATEGORY, 49), ...filled(CREATOR_EDITOR_CHAT_CATEGORY, 49)],
    });
    restMock.listGuildMembers.mockResolvedValue({
      ok: true,
      value: [member(ALICE), member(BOB)],
    });

    await runDiscordMemberProvisioning(NOW);

    expect(parents()).toEqual([
      MEMBER_CATEGORY,
      CREATOR_EDITOR_CHAT_CATEGORY,
      // Alice took the last slot in each; Bob must not be measured against the
      // snapshot from before her.
      SUPPORT_CATEGORY_2,
      EDITING_CATEGORY_2,
    ]);
  });

  it("makes ONE channel-listing call per tick, never one per member", async () => {
    restMock.listGuildMembers.mockResolvedValue({
      ok: true,
      value: [member(ALICE), member(BOB)],
    });

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.listGuildChannels).toHaveBeenCalledTimes(1);
  });

  it("refuses LEGIBLY, without attempting, when every category is full", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_CATEGORY_2;
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: [...filled(MEMBER_CATEGORY, 50), ...filled(SUPPORT_CATEGORY_2, 50)],
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.capacityBlocked).toBe(1);
    // NOT a failure: nothing is wrong with this member, so nothing is parked.
    expect(summary.failed).toBe(0);
    expect((store.rows as Row[])[0].failedAttempts).toBe(0);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    // And the alert an operator reads names the exact variable to add.
    expect(summary.stoppedReason).toContain("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3");
    expect(summary.stoppedReason).toContain("50-channel");
  });

  it("refuses legibly at the 500-per-GUILD ceiling, and says overflow will not help", async () => {
    // 499 channels, and this member needs two. Categories have plenty of room:
    // the guild does not.
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: [...filled(MEMBER_CATEGORY, 40), ...filled("elsewhere", 457)],
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.channelsUsed).toBe(499);
    expect(summary.capacityBlocked).toBe(1);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(summary.stoppedReason).toContain("500-channel ceiling");
    expect(summary.stoppedReason).toContain("does NOT raise this");
  });

  it("gives a HALF-PROVISIONED row its missing channel, in the overflow category", async () => {
    process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2 = EDITING_CATEGORY_2;
    // Exactly the stranded shape: support created, editing lost to a full
    // category, the row parked on the 400 nobody could read.
    store.rows = [
      {
        id: "row-half",
        guildId: GUILD,
        discordUserId: ALICE,
        userId: null,
        supportChannelId: "chan-existing",
        editingChannelId: null,
        provisionedAt: null,
        failedAttempts: 0,
        lastError: "unavailable: [HTTP 400] Invalid Form Body (code 50035)",
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        leftAt: null,
      } satisfies Row,
    ];
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: filled(CREATOR_EDITOR_CHAT_CATEGORY, 50),
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.provisioned).toBe(1);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
    expect(parents()).toEqual([EDITING_CATEGORY_2]);
    const row = (store.rows as Row[])[0];
    expect(row.supportChannelId).toBe("chan-existing");
    expect(row.editingChannelId).toBeTruthy();
    expect(row.provisionedAt).toEqual(NOW);
  });

  it("DEGRADES to today's behaviour when the channel listing fails", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_CATEGORY_2;
    restMock.listGuildChannels.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "no" },
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    // A read we could not make is never a reason to deny somebody a channel.
    expect(summary).toMatchObject({ provisioned: 1, capacityBlocked: 0 });
    expect(summary.channelsUsed).toBeUndefined();
    expect(parents()).toEqual([MEMBER_CATEGORY, CREATOR_EDITOR_CHAT_CATEGORY]);
  });

  it("ends the tick on a 429 from the channel listing, like every other rate limit", async () => {
    restMock.listGuildChannels.mockResolvedValue({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 5000, global: false, message: "slow down" },
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.provisioned).toBe(0);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(summary.stoppedReason).toContain("rate limited");
    expect(await getRetryDeadline("discord-member-provision")).toBe(NOW.getTime() + 5000);
  });

  it("with NO _2 set, behaves exactly as before even at 50/50", async () => {
    restMock.listGuildChannels.mockResolvedValue({
      ok: true,
      value: filled(MEMBER_CATEGORY, 50),
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [member(ALICE)] });

    const summary = await runDiscordMemberProvisioning(NOW);

    // The only honest answer with a single configured category: refuse, and say
    // which variable would fix it. Nothing is parked.
    expect(summary.capacityBlocked).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.stoppedReason).toContain("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2");
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));

vi.mock("@/lib/discord/create-owned-channel", () => ({ createOwnedChannel: async (config: {botToken:string;guildId:string}, _id:string, rowId:string, field:string, _editor:boolean, payload:unknown) => {
  const rest = await import("@/lib/discord/rest"); const {prisma} = await import("@/lib/prisma");
  const result = await rest.createGuildChannel(config.botToken, config.guildId, payload as never);
  if(result.ok) await prisma.discordMemberProvision.update({where:{id:rowId},data:{[field]:result.value.id}});
  return result;
} }));

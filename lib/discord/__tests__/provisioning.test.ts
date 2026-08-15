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
  seq: 0,
}));

const { prismaMock, restMock } = vi.hoisted(() => {
  const key = (g: string, d: string) => `${g}::${d}`;
  return {
    prismaMock: {
      discordMemberProvision: {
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
        findMany: vi.fn(async ({ where }: never) => {
          const w = where as { guildId: string; leftAt: null };
          return (store.rows as Row[])
            .filter((r) => r.guildId === w.guildId && r.leftAt === null)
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
      user: {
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
      createGuildChannel: vi.fn(),
      postChannelMessage: vi.fn(),
      // ⚠️ MUST BE MOCKED. `vi.mock("../rest")` below spreads the REAL module,
      // so a call this suite forgot to override would reach the live Discord
      // API through the real `fetch`.
      addGuildMemberRole: vi.fn(),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  listGuildMembers: restMock.listGuildMembers,
  createGuildChannel: restMock.createGuildChannel,
  postChannelMessage: restMock.postChannelMessage,
  addGuildMemberRole: restMock.addGuildMemberRole,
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
  provisionMemberChannels,
  markDepartedMembers,
  fetchAllGuildMembers,
  MAX_PROVISION_ATTEMPTS,
  MAX_PROVISIONS_PER_TICK,
} from "../provisioning";
import { getDiscordProvisioningConfig } from "../community-config";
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
// Declared up here (they were local to the editor-role block) because the
// default fixture now needs a member category — see the beforeEach.
const NOW = new Date("2026-08-03T09:00:00.000Z");

let savedEnv: Record<string, string | undefined>;

function member(id: string, name = "Alex") {
  return { user: { id, username: name } };
}

function configured() {
  const cfg = getDiscordProvisioningConfig();
  if (!cfg.configured) throw new Error(`expected configured: ${cfg.missing.join(",")}`);
  return cfg.value;
}

let channelSeq = 0;

beforeEach(() => {
  vi.clearAllMocks();
  store.rows = [];
  store.users = [];
  store.editors = [];
  store.seq = 0;
  channelSeq = 0;
  cronLock.deadline = 0;
  savedEnv = {
    DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
    DISCORD_COMMUNITY_GUILD_ID: process.env.DISCORD_COMMUNITY_GUILD_ID,
    DISCORD_COMMUNITY_STAFF_ROLE_IDS: process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS,
    DISCORD_COMMUNITY_MEMBER_CATEGORY_ID: process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID,
    DISCORD_EDITOR_ROLE_ID: process.env.DISCORD_EDITOR_ROLE_ID,
    DISCORD_EDITOR_CATEGORY_ID: process.env.DISCORD_EDITOR_CATEGORY_ID,
    DISCORD_CREATOR_ROLE_ID: process.env.DISCORD_CREATOR_ROLE_ID,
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
  delete process.env.DISCORD_EDITOR_ROLE_ID;
  delete process.env.DISCORD_EDITOR_CATEGORY_ID;
  delete process.env.DISCORD_CREATOR_ROLE_ID;

  restMock.createGuildChannel.mockImplementation(async () => ({
    ok: true,
    value: { id: `chan-${++channelSeq}` },
  }));
  restMock.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "m1" } });
  restMock.addGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("a first-time member gets exactly two private channels", () => {
  it("creates a support channel and an editing channel", async () => {
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW);
    expect(out).toEqual({ status: "created", editorRoleGranted: false });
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
    expect(again).toEqual({ status: "already", editorRoleGranted: false });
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
    expect(rejoin).toEqual({ status: "already", editorRoleGranted: false });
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
});

describe("failures are bounded, not retried forever", () => {
  it("counts a failure and records why", async () => {
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "Missing Permissions" },
    });
    await provisionMemberChannels(configured(), member(ALICE), NOW);
    const row = (store.rows as Row[])[0];
    expect(row.failedAttempts).toBe(1);
    expect(row.lastError).toContain("forbidden");
  });

  it("parks a poison row after MAX_PROVISION_ATTEMPTS", async () => {
    restMock.createGuildChannel.mockResolvedValue({
      ok: false,
      failure: { kind: "unavailable", message: "no" },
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

    expect(out).toEqual({ status: "created", editorRoleGranted: true });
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

  it("grants NOTHING to a member who is not a Ripple editor", async () => {
    const out = await provisionMemberChannels(configured(), member(BOB), NOW, editors());

    expect(out).toEqual({ status: "created", editorRoleGranted: false });
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
    // …and their channels stay in the ordinary member category.
    for (const call of restMock.createGuildChannel.mock.calls) {
      expect(call[2].parent_id).toBe(MEMBER_CATEGORY);
    }
  });

  it("⚠️ STILL GRANTS THE ROLE TO AN EDITOR WHOSE CHANNELS ALREADY EXIST", async () => {
    // Somebody joins the Discord in March and is made an editor in August. The
    // provisioning half has nothing left to do for them — and a role granted
    // only during first provisioning would never reach them at all.
    await provisionMemberChannels(configured(), member(ALICE), NOW, new Map());
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();

    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
    expect(out).toEqual({ status: "already", editorRoleGranted: true });
    expect(restMock.addGuildMemberRole).toHaveBeenCalledTimes(1);
  });

  it("does nothing at all when DISCORD_EDITOR_ROLE_ID is unset — never guesses", async () => {
    delete process.env.DISCORD_EDITOR_ROLE_ID;
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());
    expect(out).toEqual({ status: "created", editorRoleGranted: false });
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("a FAILED role grant does not cost the editor their channels", async () => {
    // The realistic failure: the bot's role sits below the editor role, so
    // Discord answers 403 forever. That is an operator problem and must not
    // deny somebody the support channel they came for.
    restMock.addGuildMemberRole.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "Missing Permissions" },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await provisionMemberChannels(configured(), member(ALICE), NOW, editors());

    expect(out).toEqual({ status: "created", editorRoleGranted: false });
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(2);
  });

  it("the SWEEP loads the editor set once and reports how many were granted", async () => {
    restMock.listGuildMembers.mockResolvedValueOnce({
      ok: true,
      value: [member(ALICE), member(BOB)],
    });
    restMock.listGuildMembers.mockResolvedValue({ ok: true, value: [] });

    const summary = await runDiscordMemberProvisioning(NOW);
    expect(summary.provisioned).toBe(2);
    expect(summary.editorRolesGranted).toBe(1);
    // ONE query for the whole tick, not one per member.
    expect(prismaMock.brandTeamMember.findMany).toHaveBeenCalledTimes(1);
  });
});

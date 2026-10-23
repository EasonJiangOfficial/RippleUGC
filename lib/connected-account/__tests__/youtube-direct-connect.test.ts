/**
 * The in-place Post for Me → YOUTUBE_DIRECT conversion
 * (lib/connected-account/youtube-direct-connect.ts).
 *
 * A small in-memory ConnectedAccount table stands in for Postgres, with the
 * table's real unique key (userId, platform, platformUserId), so "same row"
 * and "other user" are behaviour, not argument matching. The real-Postgres
 * version is __tests__/qa/publishing/yt-direct-migration.db.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Row = Record<string, unknown> & {
  id: string;
  userId: string;
  platform: string;
  platformUserId: string;
};

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  locks: [] as string[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const key = (w: { userId: string; platform: string; platformUserId: string }) =>
    (r: Row) =>
      r.userId === w.userId && r.platform === w.platform && r.platformUserId === w.platformUserId;
  const tx = {
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      db.locks.push(strings.join("?") + " | " + values.join(","));
      return 1;
    },
    connectedAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        db.rows.find(
          (r) =>
            r.platform === where.platform &&
            r.platformUserId === where.platformUserId &&
            (r.disconnectedAt ?? null) === null &&
            r.userId !== (where.userId as { not: string }).not,
        ) ?? null,
      findUnique: async ({ where }: { where: { userId_platform_platformUserId: never } }) => {
        // A copy, like Prisma: a later write must not mutate what was read.
        const r = db.rows.find(key(where.userId_platform_platformUserId));
        return r ? { ...r } : null;
      },
      upsert: async ({ where, create, update }: Record<string, never>) => {
        const found = db.rows.find(key((where as Record<string, never>).userId_platform_platformUserId));
        if (found) {
          for (const [k, v] of Object.entries(update as Record<string, unknown>)) {
            if (v !== undefined) found[k] = v;
          }
          return { ...found };
        }
        const row = { id: `new_${++db.seq}`, ...(create as Record<string, unknown>) } as Row;
        db.rows.push(row);
        return { ...row };
      },
    },
  };
  return { prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});

import { saveYouTubeDirectConnection } from "@/lib/connected-account/youtube-direct-connect";
import { decrypt } from "@/lib/encrypt";

const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";

function pfmRow(over: Partial<Row> = {}): Row {
  return {
    id: "ca_pfm_yt",
    userId: "u1",
    platform: "YOUTUBE",
    platformUserId: CHANNEL,
    username: "Old Title",
    provider: "POST_FOR_ME",
    providerAccountId: "spc_123",
    providerPlatformSlug: "youtube",
    accessToken: "gcm:placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    campaignId: "camp_1",
    needsReauthAt: new Date("2026-10-01T00:00:00Z"),
    disconnectedAt: null,
    ...over,
  };
}

const connect = (over: Partial<Parameters<typeof saveYouTubeDirectConnection>[0]> = {}) =>
  saveYouTubeDirectConnection({
    userId: "u1",
    channelId: CHANNEL,
    username: "My Channel",
    accessToken: "ya29.access",
    refreshToken: "1//refresh",
    expiresIn: 3600,
    campaignId: null,
    ...over,
  });

beforeEach(() => {
  db.rows = [];
  db.locks = [];
  db.seq = 0;
  vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("saveYouTubeDirectConnection", () => {
  it("converts the creator's Post for Me row IN PLACE: same id, YOUTUBE_DIRECT, deal kept", async () => {
    db.rows.push(pfmRow());
    const res = await connect();

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(db.rows).toHaveLength(1);
    expect(res.account.id).toBe("ca_pfm_yt");
    expect(res.convertedFrom).toBe("POST_FOR_ME");
    const row = db.rows[0];
    expect(row.provider).toBe("YOUTUBE_DIRECT");
    expect(row.campaignId).toBe("camp_1");
    expect(row.username).toBe("My Channel");
    expect(row.needsReauthAt).toBeNull();
    // Kept on purpose: the PFM recovery cron and the retry engine use it to
    // settle a target that was mid-publish on Post for Me at the switch.
    expect(row.providerAccountId).toBe("spc_123");
  });

  it("stores both tokens AES-256-GCM encrypted (lib/encrypt), never plaintext", async () => {
    db.rows.push(pfmRow());
    await connect();
    const row = db.rows[0];
    expect(String(row.accessToken)).toMatch(/^gcm:/);
    expect(String(row.refreshToken)).toMatch(/^gcm:/);
    expect(row.accessToken).not.toContain("ya29.access");
    expect(decrypt(String(row.accessToken))).toBe("ya29.access");
    expect(decrypt(String(row.refreshToken))).toBe("1//refresh");
    expect((row.tokenExpiresAt as Date).getTime()).toBeGreaterThan(Date.now() + 3500_000);
  });

  it("keeps the stored refresh token when Google omits one on a repeat consent", async () => {
    db.rows.push(pfmRow({ provider: "YOUTUBE_DIRECT", refreshToken: "gcm:kept" }));
    const res = await connect({ refreshToken: undefined });
    expect(db.rows[0].refreshToken).toBe("gcm:kept");
    expect(res.ok && res.convertedFrom).toBe(null);
  });

  it("refuses a channel live on ANOTHER user, writing nothing", async () => {
    db.rows.push(pfmRow({ id: "ca_other", userId: "u2" }));
    const res = await connect();
    expect(res).toEqual({ ok: false, reason: "account_in_use" });
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].provider).toBe("POST_FOR_ME");
  });

  it("another user's DISCONNECTED row does not block, and is never touched", async () => {
    db.rows.push(pfmRow({ id: "ca_other", userId: "u2", disconnectedAt: new Date() }));
    const res = await connect();
    expect(res.ok).toBe(true);
    expect(db.rows).toHaveLength(2);
    expect(db.rows[0]).toMatchObject({ id: "ca_other", provider: "POST_FOR_ME" });
  });

  it("reactivates a soft-disconnected row of the same creator instead of minting a second", async () => {
    db.rows.push(pfmRow({ disconnectedAt: new Date() }));
    await connect();
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].disconnectedAt).toBeNull();
  });

  it("creates a new row for a channel the creator never had", async () => {
    const res = await connect({ campaignId: "camp_9" });
    expect(res.ok && res.convertedFrom).toBe(null);
    expect(db.rows).toEqual([
      expect.objectContaining({ provider: "YOUTUBE_DIRECT", campaignId: "camp_9", platformUserId: CHANNEL }),
    ]);
  });

  it("serialises on a per-channel advisory lock inside the transaction", async () => {
    await connect();
    expect(db.locks).toHaveLength(1);
    expect(db.locks[0]).toContain("pg_advisory_xact_lock");
    expect(db.locks[0]).toContain(CHANNEL);
  });
});

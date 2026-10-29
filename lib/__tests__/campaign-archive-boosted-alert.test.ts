/**
 * ⛳ ARCHIVING A BOOSTED UGC DEAL RAISES AN ALERT (owner, 2026-09-06:
 * *"yeah raise alert for partner"*).
 *
 * This is the ADMIN half of that ruling. The PARTNER half — deleting the deal's
 * queued rows out of the staff handoff Sheet, which is the surface a partner
 * actually works from — is a sweep, and it has its own suite
 * (lib/sheets/__tests__/handoff-archived-retraction.test.ts). Both, not either.
 *
 * The seam being pinned is a write path, so the questions are docs/METHOD.md's:
 * two archives at once, death between the archive write and the alert, and a
 * retry after a partial success. Each is a test below, not a comment.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => recordAlertMock(...a),
  resolveAlert: vi.fn(),
}));

import { archiveCampaign, reconcileDowngrade } from "@/lib/campaign-archive";

type CampaignRow = {
  id: string;
  name: string;
  userId: string;
  fulfilment: string | null;
  archivedAt: Date | null;
};

/**
 * A mock Prisma that ACTUALLY ENFORCES `archivedAt: null` on the archive write,
 * because that narrowing IS the two-archives-at-once guard — a mock that
 * reported `count: 1` unconditionally would make the guard untestable.
 */
function makeDb(rows: CampaignRow[]) {
  const client = {
    user: {
      findUnique: vi.fn().mockResolvedValue({ plan: "PRO", trialEndsAt: null }),
    },
    campaign: {
      count: vi.fn().mockResolvedValue(rows.filter((r) => r.archivedAt === null).length),
      findMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
        const where = args.where ?? {};
        const ids = (where.id as { in?: string[] } | undefined)?.in;
        return rows.filter((row) => {
          if (ids && !ids.includes(row.id)) return false;
          if ("archivedAt" in where && where.archivedAt === null && row.archivedAt !== null) {
            return false;
          }
          if ("fulfilment" in where && where.fulfilment !== row.fulfilment) return false;
          return true;
        });
      }),
      updateMany: vi.fn(async (args: {
        where: { id?: string | { in: string[] }; archivedAt?: unknown };
        data: { archivedAt: Date };
      }) => {
        const target = args.where.id;
        const ids =
          typeof target === "string" ? [target] : (target?.in ?? []);
        let count = 0;
        for (const row of rows) {
          if (!ids.includes(row.id)) continue;
          // The real WHERE carries `archivedAt: null`. Honour it — this is what
          // makes exactly one of two concurrent archives win.
          if (args.where.archivedAt === null && row.archivedAt !== null) continue;
          row.archivedAt = args.data.archivedAt;
          count += 1;
        }
        return { count };
      }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    driveWatchFolder: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(client)),
  };
  return client;
}

const asDb = (db: ReturnType<typeof makeDb>) =>
  db as unknown as Parameters<typeof archiveCampaign>[3];

function boosted(id: string, name: string): CampaignRow {
  return { id, name, userId: "u1", fulfilment: "BOOSTED", archivedAt: null };
}
function normal(id: string, name: string): CampaignRow {
  return { id, name, userId: "u1", fulfilment: "NORMAL", archivedAt: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  recordAlertMock.mockResolvedValue(undefined);
});

describe("archiveCampaign raises the boosted-archive alert", () => {
  it("⛳ a BOOSTED deal alerts, entity-scoped, at a severity the digest mails", async () => {
    const db = makeDb([boosted("c1", "Summer push")]);

    expect(await archiveCampaign("u1", "c1", "MANUAL", asDb(db))).toEqual({ ok: true });

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const alert = recordAlertMock.mock.calls[0][0];
    expect(alert).toMatchObject({
      // ERROR, not WARN: the health digest only mails CRITICAL + ERROR, and a
      // WARN row never leaves the inbox (see its sibling
      // CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH).
      severity: "ERROR",
      code: "CAMPAIGN_BOOSTED_ARCHIVED",
      // Entity-scoped = the dedupe key. Two alerts for the same deal fold into
      // ONE SystemAlert row rather than two.
      entityType: "Campaign",
      entityId: "c1",
    });
    expect(alert.message).toContain("Summer push");
    // Vocabulary (owner 2026-09-05): "boosted UGC deal", never "premium".
    expect(alert.message).not.toMatch(/premium/i);
  });

  it("⛔ a NORMAL deal alerts NOTHING — there is no partner to tell", async () => {
    const db = makeDb([normal("c1", "Ordinary deal")]);
    await archiveCampaign("u1", "c1", "MANUAL", asDb(db));
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("an alert failure NEVER fails an archive that already committed", async () => {
    const db = makeDb([boosted("c1", "Summer push")]);
    db.campaign.findMany.mockRejectedValue(
      Object.assign(new Error("Campaign.fulfilment does not exist"), { code: "P2022" }),
    );

    // The `fulfilment` column is a written-but-UNAPPLIED migration in every
    // environment today, so this is the LIVE case, not an exotic one.
    expect(await archiveCampaign("u1", "c1", "MANUAL", asDb(db))).toEqual({ ok: true });
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});

describe("races (docs/METHOD.md)", () => {
  it("TWO ARCHIVES AT ONCE: only the caller that flipped the row alerts", async () => {
    const db = makeDb([boosted("c1", "Summer push")]);

    const [first, second] = await Promise.all([
      archiveCampaign("u1", "c1", "MANUAL", asDb(db)),
      archiveCampaign("u1", "c1", "MANUAL", asDb(db)),
    ]);

    // `updateMany({ …, archivedAt: null })` is the guard: exactly one wins.
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
  });

  it("A RETRY AFTER SUCCESS re-alerts nothing — the second archive updates 0 rows", async () => {
    const db = makeDb([boosted("c1", "Summer push")]);

    await archiveCampaign("u1", "c1", "MANUAL", asDb(db));
    const retry = await archiveCampaign("u1", "c1", "MANUAL", asDb(db));

    expect(retry).toEqual({ ok: false });
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
  });

  it("DEATH BETWEEN THE ARCHIVE WRITE AND THE ALERT loses the alert, never the teardown", async () => {
    // Simulated by the alert path throwing outright: the archive is committed
    // and answered `ok`, and nothing re-fires the alert. That is a KNOWN and
    // accepted cost, because the two things that actually protect anyone do not
    // depend on it — the Sheet retraction is a sweep off `Campaign.archivedAt`
    // (lib/sheets/handoff-recovery.ts), and the deal is still listed for staff
    // at /api/admin/campaigns/boosted, marked Archived.
    const db = makeDb([boosted("c1", "Summer push")]);
    recordAlertMock.mockRejectedValue(new Error("process died"));

    expect(await archiveCampaign("u1", "c1", "MANUAL", asDb(db))).toEqual({ ok: true });
    // The row IS archived — the teardown half survived the lost notification.
    const [row] = await db.campaign.findMany({ where: { id: { in: ["c1"] } } });
    expect(row.archivedAt).not.toBeNull();
  });
});

describe("the downgrade reconcile alerts too — it is the same write", () => {
  it("archiving over-cap deals alerts for the BOOSTED ones only", async () => {
    // SPEC CHANGE 2026-10-21 (owner: existing deals STAY on PRO / MAX; only a
    // NEW one past the cap is refused), so the over-cap creator here is LITE:
    // cap 3, four active deals forces a reconcile, and the creator keeps
    // three. The one archived here is boosted.
    const rows = [
      normal("k1", "Keep 1"),
      normal("k2", "Keep 2"),
      normal("k3", "Keep 3"),
      boosted("drop", "Dropped boosted deal"),
    ];
    const db = makeDb(rows);
    // 2026-10-23 ruling: a new Lite holds 1 deal; a legacy-flagged Lite keeps 3.
    db.user.findUnique.mockResolvedValue({ plan: "LITE", trialEndsAt: null, liteLegacyLimits: true });

    const res = await reconcileDowngrade(
      "u1",
      ["k1", "k2", "k3"],
      asDb(db),
    );

    expect(res).toMatchObject({ ok: true, archivedCount: 1 });
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0]).toMatchObject({
      code: "CAMPAIGN_BOOSTED_ARCHIVED",
      entityId: "drop",
    });
  });
});

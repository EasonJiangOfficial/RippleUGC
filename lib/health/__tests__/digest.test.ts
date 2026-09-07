/**
 * Integration tests for the health-alert digest run body.
 *
 * Mocks prisma (alert selection/count/stamp) + the email senders. Verifies:
 *   - the CRITICAL selection (no 50-cap — every CRITICAL is loaded + sent),
 *   - the ERROR-digest path + 10-min bucket key,
 *   - the TRUE-total count drives the digest header even when the displayed
 *     list is capped (>50-ERROR incident),
 *   - re-notify suppression: an ongoing ERROR digests ONCE, not every tick,
 *   - the boundary double-send is still collapsed to one messageKey,
 *   - a resolve+reopen (lastDigestedAt cleared by recordAlert) re-notifies.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, sendDigestMock, sendCriticalMock, sendWarnMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  sendDigestMock: vi.fn(),
  sendCriticalMock: vi.fn(),
  sendWarnMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: sendCriticalMock,
  sendPersistentWarnDigest: sendWarnMock,
}));

import {
  runHealthAlertDigest,
  bucket10min,
  digestWindowKey,
  DIGEST_LOOKBACK_MS,
  DIGEST_RENOTIFY_MS,
  CRITICAL_HARD_CAP,
  ERROR_DISPLAY_CAP,
} from "../digest";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    severity: "ERROR",
    source: "worker/x",
    code: "C",
    message: "m",
    occurrenceCount: 1,
    lastSeenAt: new Date("2026-06-08T14:30:00Z"),
    reopenCount: 0,
    ...overrides,
  };
}

/**
 * The run issues, in order: (1) CRITICAL findMany, (2) ERROR count + ERROR
 * findMany (in parallel via Promise.all). This helper wires the mock so the
 * NEXT run returns the given criticals + errors with a chosen true total.
 */
function mockRun(opts: {
  criticals?: ReturnType<typeof row>[];
  errors?: ReturnType<typeof row>[];
  errorTotal?: number;
}) {
  const criticals = opts.criticals ?? [];
  const errors = opts.errors ?? [];
  const total = opts.errorTotal ?? errors.length;
  // findMany call order: criticals first, then the ERROR display slice.
  prismaMock.systemAlert.findMany
    .mockResolvedValueOnce(criticals)
    .mockResolvedValueOnce(errors);
  prismaMock.systemAlert.count.mockResolvedValueOnce(total);
}

beforeEach(() => {
  prismaMock.systemAlert.findMany.mockReset().mockResolvedValue([]);
  prismaMock.systemAlert.count.mockReset().mockResolvedValue(0);
  prismaMock.systemAlert.updateMany.mockReset().mockResolvedValue({ count: 0 });
  sendDigestMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  sendCriticalMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  sendWarnMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
});

describe("bucket10min", () => {
  it("floors minutes to the 10-min bucket (UTC)", () => {
    expect(bucket10min(new Date("2026-06-08T14:32:10Z"))).toBe(
      "2026-06-08-1430",
    );
    expect(bucket10min(new Date("2026-06-08T14:39:59Z"))).toBe(
      "2026-06-08-1430",
    );
    expect(bucket10min(new Date("2026-06-08T14:40:00Z"))).toBe(
      "2026-06-08-1440",
    );
    expect(bucket10min(new Date("2026-06-08T09:05:00Z"))).toBe(
      "2026-06-08-0900",
    );
  });

  it("two ticks within the same window share a key", () => {
    const a = bucket10min(new Date("2026-06-08T14:31:00Z"));
    const b = bucket10min(new Date("2026-06-08T14:38:00Z"));
    expect(a).toBe(b);
  });
});

describe("digestWindowKey — keyed on the alert event, not now", () => {
  it("uses the NEWEST lastSeenAt bucket in the batch", () => {
    const key = digestWindowKey([
      { lastSeenAt: new Date("2026-06-08T14:31:00Z") },
      { lastSeenAt: new Date("2026-06-08T14:39:30Z") }, // newest → 1430
    ]);
    expect(key).toBe("2026-06-08-1430");
  });

  it("is independent of `now` — the same alert yields the same key across ticks", () => {
    const alert = [{ lastSeenAt: new Date("2026-06-08T14:39:30Z") }];
    expect(digestWindowKey(alert)).toBe("2026-06-08-1430");
    expect(digestWindowKey(alert)).toBe("2026-06-08-1430");
  });
});

describe("selection filter", () => {
  it("CRITICAL query: resolvedAt:null, severity CRITICAL, in-window, no 50-cap", async () => {
    mockRun({});
    const now = new Date("2026-06-08T14:35:00Z");
    await runHealthAlertDigest(now);
    const critWhere = prismaMock.systemAlert.findMany.mock.calls[0][0];
    expect(critWhere.where.resolvedAt).toBeNull();
    expect(critWhere.where.severity).toBe("CRITICAL");
    expect(critWhere.where.lastSeenAt.gt).toEqual(
      new Date(now.getTime() - DIGEST_LOOKBACK_MS),
    );
    // The cap must be the generous hard cap, NOT 50 — a CRITICAL must never be
    // dropped past a 50-row slice.
    expect(critWhere.take).toBe(CRITICAL_HARD_CAP);
    expect(critWhere.take).toBeGreaterThan(50);
  });

  it("ERROR query: re-notify gate (never digested OR digested before cutoff), display-capped", async () => {
    mockRun({});
    const now = new Date("2026-06-08T14:35:00Z");
    await runHealthAlertDigest(now);
    const errWhere = prismaMock.systemAlert.findMany.mock.calls[1][0];
    expect(errWhere.where.severity).toBe("ERROR");
    expect(errWhere.where.resolvedAt).toBeNull();
    expect(errWhere.where.OR).toEqual([
      { lastDigestedAt: null },
      { lastDigestedAt: { lte: new Date(now.getTime() - DIGEST_RENOTIFY_MS) } },
    ]);
    expect(errWhere.take).toBe(ERROR_DISPLAY_CAP);
    // The count uses the SAME where as the display query so the total is honest.
    expect(prismaMock.systemAlert.count.mock.calls[0][0].where).toEqual(
      errWhere.where,
    );
  });

  it("zero alerts → no emails, no stamp", async () => {
    mockRun({});
    const r = await runHealthAlertDigest();
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalMock).not.toHaveBeenCalled();
    expect(prismaMock.systemAlert.updateMany).not.toHaveBeenCalled();
    expect(sendWarnMock).not.toHaveBeenCalled();
    expect(r).toEqual({
      errorAlerts: 0,
      criticalAlerts: 0,
      digestSent: false,
      criticalSent: 0,
      persistentWarnAlerts: 0,
      warnDigestSent: false,
    });
  });
});

describe("CRITICAL immediate path — none dropped", () => {
  it("each CRITICAL is emailed immediately, NOT in the digest", async () => {
    mockRun({
      criticals: [
        row({ id: "c1", severity: "CRITICAL" }),
        row({ id: "c2", severity: "CRITICAL" }),
      ],
    });
    const r = await runHealthAlertDigest();
    expect(sendCriticalMock).toHaveBeenCalledTimes(2);
    expect(sendDigestMock).not.toHaveBeenCalled(); // no ERRORs → no digest
    expect(r.criticalAlerts).toBe(2);
    expect(r.criticalSent).toBe(2);
  });

  it(">50 alerts incl. many CRITICALs → EVERY critical is sent (none dropped)", async () => {
    // 80 CRITICALs + 60 ERRORs in one incident. The old code loaded only 50
    // rows total (severity desc) and emailed that slice → CRITICALs #51+ were
    // silently dropped. Now CRITICALs come from their own un-capped query.
    const criticals = Array.from({ length: 80 }, (_, i) =>
      row({ id: `c${i}`, severity: "CRITICAL", code: `CC${i}` }),
    );
    const errorsAll = Array.from({ length: 60 }, (_, i) =>
      row({ id: `e${i}`, code: `EC${i}` }),
    );
    // display slice is capped at 50; count reports the true 60.
    mockRun({
      criticals,
      errors: errorsAll.slice(0, ERROR_DISPLAY_CAP),
      errorTotal: 60,
    });
    const r = await runHealthAlertDigest();
    // All 80 CRITICALs paged — not capped at 50.
    expect(sendCriticalMock).toHaveBeenCalledTimes(80);
    expect(r.criticalAlerts).toBe(80);
    expect(r.criticalSent).toBe(80);
    // Digest header counts the TRUE total (60), even though only 50 are shown.
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    const [displayed, , totalArg] = sendDigestMock.mock.calls[0];
    expect(displayed).toHaveLength(ERROR_DISPLAY_CAP);
    expect(totalArg).toBe(60);
    expect(r.errorAlerts).toBe(60);
  });

  it("a fully-deduped CRITICAL is not counted as freshly paged", async () => {
    sendCriticalMock.mockResolvedValueOnce([{ to: "a@x.com", deduped: true }]);
    mockRun({ criticals: [row({ id: "c1", severity: "CRITICAL" })] });
    const r = await runHealthAlertDigest();
    expect(r.criticalSent).toBe(0);
  });
});

describe("ERROR digest path", () => {
  it("ERROR rows are batched into a single digest with the window key + true total", async () => {
    mockRun({
      errors: [row({ id: "e1" }), row({ id: "e2" })],
      errorTotal: 2,
    });
    const r = await runHealthAlertDigest(new Date("2026-06-08T14:35:00Z"));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    const [alerts, windowKey, total] = sendDigestMock.mock.calls[0];
    expect(alerts).toHaveLength(2);
    expect(windowKey).toBe("2026-06-08-1430");
    expect(total).toBe(2);
    expect(r.errorAlerts).toBe(2);
    expect(r.digestSent).toBe(true);
  });

  it("8 ERROR codes → ONE digest call (burst batched) + stamp on all 8", async () => {
    const errs = Array.from({ length: 8 }, (_, i) =>
      row({ id: `e${i}`, code: `C${i}` }),
    );
    mockRun({ errors: errs, errorTotal: 8 });
    await runHealthAlertDigest();
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock.mock.calls[0][0]).toHaveLength(8);
    // Every digested ERROR is stamped so it won't re-notify next tick.
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
    const stamp = prismaMock.systemAlert.updateMany.mock.calls[0][0];
    expect(stamp.where.id.in).toHaveLength(8);
    expect(stamp.data.lastDigestedAt).toBeInstanceOf(Date);
  });

  it("mixed ERROR + CRITICAL: criticals immediate, errors digested", async () => {
    mockRun({
      criticals: [row({ id: "c1", severity: "CRITICAL" })],
      errors: [
        row({ id: "e1", severity: "ERROR" }),
        row({ id: "e2", severity: "ERROR" }),
      ],
      errorTotal: 2,
    });
    const r = await runHealthAlertDigest();
    expect(sendCriticalMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock.mock.calls[0][0]).toHaveLength(2);
    expect(r.criticalAlerts).toBe(1);
    expect(r.errorAlerts).toBe(2);
  });
});

describe("re-notify suppression — no email per 10-min tick", () => {
  it("an ongoing ERROR across MANY ticks → ONE digest, then suppressed", async () => {
    // Tick 1 (14:40): the ERROR is freshly seen, never digested → eligible.
    mockRun({
      errors: [
        row({ id: "e-ongoing", lastSeenAt: new Date("2026-06-08T14:39:00Z") }),
      ],
      errorTotal: 1,
    });
    await runHealthAlertDigest(new Date("2026-06-08T14:40:00Z"));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    // It was stamped lastDigestedAt = tick-1 now.
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);

    // Ticks 2..N (14:50, 15:00, …): the alert is still open and `lastSeenAt`
    // keeps advancing, BUT lastDigestedAt was set <6h ago, so the ERROR query's
    // re-notify gate (lastDigestedAt: null OR <= now-6h) EXCLUDES it → the DB
    // returns zero ERROR rows. Simulate the DB applying the gate.
    for (const minute of [50]) {
      mockRun({ errors: [], errorTotal: 0 }); // gate excludes it → empty
      await runHealthAlertDigest(new Date(`2026-06-08T14:${minute}:00Z`));
    }
    for (const t of ["15:00", "15:10", "15:20", "15:30"]) {
      mockRun({ errors: [], errorTotal: 0 });
      await runHealthAlertDigest(new Date(`2026-06-08T${t}:00Z`));
    }
    // Still exactly ONE digest email across all 6 ticks.
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
  });

  it("re-notifies once the 6h interval elapses (gate lets it back in)", async () => {
    // After >6h the DB gate (lastDigestedAt <= now-6h) re-includes the alert,
    // so the run digests it again — verified by the run still emailing + re-
    // stamping when the DB returns the row.
    mockRun({
      errors: [
        row({ id: "e-long", lastSeenAt: new Date("2026-06-08T20:50:00Z") }),
      ],
      errorTotal: 1,
    });
    await runHealthAlertDigest(new Date("2026-06-08T21:00:00Z"));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
    expect(
      prismaMock.systemAlert.updateMany.mock.calls[0][0].data.lastDigestedAt,
    ).toEqual(new Date("2026-06-08T21:00:00Z"));
  });
});

describe("boundary double-send still prevented", () => {
  it("boundary alert across two overlapping ticks → ONE messageKey + stamped even if deduped", async () => {
    // An ERROR seen at 14:39:30, near the 1430/1440 boundary. On the very FIRST
    // tick after it (14:40) it is digested + stamped. The messageKey is keyed on
    // the alert's own event bucket (1430), so even if a retry/replica reselects
    // it before the stamp lands, EmailOutbox dedupe collapses to one email.
    const boundary = row({
      id: "e-boundary",
      lastSeenAt: new Date("2026-06-08T14:39:30Z"),
    });

    // 14:40 tick: eligible, digested with key 1430.
    mockRun({ errors: [boundary], errorTotal: 1 });
    await runHealthAlertDigest(new Date("2026-06-08T14:40:00Z"));

    // 14:50 tick: BEFORE the stamp the overlapping lookback would reselect it;
    // simulate a racing retry that still sees it. The key must match → outbox
    // dedupe. (The deduped result must NOT block the stamp.)
    sendDigestMock.mockResolvedValueOnce([{ to: "a@x.com", deduped: true }]);
    mockRun({ errors: [boundary], errorTotal: 1 });
    await runHealthAlertDigest(new Date("2026-06-08T14:50:00Z"));

    expect(sendDigestMock).toHaveBeenCalledTimes(2);
    const firstKey = sendDigestMock.mock.calls[0][1];
    const secondKey = sendDigestMock.mock.calls[1][1];
    expect(firstKey).toBe("2026-06-08-1430");
    expect(secondKey).toBe("2026-06-08-1430");
    expect(firstKey).toBe(secondKey); // same messageKey → one email
    // Both ticks stamp — a boundary retry that deduped to zero fresh emails
    // must still NOT re-arm the every-tick repeat.
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(2);
  });
});

describe("resolve + reopen re-notifies", () => {
  it("a reopened ERROR (lastDigestedAt cleared by recordAlert) re-enters the digest", async () => {
    // recordAlert's reopen path sets lastDigestedAt = NULL, so the re-notify
    // gate (lastDigestedAt: null) makes the reopened alert eligible again. From
    // the digest's view this is just a freshly-eligible ERROR → it digests +
    // re-stamps with the new reopenCount carried into the email.
    mockRun({
      errors: [
        row({
          id: "e-reopened",
          reopenCount: 1,
          lastSeenAt: new Date("2026-06-09T08:09:00Z"),
        }),
      ],
      errorTotal: 1,
    });
    const r = await runHealthAlertDigest(new Date("2026-06-09T08:10:00Z"));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock.mock.calls[0][0][0].reopenCount).toBe(1);
    expect(r.digestSent).toBe(true);
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
  });
});

// ─── Persistent-WARN routing ────────────────────────────────────────────────
//
// Before this path existed a WARN reached nobody: this digest selected
// ERROR+CRITICAL only. These cases pin BOTH halves of the design — the quiet
// half (transient WARNs stay silent) and the loud half (a WARN that is quietly
// dead reaches the ops email).

/**
 * findMany order in one run: criticals, ERROR slice, WARN slice.
 * count order: ERROR total, WARN total.
 */
function mockRunWithWarns(opts: {
  criticals?: ReturnType<typeof row>[];
  errors?: ReturnType<typeof row>[];
  warns?: ReturnType<typeof row>[];
  warnTotal?: number;
}) {
  const warns = opts.warns ?? [];
  prismaMock.systemAlert.findMany
    .mockResolvedValueOnce(opts.criticals ?? [])
    .mockResolvedValueOnce(opts.errors ?? [])
    .mockResolvedValueOnce(warns);
  prismaMock.systemAlert.count
    .mockResolvedValueOnce(opts.errors?.length ?? 0)
    .mockResolvedValueOnce(opts.warnTotal ?? warns.length);
}

describe("persistent-WARN digest", () => {
  const NOW = new Date("2026-08-21T12:00:00Z");

  it("sends nothing when no WARN has escalated", async () => {
    mockRunWithWarns({});
    const r = await runHealthAlertDigest(NOW);
    expect(sendWarnMock).not.toHaveBeenCalled();
    expect(r.persistentWarnAlerts).toBe(0);
    expect(r.warnDigestSent).toBe(false);
  });

  it("emails the escalated WARNs and stamps them so they do not repeat", async () => {
    const staleP = row({
      id: "w-pin",
      severity: "WARN",
      source: "worker/scrape",
      code: "YT_DLP_PIN_STALE",
      message: "yt-dlp pin 2026.07.04 is 48 days old (threshold 30d)",
      occurrenceCount: 18,
      firstSeenAt: new Date("2026-08-03T12:00:00Z"),
      lastSeenAt: new Date("2026-08-21T11:55:00Z"),
    });
    mockRunWithWarns({ warns: [staleP] });

    const r = await runHealthAlertDigest(NOW);

    expect(sendWarnMock).toHaveBeenCalledTimes(1);
    const [rows, windowKey, total] = sendWarnMock.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(rows[0].code).toBe("YT_DLP_PIN_STALE");
    expect(rows[0].firstSeenAt).toEqual(new Date("2026-08-03T12:00:00Z"));
    expect(windowKey).toBe("2026-08-21");
    expect(total).toBe(1);
    expect(r.persistentWarnAlerts).toBe(1);
    expect(r.warnDigestSent).toBe(true);

    // Stamped so the weekly re-notify gate holds.
    const stamp = prismaMock.systemAlert.updateMany.mock.calls.at(-1)?.[0];
    expect(stamp.where.id.in).toEqual(["w-pin"]);
    expect(stamp.data.lastDigestedAt).toEqual(NOW);
  });

  it("queries only OPEN, still-live WARNs past a threshold", async () => {
    mockRunWithWarns({});
    await runHealthAlertDigest(NOW);
    const warnQuery = prismaMock.systemAlert.findMany.mock.calls[2][0].where;
    expect(warnQuery.severity).toBe("WARN");
    expect(warnQuery.resolvedAt).toBeNull();
    expect(warnQuery.AND[0].OR[1].occurrenceCount.gte).toBe(50);
    expect(warnQuery.AND).toContainEqual({ OR: [{ entityType: null }, { entityType: { not: "runtime-capacity" } }] });
    // The dedicated CRITICAL query must still include runtime incidents.
    const criticalQuery = prismaMock.systemAlert.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(criticalQuery)).not.toContain("runtime-capacity");
  });

  it("reports the TRUE total when the displayed slice is capped", async () => {
    const warns = Array.from({ length: 25 }, (_, i) =>
      row({ id: `w${i}`, severity: "WARN", occurrenceCount: 60 }),
    );
    mockRunWithWarns({ warns, warnTotal: 40 });
    const r = await runHealthAlertDigest(NOW);
    expect(sendWarnMock.mock.calls[0][2]).toBe(40);
    expect(r.persistentWarnAlerts).toBe(40);
  });

  it("does not disturb the CRITICAL or ERROR paths", async () => {
    mockRunWithWarns({
      criticals: [row({ id: "c1", severity: "CRITICAL" })],
      errors: [row({ id: "e1" })],
      warns: [row({ id: "w1", severity: "WARN", occurrenceCount: 60 })],
    });
    const r = await runHealthAlertDigest(NOW);
    expect(sendCriticalMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendWarnMock).toHaveBeenCalledTimes(1);
    expect(r.criticalSent).toBe(1);
    expect(r.digestSent).toBe(true);
    // CRITICALs are still emailed one-by-one, never folded into a WARN email.
    expect(sendWarnMock.mock.calls[0][0]).toHaveLength(1);
    expect(sendWarnMock.mock.calls[0][0][0].id).toBe("w1");
  });
});

/**
 * FIX FIRST item 6 — CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH must email admin.
 *
 * Digest stays CRITICAL + ERROR only (`lib/health/digest.ts` is not widened).
 * A WARN row of this code is swallowed. The call site must raise severity so
 * a creator who paid 50 credits and needs an account attach pages staff.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, sendDigestMock, sendCriticalMock, sendWarnDigestMock } =
  vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  sendDigestMock: vi.fn(),
  sendCriticalMock: vi.fn(),
  sendWarnDigestMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// `sendPersistentWarnDigest` is the SEPARATE persistent-WARN escalation added
// by #1416 — a different mail than the CRITICAL/ERROR health digest this file
// is about. It is stubbed so the module loads; the assertions below still pin
// that the CRITICAL/ERROR digest itself never carries a WARN row.
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: sendCriticalMock,
  // The PERSISTENT-WARN channel (lib/alerts/persistent-warn.ts), added after
  // this suite was written. It is mocked here so the WARN case below can prove
  // the swallowed row reaches NO channel, not just the ERROR digest.
  sendPersistentWarnDigest: sendWarnDigestMock,
}));

import { runHealthAlertDigest } from "@/lib/health/digest";
import { ALERT_CODES } from "@/lib/alerts/registry";

const CODE = ALERT_CODES.CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    severity: "ERROR",
    source: "api/campaign-boost",
    code: CODE,
    message:
      'Campaign "Summer push" just became boosted and has no admin-attached account yet.',
    occurrenceCount: 1,
    lastSeenAt: new Date("2026-06-08T14:30:00Z"),
    reopenCount: 0,
    ...overrides,
  };
}

function mockRun(opts: {
  criticals?: ReturnType<typeof row>[];
  errors?: ReturnType<typeof row>[];
  errorTotal?: number;
}) {
  const criticals = opts.criticals ?? [];
  const errors = opts.errors ?? [];
  const total = opts.errorTotal ?? errors.length;
  prismaMock.systemAlert.findMany
    .mockResolvedValueOnce(criticals)
    .mockResolvedValueOnce(errors)
    // Third read: the persistent-WARN sweep. Nothing persistent in these cases.
    .mockResolvedValueOnce([]);
  prismaMock.systemAlert.count.mockResolvedValueOnce(total);
}

/** Severity the boost call site actually records for this code. */
function callSiteSeverity(): "ERROR" | "CRITICAL" {
  const src = fs.readFileSync(
    path.resolve(__dirname, "..", "boosted-campaign-billing.ts"),
    "utf8",
  );
  const idx = src.indexOf("CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH");
  expect(idx).toBeGreaterThan(-1);
  const before = src.slice(Math.max(0, idx - 500), idx);
  const match = before.match(/severity:\s*"(ERROR|CRITICAL|WARN|INFO)"/);
  expect(match).toBeTruthy();
  const sev = match![1];
  expect(["ERROR", "CRITICAL"]).toContain(sev);
  return sev as "ERROR" | "CRITICAL";
}

beforeEach(() => {
  // Default `[]` so the persistent-WARN pass (a THIRD findMany, after the
  // CRITICAL and ERROR ones) has something to read in tests that only queue
  // the first two.
  prismaMock.systemAlert.findMany.mockReset().mockResolvedValue([]);
  prismaMock.systemAlert.count.mockReset().mockResolvedValue(0);
  prismaMock.systemAlert.updateMany.mockReset().mockResolvedValue({ count: 0 });
  sendDigestMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  sendCriticalMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  sendWarnDigestMock
    .mockReset()
    .mockResolvedValue([{ to: "a@x.com", deduped: false }]);
});

describe("CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH is emailed, not swallowed as WARN", () => {
  it("call-site ERROR/CRITICAL is mailed by the health digest", async () => {
    const sev = callSiteSeverity();
    const attach = row({ id: "boost-attach-1", severity: sev, code: CODE });

    if (sev === "CRITICAL") {
      mockRun({ criticals: [attach] });
    } else {
      mockRun({ errors: [attach] });
    }

    const r = await runHealthAlertDigest();

    if (sev === "CRITICAL") {
      expect(sendCriticalMock).toHaveBeenCalledTimes(1);
      expect(sendCriticalMock.mock.calls[0][0]).toMatchObject({
        code: CODE,
        severity: "CRITICAL",
      });
      expect(r.criticalSent).toBe(1);
      expect(sendDigestMock).not.toHaveBeenCalled();
    } else {
      expect(sendDigestMock).toHaveBeenCalledTimes(1);
      const [alerts] = sendDigestMock.mock.calls[0] as [
        Array<{ code: string; severity: string }>,
      ];
      expect(alerts).toEqual([
        expect.objectContaining({ code: CODE, severity: "ERROR" }),
      ]);
      expect(r.digestSent).toBe(true);
      expect(sendCriticalMock).not.toHaveBeenCalled();
    }
  });

  it("a WARN row of the same code is not mailed (digest stays CRITICAL + ERROR only)", async () => {
    // A FRESH WARN: one occurrence, seen just now. It is not persistent by
    // `persistentWarnWhere`'s rule either (open >= 72 h OR >= 50 occurrences),
    // which is why the persistent-WARN channel below does not rescue it — this
    // row reaches NOBODY, and that is the whole point of the call site raising
    // severity.
    const warnRow = row({ id: "swallowed-warn", severity: "WARN", code: CODE });
    const isPersistentWarnQuery = (where: Record<string, unknown>) =>
      where.severity === "WARN" && "AND" in where;
    prismaMock.systemAlert.findMany.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        // The ERROR/CRITICAL reads see nothing; the persistent-WARN sweep sees
        // nothing either, because a 1-occurrence WARN opened now is transient.
        args.where.severity === "WARN" && !isPersistentWarnQuery(args.where)
          ? [warnRow]
          : [],
    );
    prismaMock.systemAlert.count.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        args.where.severity === "WARN" && !isPersistentWarnQuery(args.where)
          ? 1
          : 0,
    );

    const r = await runHealthAlertDigest();

    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalMock).not.toHaveBeenCalled();
    expect(sendWarnDigestMock).not.toHaveBeenCalled();
    expect(r.digestSent).toBe(false);
    expect(r.criticalSent).toBe(0);
    expect(r.errorAlerts).toBe(0);
  });
});

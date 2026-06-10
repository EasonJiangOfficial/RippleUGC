/**
 * Tests for the admin ops-alert email helpers. Mocks enqueueEmail +
 * adminRecipients and asserts: per-recipient messageKeys, the digest/critical/
 * capacity key shapes, empty-input no-op, sorting, and the estimated/unknown
 * footer.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { enqueueMock, recipientsMock } = vi.hoisted(() => ({
  enqueueMock: vi.fn(),
  recipientsMock: vi.fn(),
}));

vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: enqueueMock }));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: recipientsMock }));

import {
  buildDigestEmail,
  buildCriticalEmail,
  buildCapacityEmail,
  sendHealthAlertDigest,
  sendCriticalAlert,
  sendCapacityWarning,
  type HealthAlertRow,
} from "../admin-alerts";
import type { CapacityFinding, FindingsSummary } from "@/lib/capacity/evaluate";

function alert(overrides: Partial<HealthAlertRow> = {}): HealthAlertRow {
  return {
    id: "a1",
    severity: "ERROR",
    source: "worker/publish-post",
    code: "PUBLISH_FAILED",
    message: "boom",
    occurrenceCount: 3,
    lastSeenAt: new Date("2026-06-08T14:30:00Z"),
    reopenCount: 0,
    ...overrides,
  };
}

function finding(overrides: Partial<CapacityFinding> = {}): CapacityFinding {
  return {
    id: "resend",
    label: "Resend",
    unit: "emails",
    period: "month",
    level: "warn",
    used: 2500,
    limit: 3000,
    pct: 2500 / 3000,
    estimated: false,
    over: false,
    runwayDays: 4,
    ...overrides,
  };
}

const emptySummary: FindingsSummary = {
  crit: 0,
  warn: 0,
  unknown: 0,
  ok: 0,
  unconfigured: 0,
};

beforeEach(() => {
  enqueueMock.mockReset().mockResolvedValue({ outboxId: "o1", deduped: false });
  recipientsMock.mockReset().mockResolvedValue(["a@x.com", "b@x.com"]);
});

describe("buildDigestEmail", () => {
  it("subject names the count + worst severity", () => {
    const { subject, html } = buildDigestEmail([
      alert({ severity: "ERROR" }),
      alert({ severity: "CRITICAL", id: "a2" }),
    ]);
    expect(subject).toBe("[RippleUGC] 2 new system-health alert(s): CRITICAL");
    expect(html).toContain("PUBLISH_FAILED");
    expect(html).toContain("/admin");
  });

  it("escapes HTML in the message", () => {
    const { html } = buildDigestEmail([alert({ message: "<script>x</script>" })]);
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&lt;script&gt;");
  });

  it("true total drives the count + renders a '+N more' line when capped", () => {
    // Display 2 rows but the incident truly has 60 eligible ERRORs.
    const { subject, html } = buildDigestEmail(
      [alert({ severity: "ERROR" }), alert({ severity: "ERROR", id: "a2" })],
      60,
    );
    expect(subject).toBe("[RippleUGC] 60 new system-health alert(s): ERROR");
    expect(html).toContain("60 alert(s) fired");
    expect(html).toContain("and 58 more");
  });

  it("no '+N more' line when the displayed list is the whole incident", () => {
    const { subject, html } = buildDigestEmail([alert({ severity: "ERROR" })], 1);
    expect(subject).toBe("[RippleUGC] 1 new system-health alert(s): ERROR");
    expect(html).not.toContain("more, showing");
  });

  it("clamps a stale undercount to the displayed length (never under-reports)", () => {
    // Defensive: if totalCount somehow arrives below the slice, the larger of
    // the two wins so the count is never smaller than what's shown.
    const { subject } = buildDigestEmail(
      [alert({ severity: "ERROR" }), alert({ severity: "ERROR", id: "a2" })],
      1,
    );
    expect(subject).toBe("[RippleUGC] 2 new system-health alert(s): ERROR");
  });
});

describe("sendHealthAlertDigest", () => {
  it("enqueues one email per recipient with the window+recipient key", async () => {
    const res = await sendHealthAlertDigest([alert()], "2026-06-08-1430");
    expect(enqueueMock).toHaveBeenCalledTimes(2);
    const keys = enqueueMock.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual([
      "health-digest:2026-06-08-1430:a@x.com",
      "health-digest:2026-06-08-1430:b@x.com",
    ]);
    expect(res).toHaveLength(2);
  });

  it("empty alerts → no send", async () => {
    await sendHealthAlertDigest([], "win");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("DIGEST DEDUPE: 8 distinct alerts → ONE email per recipient", async () => {
    const eight = Array.from({ length: 8 }, (_, i) =>
      alert({ id: `a${i}`, code: `CODE_${i}` }),
    );
    await sendHealthAlertDigest(eight, "2026-06-08-1430");
    // One enqueue per recipient (2), NOT 8×2 — the burst is batched.
    expect(enqueueMock).toHaveBeenCalledTimes(2);
  });
});

describe("buildCriticalEmail + sendCriticalAlert", () => {
  it("critical subject names source:code", () => {
    const { subject } = buildCriticalEmail(
      alert({ severity: "CRITICAL", source: "cron/x", code: "Y" }),
    );
    expect(subject).toBe("[RippleUGC] CRITICAL: cron/x:Y");
  });

  it("immediate key includes alertId + reopenCount + recipient", async () => {
    await sendCriticalAlert(alert({ id: "crit-1", reopenCount: 2 }));
    const keys = enqueueMock.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual([
      "health-critical:crit-1:2:a@x.com",
      "health-critical:crit-1:2:b@x.com",
    ]);
  });

  it("default reopenCount 0 when absent", async () => {
    const a = alert({ id: "crit-2" });
    delete (a as { reopenCount?: number }).reopenCount;
    await sendCriticalAlert(a);
    expect(enqueueMock.mock.calls[0][0].messageKey).toBe(
      "health-critical:crit-2:0:a@x.com",
    );
  });
});

describe("buildCapacityEmail", () => {
  it("sorts crit → warn → unknown and lists the footer", () => {
    const findings: CapacityFinding[] = [
      finding({ id: "w", label: "WarnOne", level: "warn" }),
      finding({
        id: "u",
        label: "UnknownOne",
        level: "unknown",
        used: null,
        pct: null,
        estimated: true,
      }),
      finding({ id: "c", label: "CritOne", level: "crit", used: 2900, pct: 2900 / 3000 }),
    ];
    const summary: FindingsSummary = {
      crit: 1,
      warn: 1,
      unknown: 1,
      ok: 2,
      unconfigured: 0,
    };
    const { subject, html } = buildCapacityEmail(findings, summary);
    expect(subject).toBe("[RippleUGC] Capacity warning: 1 critical / 1 near limit");
    // CritOne row appears before WarnOne which appears before UnknownOne.
    expect(html.indexOf("CritOne")).toBeLessThan(html.indexOf("WarnOne"));
    expect(html.indexOf("WarnOne")).toBeLessThan(html.indexOf("UnknownOne"));
    // Visibility-gap footer present for the unknown.
    expect(html).toContain("Could not be read this run");
    expect(html).toContain("2 provider(s) OK");
  });

  it("formats bytes + runway", () => {
    const { html } = buildCapacityEmail(
      [
        finding({
          id: "db",
          label: "DB",
          unit: "bytes",
          period: "absolute",
          level: "crit",
          used: 7 * 1024 * 1024 * 1024,
          limit: 8 * 1024 * 1024 * 1024,
          pct: 7 / 8,
          runwayDays: 12,
        }),
      ],
      { crit: 1, warn: 0, unknown: 0, ok: 0, unconfigured: 0 },
    );
    expect(html).toContain("7.0 GB");
    expect(html).toContain("~12d");
  });
});

describe("sendCapacityWarning", () => {
  it("enqueues per recipient with the capacity:day:recipient key", async () => {
    await sendCapacityWarning([finding({ level: "warn" })], emptySummary, "2026-06-08");
    const keys = enqueueMock.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual(["capacity:2026-06-08:a@x.com", "capacity:2026-06-08:b@x.com"]);
  });

  it("no actionable findings → no send", async () => {
    await sendCapacityWarning([finding({ level: "ok" })], emptySummary, "2026-06-08");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("propagates dedupe result per recipient", async () => {
    enqueueMock
      .mockResolvedValueOnce({ outboxId: "o1", deduped: false })
      .mockResolvedValueOnce({ outboxId: "o2", deduped: true });
    const res = await sendCapacityWarning(
      [finding({ level: "crit" })],
      emptySummary,
      "2026-06-08",
    );
    expect(res).toEqual([
      { to: "a@x.com", deduped: false },
      { to: "b@x.com", deduped: true },
    ]);
  });
});

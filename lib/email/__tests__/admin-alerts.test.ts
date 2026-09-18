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
  buildAnomalyEmail,
  buildPersistentWarnEmail,
  sendHealthAlertDigest,
  sendCriticalAlert,
  sendCapacityWarning,
  sendAnomalyAlert,
  type HealthAlertRow,
  type AnomalyEmailInput,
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
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("/settings#emails");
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

// ─── Phase D: loud anomaly email ─────────────────────────────────────────────

function anomalyInput(
  overrides: Partial<AnomalyEmailInput> = {},
): AnomalyEmailInput {
  return {
    code: "ANOMALY_SPIKE",
    severity: "ERROR",
    area: "worker/publish-post",
    sourceParam: "worker/publish-post",
    current: 40,
    baseline: 10,
    multiplier: 4,
    topCode: "PUBLISH_FAILED",
    startedAt: new Date("2026-07-02T14:05:00Z"),
    spark: [2, 3, 5, 8, 20, 40],
    ...overrides,
  };
}

const NOW = new Date("2026-07-02T15:10:00Z");

describe("buildAnomalyEmail", () => {
  it("spike subject names source + Nx baseline", () => {
    const { subject } = buildAnomalyEmail(anomalyInput(), NOW);
    expect(subject).toBe(
      "[RippleUGC] ⚠ Spike: worker/publish-post 4x baseline",
    );
  });

  it("new-error-surge spike (null multiplier) uses the surge subject", () => {
    const { subject } = buildAnomalyEmail(
      anomalyInput({ multiplier: null, baseline: 0 }),
      NOW,
    );
    expect(subject).toBe(
      "[RippleUGC] ⚠ Spike: worker/publish-post, new error surge",
    );
  });

  it("influx subject names Nx normal + area count", () => {
    const { subject } = buildAnomalyEmail(
      anomalyInput({
        code: "ANOMALY_INFLUX",
        area: "all sources",
        sourceParam: null,
        multiplier: 5,
        areaCount: 3,
      }),
      NOW,
    );
    expect(subject).toBe("[RippleUGC] ⚠ Error influx: 5x normal (3 areas)");
  });

  it("outage subject is the loud CRITICAL variant", () => {
    const { subject } = buildAnomalyEmail(
      anomalyInput({ code: "ANOMALY_OUTAGE", severity: "CRITICAL", multiplier: null }),
      NOW,
    );
    expect(subject).toBe(
      "[RippleUGC] 🔴 OUTAGE: worker/publish-post, sustained CRITICAL",
    );
  });

  it("CTA deep-links into the pre-filtered System Health tab", () => {
    const { html } = buildAnomalyEmail(anomalyInput(), NOW);
    // URLSearchParams encodes '/' → %2F; escapeHtml turns '&' → '&amp;'.
    expect(html).toContain("tab=system-health");
    expect(html).toContain("source=worker%2Fpublish-post");
    expect(html).toContain("severity=ERROR");
    expect(html).toContain("/admin?");
  });

  it("outage CTA carries severity=CRITICAL", () => {
    const { html } = buildAnomalyEmail(
      anomalyInput({ code: "ANOMALY_OUTAGE", severity: "CRITICAL", multiplier: null }),
      NOW,
    );
    expect(html).toContain("severity=CRITICAL");
  });

  it("renders a unicode sparkline (no image) + the how-bad line", () => {
    const { html } = buildAnomalyEmail(anomalyInput(), NOW);
    expect(html).toContain("▇"); // peak tick
    expect(html).toContain("4x baseline · 40 in last hr vs ~10 normal");
    expect(html).toContain("last 6h");
  });

  it("escapes HTML in the area label", () => {
    const { html } = buildAnomalyEmail(
      anomalyInput({ area: "<b>x</b>", sourceParam: null }),
      NOW,
    );
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("sendAnomalyAlert", () => {
  it("enqueues per recipient with the anomaly:code:entity:window:recipient key", async () => {
    await sendAnomalyAlert(anomalyInput(), "2026-07-02-14");
    const keys = enqueueMock.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual([
      "anomaly:ANOMALY_SPIKE:worker/publish-post:2026-07-02-14:a@x.com",
      "anomaly:ANOMALY_SPIKE:worker/publish-post:2026-07-02-14:b@x.com",
    ]);
  });

  it("influx (no sourceParam) keys on the area label", async () => {
    await sendAnomalyAlert(
      anomalyInput({ code: "ANOMALY_INFLUX", area: "all sources", sourceParam: null }),
      "2026-07-02-14",
    );
    expect(enqueueMock.mock.calls[0][0].messageKey).toBe(
      "anomaly:ANOMALY_INFLUX:all sources:2026-07-02-14:a@x.com",
    );
  });
});

describe("buildPersistentWarnEmail", () => {
  const NOW = new Date("2026-08-21T12:00:00Z");

  it("names the age in the row and stays out of CRITICAL language", () => {
    const { subject, html } = buildPersistentWarnEmail(
      [
        {
          id: "w1",
          severity: "WARN",
          source: "worker/scrape",
          code: "YT_DLP_PIN_STALE",
          message: "yt-dlp pin 2026.07.04 is 48 days old (threshold 30d)",
          occurrenceCount: 18,
          firstSeenAt: new Date("2026-08-03T12:00:00Z"),
          lastSeenAt: new Date("2026-08-21T11:55:00Z"),
        },
      ],
      1,
      NOW,
    );
    expect(subject).toContain("1 warning(s) still open and not clearing");
    expect(subject).not.toContain("CRITICAL");
    expect(html).toContain("YT_DLP_PIN_STALE");
    expect(html).toContain("open 18 days");
    expect(html).toContain("×18");
  });

  it("counts the true total when the displayed list is capped", () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: `w${i}`,
      severity: "WARN",
      source: "worker/scrape",
      code: "SCRAPE_PROVIDER_PAYMENT_REQUIRED",
      message: "402 Payment Required",
      occurrenceCount: 422,
      firstSeenAt: new Date("2026-08-21T06:00:00Z"),
      lastSeenAt: NOW,
    }));
    const { subject, html } = buildPersistentWarnEmail(rows, 40, NOW);
    expect(subject).toContain("40 warning(s)");
    expect(html).toContain("and 15 more");
  });

  it("escapes untrusted message text", () => {
    const { html } = buildPersistentWarnEmail(
      [
        {
          id: "w1",
          severity: "WARN",
          source: "worker/scrape",
          code: "X",
          message: "<script>alert(1)</script>",
          occurrenceCount: 99,
          firstSeenAt: NOW,
          lastSeenAt: NOW,
        },
      ],
      1,
      NOW,
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

/**
 * Tests for the silent-fallback watchdog in lib/email/outbox.ts (task #182).
 *
 * When the PRIMARY provider (Resend) SYSTEMICALLY fails but a FALLBACK (SES)
 * delivers the row, mail still goes out — so NO EMAIL_PROVIDER_DOWN fires — yet
 * ~100% of mail is quietly riding the fallback. drainOutbox must raise a
 * throttled WARN (EMAIL_PRIMARY_PROVIDER_DEGRADED) in exactly that case.
 *
 * These are adversarial:
 *   - a RECIPIENT-specific primary failure (bad address the fallback accepted)
 *     is NOT a degradation and must NOT alert,
 *   - a clean primary send must NOT alert,
 *   - the WARN is throttled so a burst of fallback sends alerts only once.
 *
 * The module-level throttle timestamp is reset per test via vi.resetModules() +
 * a fresh dynamic import, so each test starts un-throttled.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { EmailProvider, EmailProviderSendResult } from "../providers";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    emailOutbox: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    systemAlert: {
      updateMany: vi.fn(),
    },
    // Cost-dashboard metering (lib/usage/meter.ts) shares this mocked
    // @/lib/prisma module — present so a "sent" outcome's meterUsage call
    // resolves cleanly instead of noisily exercising real fail-open.
    usageMonthly: {
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const { recordAlertMock } = vi.hoisted(() => ({
  recordAlertMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    computeFingerprint: (
      source: string,
      code: string,
      entityType?: string | null,
      entityId?: string | null,
    ) =>
      entityType && entityId
        ? `${source}:${code}:${entityType}:${entityId}`
        : `${source}:${code}`,
  }),
);

function makeStubProvider(
  name: "resend" | "ses",
  result: EmailProviderSendResult,
): EmailProvider {
  return { name, send: vi.fn().mockResolvedValue(result) };
}

function makeOutboxRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "outbox-1",
    messageKey: "post-success:post-123",
    to: "user@example.com",
    subject: "Your post is live",
    htmlBody: "<p>hi</p>",
    status: "PENDING",
    attempts: [],
    createdAt: new Date(),
    sentAt: null,
    failedAt: null,
    provider: null,
    providerMessageId: null,
    lastError: null,
    ...overrides,
  };
}

// Fresh import each test so the module-level throttle (lastPrimaryDegradedAlertAt)
// starts at 0 and never leaks a suppressed state between tests.
async function freshDrain() {
  vi.resetModules();
  const mod = await import("../outbox");
  return mod.drainOutbox;
}

const DEGRADED = "EMAIL_PRIMARY_PROVIDER_DEGRADED";

function degradedCalls() {
  return recordAlertMock.mock.calls.filter(
    (c) => (c[0] as { code?: string } | undefined)?.code === DEGRADED,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.emailOutbox.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
});

describe("drainOutbox — silent-fallback watchdog (task #182)", () => {
  it("raises a WARN when Resend SYSTEMICALLY fails but SES delivers", async () => {
    const drainOutbox = await freshDrain();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow()]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "The rippleugc.com domain is not verified",
      failureKind: "systemic",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-1",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    // Mail still went out via the fallback.
    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(ses.send).toHaveBeenCalledOnce();

    // ...but the degradation was surfaced exactly once, as a WARN, naming both
    // providers and carrying the systemic cause.
    const calls = degradedCalls();
    expect(calls).toHaveLength(1);
    const payload = calls[0][0] as { severity: string; message: string };
    expect(payload.severity).toBe("WARN");
    expect(payload.message).toContain("resend");
    expect(payload.message).toContain("ses");
    expect(payload.message.toLowerCase()).toContain("not verified");
  });

  it("does NOT alert when the primary failure was RECIPIENT-specific (one bad address)", async () => {
    const drainOutbox = await freshDrain();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow()]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "invalid recipient address",
      failureKind: "recipient",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-1",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result).toEqual({ sent: 1, failed: 0, unknown: 0, retried: 0, skipped: 0 });
    expect(ses.send).toHaveBeenCalledOnce();
    // A single bad recipient the fallback happened to accept is NOT a platform
    // degradation — no watchdog WARN.
    expect(degradedCalls()).toHaveLength(0);
  });

  it("does NOT alert on a clean primary send", async () => {
    const drainOutbox = await freshDrain();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([makeOutboxRow()]);
    prismaMock.user.findFirst.mockResolvedValueOnce(null);

    const resend = makeStubProvider("resend", {
      status: "sent",
      providerMessageId: "resend-1",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-1",
    });

    await drainOutbox({ providers: [resend, ses] });

    expect(resend.send).toHaveBeenCalledOnce();
    expect(ses.send).not.toHaveBeenCalled();
    expect(degradedCalls()).toHaveLength(0);
  });

  it("throttles: a burst of fallback deliveries in one drain alerts only ONCE", async () => {
    const drainOutbox = await freshDrain();
    prismaMock.emailOutbox.findMany.mockResolvedValueOnce([
      makeOutboxRow({ id: "row-1", messageKey: "k1" }),
      makeOutboxRow({ id: "row-2", messageKey: "k2" }),
      makeOutboxRow({ id: "row-3", messageKey: "k3" }),
    ]);
    prismaMock.user.findFirst.mockResolvedValue(null);

    // Every row: resend systemic-fails, ses delivers.
    const resend = makeStubProvider("resend", {
      status: "definite-failure",
      error: "Resend is not configured (missing RESEND_API_KEY)",
      failureKind: "systemic",
    });
    const ses = makeStubProvider("ses", {
      status: "sent",
      providerMessageId: "ses-x",
    });

    const result = await drainOutbox({ providers: [resend, ses] });

    expect(result.sent).toBe(3);
    // Three fallback deliveries, but the WARN is throttled to a single alert.
    expect(degradedCalls()).toHaveLength(1);
  });
});

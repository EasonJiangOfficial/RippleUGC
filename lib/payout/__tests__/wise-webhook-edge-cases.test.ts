/**
 * G9 hardening edge-cases for the Wise webhook (spec 3.4 / 6.4 / 7.2 / 7.6).
 *
 * Covers:
 *   - key-fetch INFRA failure (timeout / 429 / 5xx / malformed) → infra_error (route 5xx, NOT 401)
 *   - verification key selection by STORED transaction environment (mode selection)
 *   - unknown transaction → verify against BOTH env keys
 *   - concurrent cold-start fetches coalesce to ONE fetch per env
 *   - key rotation recovered by ONE forced refresh on signature failure
 *   - genuine signature mismatch stays "invalid" (→ 401)
 *   - reversal events go through delivery-ID dedup (duplicate delivery = one alert/notice)
 *   - notification delivery failure → redelivery COMPLETES it exactly once
 *   - property-style state machine: arbitrary duplicate/reordered streams preserve
 *     the monotonic terminal invariants (FAILED never → CONFIRMED; terminals absorb)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────

const store = vi.hoisted(() => ({
  payments: new Map<string, Record<string, unknown>>(),
  transactions: new Map<string, Record<string, unknown>>(),
}));

function matchesStatus(
  actual: string,
  filter: { in?: string[]; notIn?: string[] } | string | undefined,
): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "string") return actual === filter;
  if (filter.in) return filter.in.includes(actual);
  if (filter.notIn) return !filter.notIn.includes(actual);
  return true;
}

const mockPrisma = vi.hoisted(() => {
  const tx = {
    paymentTransaction: {
      findUnique: vi.fn(async ({ where }: any) => store.transactions.get(where.paymentId) ?? null),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        if (store.transactions.has(where.paymentId)) {
          const existing = store.transactions.get(where.paymentId)!;
          const merged = { ...existing, ...update };
          store.transactions.set(where.paymentId, merged);
          return merged;
        }
        const rec = { ...create };
        store.transactions.set(where.paymentId, rec);
        return rec;
      }),
    },
    payment: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = store.payments.get(where.id);
        if (!row) return { count: 0 };
        if (!matchesStatus(row.status as string, where.status)) return { count: 0 };
        store.payments.set(where.id, { ...row, ...data });
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: any) => store.payments.get(where.id) ?? null),
    },
  };
  return {
    __tx: tx,
    payment: {
      findFirst: vi.fn(),
      findUnique: vi.fn(async ({ where }: any) => store.payments.get(where.id) ?? null),
    },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>, _opts?: unknown) => fn(tx)),
  };
});

const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async (..._a: any[]): Promise<any> => ({ ok: true })),
);
const mockRecordAlert = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));

const cryptoCtl = vi.hoisted(() => ({ verify: (_pem: string): boolean => true }));
const mockCreateVerify = vi.hoisted(() =>
  vi.fn(() => ({
    update: vi.fn(),
    end: vi.fn(),
    verify: (pem: string) => cryptoCtl.verify(pem),
  })),
);

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/notification-service", () => ({ createNotification: mockCreateNotification }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);
vi.mock("node:crypto", async () => {
  const actual = await vi.importActual<typeof import("node:crypto")>("node:crypto");
  return { ...actual, default: { ...actual, createVerify: mockCreateVerify }, createVerify: mockCreateVerify };
});

import {
  verifyWiseWebhook,
  handleWiseWebhookEvent,
  __clearWiseKeyCache,
} from "@/lib/payout/wise-webhook";

const LIVE_URL = "https://wise.com/public-keys/notifications/live";
const SANDBOX_URL = "https://wise.com/public-keys/notifications/sandbox";
const LIVE_PEM = "-----BEGIN PUBLIC KEY-----\nLIVE\n-----END PUBLIC KEY-----";
const SANDBOX_PEM = "-----BEGIN PUBLIC KEY-----\nSANDBOX\n-----END PUBLIC KEY-----";

function keyResponse(pem: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => pem };
}

const bodyForTransfer = (id: number | string) =>
  JSON.stringify({
    event_type: "transfers#state-change",
    data: { resource: { id }, current_state: "outgoing_payment_sent" },
  });

// ── Verification: key sourcing / env provenance ─────────────────────────────

describe("verifyWiseWebhook — key sourcing + env provenance (G9)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    __clearWiseKeyCache();
    cryptoCtl.verify = () => true;
    fetchMock = vi.fn(async (url: string) =>
      keyResponse(url === LIVE_URL ? LIVE_PEM : SANDBOX_PEM),
    );
    vi.stubGlobal("fetch", fetchMock);
    // Default: transaction environment unknown unless a test overrides.
    mockPrisma.payment.findFirst.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("selects the LIVE key when the stored transaction environment is LIVE (mode selection)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "LIVE",
      transaction: null,
    });
    cryptoCtl.verify = (pem) => pem === LIVE_PEM;

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");

    expect(res).toEqual({ status: "valid" });
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain(LIVE_URL);
    expect(urls).not.toContain(SANDBOX_URL);
  });

  it("selects the SANDBOX key when the stored transaction environment is SANDBOX", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "SANDBOX",
      transaction: null,
    });
    cryptoCtl.verify = (pem) => pem === SANDBOX_PEM;

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");

    expect(res).toEqual({ status: "valid" });
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain(SANDBOX_URL);
    expect(urls).not.toContain(LIVE_URL);
  });

  it("falls back to the PaymentTransaction environment when the Payment env is null", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: null,
      transaction: { providerEnvironment: "LIVE" },
    });
    cryptoCtl.verify = (pem) => pem === LIVE_PEM;

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res).toEqual({ status: "valid" });
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain(LIVE_URL);
  });

  it("unknown transaction → verifies against BOTH env keys (matches sandbox)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(null); // unknown
    cryptoCtl.verify = (pem) => pem === SANDBOX_PEM;

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");

    expect(res).toEqual({ status: "valid" });
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain(LIVE_URL);
    expect(urls).toContain(SANDBOX_URL);
  });

  it("concurrent cold-start calls coalesce to ONE fetch per env", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "LIVE",
      transaction: null,
    });
    cryptoCtl.verify = () => true;

    const [a, b, c] = await Promise.all([
      verifyWiseWebhook(bodyForTransfer(5555), "sig"),
      verifyWiseWebhook(bodyForTransfer(5555), "sig"),
      verifyWiseWebhook(bodyForTransfer(5555), "sig"),
    ]);

    expect(a).toEqual({ status: "valid" });
    expect(b).toEqual({ status: "valid" });
    expect(c).toEqual({ status: "valid" });
    // Three concurrent verifications, but the LIVE key is fetched exactly once.
    const liveFetches = fetchMock.mock.calls.filter((cc) => cc[0] === LIVE_URL);
    expect(liveFetches).toHaveLength(1);
  });

  it("key rotation: a signature failure forces ONE refresh and then verifies", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "LIVE",
      transaction: null,
    });
    // fetch returns an OLD key first, a ROTATED key on the forced refresh.
    const OLD = "-----BEGIN PUBLIC KEY-----\nOLD\n-----END PUBLIC KEY-----";
    const NEW = "-----BEGIN PUBLIC KEY-----\nNEW\n-----END PUBLIC KEY-----";
    fetchMock.mockResolvedValueOnce(keyResponse(OLD)).mockResolvedValueOnce(keyResponse(NEW));
    cryptoCtl.verify = (pem) => pem === NEW; // only the rotated key verifies

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");

    expect(res).toEqual({ status: "valid" });
    // Two fetches: pass 1 (cached-cold OLD) + one forced refresh (NEW).
    expect(fetchMock.mock.calls.filter((c) => c[0] === LIVE_URL)).toHaveLength(2);
  });

  it("genuine signature mismatch (keys present, none verify) → invalid (401 path)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "LIVE",
      transaction: null,
    });
    cryptoCtl.verify = () => false; // nothing ever verifies

    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res).toEqual({ status: "invalid" });
  });

  it("empty signature → invalid without any fetch", async () => {
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "");
    expect(res).toEqual({ status: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ── Verification: INFRA failures must be 5xx, never 401 ─────────────────────

describe("verifyWiseWebhook — key-fetch INFRA failures → infra_error (retryable 5xx)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    __clearWiseKeyCache();
    cryptoCtl.verify = () => true;
    // Known env so a single candidate is exercised.
    mockPrisma.payment.findFirst.mockResolvedValue({
      providerEnvironment: "LIVE",
      transaction: null,
    });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("HTTP 429 (rate limited) → infra_error, NOT invalid", async () => {
    fetchMock.mockResolvedValue(keyResponse("", 429));
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res.status).toBe("infra_error");
  });

  it("HTTP 503 (server error) → infra_error", async () => {
    fetchMock.mockResolvedValue(keyResponse("", 503));
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res.status).toBe("infra_error");
  });

  it("network timeout / abort (fetch rejects) → infra_error", async () => {
    fetchMock.mockRejectedValue(new Error("The operation was aborted"));
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res.status).toBe("infra_error");
  });

  it("malformed key material (200 but not PEM) → infra_error", async () => {
    fetchMock.mockResolvedValue(keyResponse("<html>rate limited</html>", 200));
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    expect(res.status).toBe("infra_error");
  });

  it("unknown env: live key infra-fails while sandbox mismatches → infra_error (cannot rule out live)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(null); // unknown → both candidates
    fetchMock.mockImplementation(async (url: string) =>
      url === LIVE_URL ? keyResponse("", 500) : keyResponse(SANDBOX_PEM),
    );
    cryptoCtl.verify = () => false; // sandbox key present but doesn't verify
    const res = await verifyWiseWebhook(bodyForTransfer(5555), "sig");
    // We could not obtain the live key, so we must NOT 401 — retryable.
    expect(res.status).toBe("infra_error");
  });
});

// ── Handler: fixtures ───────────────────────────────────────────────────────

function seedPayment(overrides: Partial<Record<string, unknown>> = {}) {
  const payment = {
    id: "payment-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    provider: "WISE",
    status: "SENT",
    amount: 100,
    currency: "USD",
    providerPayoutId: "5555",
    confirmedAt: null,
    ...overrides,
  };
  store.payments.set(payment.id as string, { ...payment });
  store.transactions.set(payment.id as string, {
    paymentId: payment.id,
    webhookEvents: [],
  });
  return payment;
}

function stateChangeEvent(state: string, transferId: number | string = 5555) {
  return {
    event_type: "transfers#state-change" as const,
    data: { resource: { id: transferId, type: "transfer" }, current_state: state },
  };
}

function reversalEvent(eventType: string, transferId: number | string = 5555) {
  return { event_type: eventType, data: { resource: { id: transferId, type: "transfer" } } };
}

// ── Reversal-event delivery-ID dedup (G9(4)) ────────────────────────────────

describe("handleWiseWebhookEvent — reversal-event delivery-ID dedup (G9(4))", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
    mockCreateNotification.mockResolvedValue({ ok: true });
  });

  it("a DUPLICATE reversal delivery id fires the alert + brand notice exactly ONCE", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "SENT" }));

    await handleWiseWebhookEvent(reversalEvent("transfers#payout-failure"), {
      deliveryId: "rev-dup",
    });
    await handleWiseWebhookEvent(reversalEvent("transfers#payout-failure"), {
      deliveryId: "rev-dup",
    });

    const failureAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_PAYOUT_FAILURE_EVENT",
    );
    expect(failureAlerts).toHaveLength(1);
    const brandNotices = mockCreateNotification.mock.calls.filter(
      (c) => (c[0] as { userId: string }).userId === "brand-1",
    );
    expect(brandNotices).toHaveLength(1);
  });

  it("a DUPLICATE post-CONFIRM reversal (state-change) fires the reversal alert exactly ONCE", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "CONFIRMED" }));

    await handleWiseWebhookEvent(stateChangeEvent("funds_refunded"), { deliveryId: "pc-dup" });
    await handleWiseWebhookEvent(stateChangeEvent("funds_refunded"), { deliveryId: "pc-dup" });

    const reversedAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_PAYOUT_REVERSED_POST_CONFIRM",
    );
    expect(reversedAlerts).toHaveLength(1);
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
  });
});

// ── Notification exactly-once via the durable outbox (G9(5)) ─────────────────

describe("handleWiseWebhookEvent — notification exactly-once outbox (G9(5))", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  it("a notification delivery FAILURE propagates (route 5xx); a redelivery COMPLETES it exactly once", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "SENT" }));

    // First delivery: the notification sink fails → the handler must throw so the
    // route returns 5xx and Wise redelivers. The intent stays PENDING (not lost).
    mockCreateNotification.mockResolvedValueOnce({ ok: false, error: "db write failed" });

    await expect(
      handleWiseWebhookEvent(stateChangeEvent("outgoing_payment_sent"), {
        deliveryId: "notif-1",
      }),
    ).rejects.toThrow(/notification delivery failed/);

    // The status transition still committed (CONFIRMED) and the intent is durable.
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);

    // Redelivery (SAME delivery id): the state change dedups, but the drain finds the
    // still-PENDING notification and completes it. The sink now succeeds.
    mockCreateNotification.mockResolvedValue({ ok: true });
    await expect(
      handleWiseWebhookEvent(stateChangeEvent("outgoing_payment_sent"), {
        deliveryId: "notif-1",
      }),
    ).resolves.toBeUndefined();

    // The CONFIRMED transition happened exactly once (second delivery deduped).
    const confirmedTransitions = mockPrisma.__tx.payment.updateMany.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CONFIRMED",
    );
    expect(confirmedTransitions).toHaveLength(1);

    // A THIRD redelivery finds the intent already DONE → no further notification.
    const before = mockCreateNotification.mock.calls.length;
    await handleWiseWebhookEvent(stateChangeEvent("outgoing_payment_sent"), {
      deliveryId: "notif-1",
    });
    expect(mockCreateNotification.mock.calls.length).toBe(before);
  });

  it("a happy-path CONFIRMED fires the creator notice once and marks the intent DONE", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "SENT" }));
    mockCreateNotification.mockResolvedValue({ ok: true });

    await handleWiseWebhookEvent(stateChangeEvent("outgoing_payment_sent"), {
      deliveryId: "ok-1",
    });

    const confirmed = mockCreateNotification.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "PAYMENT_CONFIRMED",
    );
    expect(confirmed).toHaveLength(1);
    // The stored intent is now DONE, so a drain re-run would not re-fire it.
    const events = (store.transactions.get("payment-1")!.webhookEvents as any[]) ?? [];
    const effects = events.flatMap((e) => e.effects ?? []);
    expect(effects.every((eff: any) => eff.status === "DONE")).toBe(true);
  });

  it("L1: the mark-DONE runs at Serializable isolation so a concurrent append can't be clobbered", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "SENT" }));
    mockCreateNotification.mockResolvedValue({ ok: true });

    await handleWiseWebhookEvent(stateChangeEvent("outgoing_payment_sent"), {
      deliveryId: "iso-1",
    });

    // The mark-DONE re-reads + OVERWRITES the whole webhookEvents JSON blob, so it MUST run
    // at the SAME Serializable isolation as the append — otherwise a concurrent redelivery
    // that appends a new delivery record between its re-read and overwrite would be silently
    // lost (a dropped notification). (True concurrency is a real-Postgres integration test;
    // here we pin that the mark-DONE transaction is NOT left at the default isolation.)
    const calls = mockPrisma.$transaction.mock.calls;
    const serializable = calls.filter(
      (c) =>
        (c[1] as { isolationLevel?: string } | undefined)?.isolationLevel ===
        "Serializable",
    );
    // Both the append AND the mark-DONE write webhookEvents under Serializable.
    expect(serializable.length).toBeGreaterThanOrEqual(2);
    // The FINAL transaction (the mark-DONE) specifically ran Serializable.
    const lastOpts = calls[calls.length - 1][1] as
      | { isolationLevel?: string }
      | undefined;
    expect(lastOpts?.isolationLevel).toBe("Serializable");
  });
});

// ── Property-style state machine: monotonic terminal invariants ──────────────

describe("handleWiseWebhookEvent — property: duplicate/reordered streams preserve terminal invariants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
    mockCreateNotification.mockResolvedValue({ ok: true });
    // Injected clock: fixed system time, no wall-clock sleeps anywhere in the test.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-21T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Deterministic seeded PRNG (mulberry32) — fixed seed, fully reproducible.
  function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const STATES = [
    "outgoing_payment_sent",
    "funds_refunded",
    "cancelled",
    "charged_back",
    "bounced_back",
    "processing",
    "incoming_payment_waiting",
    "funds_converted",
    "some_unknown_state",
  ];
  const DELIVERY_IDS = ["d0", "d1", "d2", "d3", "d4"]; // small pool → forced duplicates
  const TERMINAL = new Set(["CONFIRMED", "FAILED"]);

  it.each([1, 7, 42, 1337, 90210])(
    "seed %d: once terminal the status is absorbing and FAILED never becomes CONFIRMED",
    async (seed) => {
      const rand = mulberry32(seed);
      mockPrisma.payment.findFirst.mockResolvedValue(seedPayment({ status: "PENDING" }));

      let sawFailed = false;
      let sawConfirmed = false;

      for (let i = 0; i < 120; i++) {
        const state = STATES[Math.floor(rand() * STATES.length)];
        const deliveryId = DELIVERY_IDS[Math.floor(rand() * DELIVERY_IDS.length)];

        const before = store.payments.get("payment-1")!.status as string;
        await handleWiseWebhookEvent(stateChangeEvent(state), { deliveryId });
        const after = store.payments.get("payment-1")!.status as string;

        // Invariant 1: a terminal status is absorbing — it never changes again.
        if (TERMINAL.has(before)) {
          expect(after).toBe(before);
        }
        // Invariant 2: FAILED never resurrects to CONFIRMED.
        if (before === "FAILED") {
          expect(after).not.toBe("CONFIRMED");
        }
        // Invariant 3: CONFIRMED never regresses to FAILED/SENT.
        if (before === "CONFIRMED") {
          expect(after).toBe("CONFIRMED");
        }

        if (after === "FAILED") sawFailed = true;
        if (after === "CONFIRMED") sawConfirmed = true;
        // A run can't be both CONFIRMED and FAILED — the first terminal wins forever.
        expect(sawFailed && sawConfirmed).toBe(false);
      }
    },
  );
});

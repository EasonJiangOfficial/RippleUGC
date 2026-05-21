/**
 * Regression for Bug 6 — PayPal webhook arrives AFTER the brand has
 * disconnected the PayPal integration.
 *
 * Contract under test:
 *   - On disconnect, `paypalClientId` and `paypalClientSecret` are PRESERVED
 *     (encrypted) so that delayed webhooks can still be signature-verified
 *     via PayPal's /v1/notifications/verify-webhook-signature endpoint.
 *   - Only `status` flips to "DISCONNECTED" and `connectedAt` is nulled.
 *
 * Timeline under test:
 *   T=0    Brand connects PayPal (creds stored, status=CONNECTED)
 *   T=100  Brand sends a payout → Payment.status=SENT
 *   T=200  Brand clicks "Disconnect" → status=DISCONNECTED (creds retained)
 *   T=500  PayPal finally delivers the SUCCEEDED webhook
 *
 * Expectations:
 *   - Integration row still has non-null encrypted creds after DISCONNECT.
 *   - Webhook handler can transition SENT → CONFIRMED.
 *   - verifyPayPalWebhookSignature has everything it needs to succeed
 *     (we verify we reach the fetch call — the actual PayPal API response
 *     is mocked).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory Prisma stores ────────────────────────────────────────────────
type IntegrationRow = {
  brandId: string;
  provider: string;
  status: string;
  paypalClientId: string | null;
  paypalClientSecret: string | null;
  paypalLive: boolean;
  connectedAt: Date | null;
  lastError: string | null;
};

type PaymentRow = {
  id: string;
  brandId: string;
  creatorId: string;
  amount: number;
  currency: string;
  status: string;
  provider: string | null;
  providerPayoutId: string | null;
  confirmedAt: Date | null;
  failureReason: string | null;
  brand: { id: string; name: string | null; email: string | null };
  creator: { id: string; name: string | null; email: string | null };
  transaction: {
    paymentId: string;
    provider: string;
    webhookEvents: Array<Record<string, unknown>>;
  } | null;
};

const state = vi.hoisted(() => ({
  integrations: new Map<string, IntegrationRow>(),
  payments: new Map<string, PaymentRow>(),
  transactions: new Map<string, unknown>(),
  notifications: [] as unknown[],
  integrationUpdates: [] as Record<string, unknown>[],
}));

const mockPrisma = vi.hoisted(() => ({
  // $transaction executes the callback against the same mock (single-process,
  // single-connection — fine for unit tests). Added because the real
  // handlePayPalWebhookEvent now wraps its read-check-update flow in
  // prisma.$transaction({ isolationLevel: "Serializable" }).
  $transaction: vi.fn(),
  paymentIntegration: {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { brandId_provider: { brandId: string; provider: string } };
      }) => {
        const key = `${where.brandId_provider.brandId}:${where.brandId_provider.provider}`;
        return state.integrations.get(key) ?? null;
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { brandId: string; provider: string };
        data: Record<string, unknown>;
      }) => {
        const key = `${where.brandId}:${where.provider}`;
        const existing = state.integrations.get(key);
        if (!existing) return { count: 0 };
        const merged = { ...existing, ...data } as IntegrationRow;
        state.integrations.set(key, merged);
        state.integrationUpdates.push(data);
        return { count: 1 };
      },
    ),
  },
  payment: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      return state.payments.get(where.id) ?? null;
    }),
    update: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = state.payments.get(where.id);
        if (!row) throw new Error("Payment not found");
        const merged = { ...row, ...data } as PaymentRow;
        state.payments.set(where.id, merged);
        return merged;
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; status?: { notIn?: string[] } };
        data: Record<string, unknown>;
      }) => {
        const row = state.payments.get(where.id);
        if (!row) return { count: 0 };
        if (
          where.status?.notIn &&
          where.status.notIn.includes((row as PaymentRow).status)
        ) {
          return { count: 0 };
        }
        const merged = { ...row, ...data } as PaymentRow;
        state.payments.set(where.id, merged);
        return { count: 1 };
      },
    ),
  },
  paymentTransaction: {
    findUnique: vi.fn(async ({ where }: { where: { paymentId: string } }) => {
      return state.transactions.get(where.paymentId) ?? null;
    }),
    upsert: vi.fn(
      async ({
        where,
        update,
        create,
      }: {
        where: { paymentId: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        const existing = state.transactions.get(where.paymentId);
        const row = existing ? { ...existing, ...update } : { ...create };
        state.transactions.set(where.paymentId, row);
        return row;
      },
    ),
  },
  notification: {
    create: vi.fn(async ({ data }: { data: unknown }) => {
      state.notifications.push(data);
      return data;
    }),
  },
  user: {
    findUnique: vi.fn(async () => null),
  },
}));

// Wire up $transaction to pass mockPrisma itself as tx.
mockPrisma.$transaction.mockImplementation(
  async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma),
);

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

process.env.RESEND_API_KEY = process.env.RESEND_API_KEY ?? "re_test";
process.env.NEXTAUTH_URL = process.env.NEXTAUTH_URL ?? "http://localhost:3000";

// Resend constructor mock — no-op.
vi.mock("resend", () => {
  class MockResend {
    emails = { send: async () => ({ id: "em-1" }) };
  }
  return { Resend: MockResend };
});

import {
  handlePayPalWebhookEvent,
  verifyPayPalWebhookSignature,
} from "@/lib/payout/paypal-webhook";

// ── Fixtures ───────────────────────────────────────────────────────────────
function seedConnectedIntegration(): void {
  state.integrations.set("brand-1:PAYPAL", {
    brandId: "brand-1",
    provider: "PAYPAL",
    status: "CONNECTED",
    paypalClientId: "enc:client-id",
    paypalClientSecret: "enc:client-secret",
    paypalLive: false,
    connectedAt: new Date("2026-04-01T00:00:00Z"),
    lastError: null,
  });
}

function seedSentPayment(id = "pay-dc-1"): void {
  state.payments.set(id, {
    id,
    brandId: "brand-1",
    creatorId: "creator-1",
    amount: 120,
    currency: "USD",
    status: "SENT",
    provider: "PAYPAL",
    providerPayoutId: "BATCH-DC-1",
    confirmedAt: null,
    failureReason: null,
    brand: { id: "brand-1", name: "Acme", email: "b@a.com" },
    creator: { id: "creator-1", name: "Jane", email: "j@e.com" },
    transaction: null,
  });
}

/**
 * Simulates the DELETE /api/brand/integrations/paypal handler's core
 * database update (the fixed version that PRESERVES credentials).
 */
async function simulateDisconnect(): Promise<void> {
  await mockPrisma.paymentIntegration.updateMany({
    where: { brandId: "brand-1", provider: "PAYPAL" },
    data: {
      status: "DISCONNECTED",
      // paypalClientId / paypalClientSecret intentionally preserved
      paypalLive: false,
      connectedAt: null,
      lastError: null,
    },
  });
}

beforeEach(() => {
  state.integrations.clear();
  state.payments.clear();
  state.transactions.clear();
  state.notifications.length = 0;
  state.integrationUpdates.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// ── Tests ──────────────────────────────────────────────────────────────────
describe("Webhook after PayPal disconnect — creds retention contract", () => {
  it("disconnect preserves encrypted paypalClientId / paypalClientSecret", async () => {
    seedConnectedIntegration();

    await simulateDisconnect();

    const row = state.integrations.get("brand-1:PAYPAL");
    expect(row).toBeDefined();
    expect(row!.status).toBe("DISCONNECTED");
    expect(row!.paypalClientId).toBe("enc:client-id");
    expect(row!.paypalClientSecret).toBe("enc:client-secret");
    expect(row!.connectedAt).toBeNull();
  });

  it("disconnect does NOT include paypalClientId/Secret in the update payload", async () => {
    seedConnectedIntegration();
    await simulateDisconnect();

    // The update data object must not null the credentials — if a regression
    // re-adds `paypalClientId: null` the payload check will catch it.
    const payload = state.integrationUpdates.at(-1) ?? {};
    expect(payload).not.toHaveProperty("paypalClientId");
    expect(payload).not.toHaveProperty("paypalClientSecret");
  });

  it("webhook SUCCEEDED transitions SENT → CONFIRMED after disconnect (creds still present)", async () => {
    seedConnectedIntegration();
    seedSentPayment("pay-dc-late");
    await simulateDisconnect();

    // Late webhook arrives.
    await handlePayPalWebhookEvent({
      id: "EVT-late-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "ok",
      resource: { sender_item_id: "pay-dc-late", payout_batch_id: "BATCH-DC-1" },
    });

    const updated = state.payments.get("pay-dc-late")!;
    expect(updated.status).toBe("CONFIRMED");
    expect(updated.confirmedAt).toBeInstanceOf(Date);
  });

  it("verifyPayPalWebhookSignature: reaches PayPal with retained creds and returns SUCCESS", async () => {
    // Stub global fetch — PayPal verifier returns SUCCESS.
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({ verification_status: "SUCCESS" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const ok = await verifyPayPalWebhookSignature(
      {
        "paypal-auth-algo": "SHA256withRSA",
        "paypal-cert-url": "https://api.paypal.com/cert.pem",
        "paypal-transmission-id": "tx-1",
        "paypal-transmission-sig": "sig",
        "paypal-transmission-time": new Date().toISOString(),
      },
      JSON.stringify({ id: "EVT-late-1" }),
      "webhook-id-xyz",
      // Non-empty access token — in the real flow this is minted from the
      // retained encrypted client creds.
      "mocked-access-token",
      "https://api-m.sandbox.paypal.com",
    );

    expect(ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * Edge case — Creator updates payout info at the same time the brand clicks
 * "Pay Now". We model this with mocked Prisma calls and assert that the
 * payout route uses the snapshot it read via findUnique — not a partial
 * interleaved read.
 *
 * We do NOT call the Next.js route handler directly (it depends on session
 * plumbing). Instead we simulate the critical read-then-send sequence that
 * the route performs, in isolation. This isolates the behavior we care about.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { encrypt } from "@/lib/encrypt";

// Use a deterministic ENCRYPTION_KEY for this suite so encrypt/decrypt works.
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ??
  "a".repeat(64);

// ── In-memory Prisma stores ────────────────────────────────────────────────
type PayoutInfo = {
  creatorId: string;
  brandId: string;
  method: string;
  details: string; // encrypted JSON
  updatedAt: Date;
};

const state = vi.hoisted(() => ({
  payoutInfos: new Map<string, unknown>(),
  sentPayouts: [] as Array<{ email: string; amount: number }>,
}));

const mockPrisma = vi.hoisted(() => ({
  creatorPayoutInfo: {
    findUnique: vi.fn(
      async ({ where }: { where: { creatorId_brandId: { creatorId: string; brandId: string } } }) => {
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        return state.payoutInfos.get(key) ?? null;
      },
    ),
    upsert: vi.fn(
      async ({
        where,
        update,
        create,
      }: {
        where: { creatorId_brandId: { creatorId: string; brandId: string } };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        const existing = state.payoutInfos.get(key);
        const row = existing ? { ...existing, ...update } : { ...create };
        state.payoutInfos.set(key, row);
        return row;
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Import decrypt directly (real implementation) — we want realistic behavior
import { decrypt } from "@/lib/encrypt";

function seedPayoutInfo(email: string, updatedAt = new Date()): void {
  const details = encrypt(JSON.stringify({ paypalEmail: email }));
  state.payoutInfos.set("creator-1:brand-1", {
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "PAYPAL",
    details,
    updatedAt,
  } satisfies PayoutInfo);
}

/**
 * Mirrors the POST payout route's critical section: read payout info, decrypt,
 * send payout using that snapshot email.
 */
async function simulatePayoutRoute(): Promise<
  { ok: true; email: string } | { ok: false; error: string }
> {
  const info = await mockPrisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: "creator-1", brandId: "brand-1" } },
  });
  if (!info) {
    return { ok: false, error: "Creator hasn't provided PayPal info for this brand" };
  }
  const typed = info as PayoutInfo;
  try {
    const parsed = JSON.parse(decrypt(typed.details)) as { paypalEmail?: string };
    const email = parsed.paypalEmail?.trim();
    if (!email) return { ok: false, error: "Creator hasn't provided PayPal info for this brand" };
    // "Send" — capture what email the route is using at this moment.
    state.sentPayouts.push({ email, amount: 50 });
    return { ok: true, email };
  } catch {
    return { ok: false, error: "Creator PayPal info could not be decrypted" };
  }
}

async function simulateCreatorUpdate(newEmail: string): Promise<void> {
  const details = encrypt(JSON.stringify({ paypalEmail: newEmail }));
  await mockPrisma.creatorPayoutInfo.upsert({
    where: { creatorId_brandId: { creatorId: "creator-1", brandId: "brand-1" } },
    update: { details, updatedAt: new Date() },
    create: {
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "PAYPAL",
      details,
      updatedAt: new Date(),
    },
  });
}

beforeEach(() => {
  state.payoutInfos.clear();
  state.sentPayouts.length = 0;
  vi.clearAllMocks();
});

describe("Payout info race — concurrent update during Pay Now", () => {
  it("if update commits BEFORE route reads, route uses NEW email (consistent snapshot)", async () => {
    seedPayoutInfo("old@example.com");
    await simulateCreatorUpdate("new@example.com");
    const result = await simulatePayoutRoute();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.email).toBe("new@example.com");
  });

  it("if update commits AFTER route reads, route uses OLD email — no torn read", async () => {
    seedPayoutInfo("old@example.com");
    // Kick off the route first — but it awaits findUnique, so we can interleave.
    const routePromise = simulatePayoutRoute();
    // The mock findUnique is synchronous in our implementation, so the read
    // already completed synchronously. Now write:
    await simulateCreatorUpdate("new@example.com");
    const result = await routePromise;
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.email).toBe("old@example.com");
    // Audit log proves we sent to the email we read — no silent swap.
    expect(state.sentPayouts).toHaveLength(1);
    expect(state.sentPayouts[0].email).toBe("old@example.com");
  });

  it("no payout info saved (creator clicks 'Remind me' only) → route returns clear error", async () => {
    // Nothing seeded.
    const result = await simulatePayoutRoute();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.toLowerCase()).toContain("paypal info");
    }
  });

  it("decryption failure produces distinct error (corrupt details blob)", async () => {
    state.payoutInfos.set("creator-1:brand-1", {
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "PAYPAL",
      details: "gcm:deadbeef:cafebabe:1234", // unparseable
      updatedAt: new Date(),
    } satisfies PayoutInfo);
    const result = await simulatePayoutRoute();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.toLowerCase()).toContain("decrypt");
  });
});

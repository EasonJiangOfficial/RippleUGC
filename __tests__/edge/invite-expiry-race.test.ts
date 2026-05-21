/**
 * Edge case — Brand invite expires at the exact moment the creator clicks
 * the magic link.
 *
 * We model the GET /api/invites/[token] handler's expiry branch:
 *
 *   const expired = invite.status === "PENDING" && invite.expiresAt < now;
 *
 * Note the strict `<`. We verify:
 *   - expiresAt = now - 1ms → expired=true
 *   - expiresAt = now + 1ms → expired=false
 *   - expiresAt EXACTLY equal to now → expired=false (not strictly less than)
 *   - status=ACCEPTED → token is no longer usable regardless of expiresAt
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Invite = {
  token: string;
  status: string;
  expiresAt: Date;
  acceptedAt: Date | null;
};

const state = vi.hoisted(() => ({
  invites: new Map<string, unknown>(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandInvite: {
    findUnique: vi.fn(async ({ where }: { where: { token: string } }) => {
      return state.invites.get(where.token) ?? null;
    }),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Mirror the handler's expiry logic (the real handler also signs a brand
// logo URL; we skip that — we're testing expiry arithmetic only).
function evaluateInvite(invite: Invite | null, now: Date):
  | { kind: "not-found" }
  | { kind: "active" }
  | { kind: "expired" }
  | { kind: "used" } {
  if (!invite) return { kind: "not-found" };
  if (invite.status === "ACCEPTED") return { kind: "used" };
  if (invite.status === "CANCELLED" || invite.status === "EXPIRED") {
    return { kind: "expired" };
  }
  if (invite.status === "PENDING" && invite.expiresAt < now) {
    return { kind: "expired" };
  }
  return { kind: "active" };
}

beforeEach(() => {
  state.invites.clear();
  vi.clearAllMocks();
});

describe("Invite expiry race", () => {
  it("expiresAt = now - 1ms → EXPIRED", () => {
    const now = new Date("2026-04-11T10:00:00.000Z");
    const expiresAt = new Date(now.getTime() - 1);
    const invite: Invite = {
      token: "t1",
      status: "PENDING",
      expiresAt,
      acceptedAt: null,
    };
    expect(evaluateInvite(invite, now).kind).toBe("expired");
  });

  it("expiresAt = now + 1ms → ACTIVE (still valid)", () => {
    const now = new Date("2026-04-11T10:00:00.000Z");
    const expiresAt = new Date(now.getTime() + 1);
    const invite: Invite = {
      token: "t2",
      status: "PENDING",
      expiresAt,
      acceptedAt: null,
    };
    expect(evaluateInvite(invite, now).kind).toBe("active");
  });

  it("expiresAt EXACTLY equal to now → ACTIVE (strict < comparator)", () => {
    const now = new Date("2026-04-11T10:00:00.000Z");
    const expiresAt = new Date(now.getTime());
    const invite: Invite = {
      token: "t3",
      status: "PENDING",
      expiresAt,
      acceptedAt: null,
    };
    expect(evaluateInvite(invite, now).kind).toBe("active");
  });

  it("once status=ACCEPTED, expiresAt is irrelevant — token is 'used'", () => {
    const now = new Date("2026-04-11T10:00:00.000Z");
    const futureExpiry = new Date(now.getTime() + 86_400_000);
    const invite: Invite = {
      token: "t4",
      status: "ACCEPTED",
      expiresAt: futureExpiry,
      acceptedAt: new Date(now.getTime() - 1000),
    };
    expect(evaluateInvite(invite, now).kind).toBe("used");
  });

  it("status=CANCELLED is treated as non-active (expired semantics)", () => {
    const now = new Date("2026-04-11T10:00:00.000Z");
    const invite: Invite = {
      token: "t5",
      status: "CANCELLED",
      expiresAt: new Date(now.getTime() + 1000),
      acceptedAt: null,
    };
    expect(evaluateInvite(invite, now).kind).toBe("expired");
  });

  it("unknown token → not-found (via Prisma lookup)", async () => {
    const found = await mockPrisma.brandInvite.findUnique({ where: { token: "nope" } });
    expect(found).toBeNull();
    expect(evaluateInvite(null, new Date()).kind).toBe("not-found");
  });

  /**
   * OPEN ISSUE (documented):
   * The handler reads `invite.expiresAt < now` with `now = new Date()` freshly
   * computed inside the handler. If the creator clicks exactly at the expiry
   * ms, the exact-equality case returns active — which is fine. But a
   * background job that flips PENDING→EXPIRED for cleanup might race and mark
   * the invite EXPIRED before the creator's request lands. There's no
   * explicit test for the 3-way race here (client request ↔ cleanup job ↔
   * accept POST). Recommend a DB transaction with row-level lock at accept
   * time.
   */
});

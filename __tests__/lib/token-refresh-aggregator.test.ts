/**
 * ensureFreshAccountToken — aggregator rows pass through untouched.
 *
 * The skip was `provider === "POST_FOR_ME"`. OUTSTAND was safe only by accident
 * (its tokenExpiresAt happens to be null); a single row written with an expiry
 * would have driven a refresh of a credential we do not hold. Now it is safe on
 * purpose, via the shared table.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  prisma: { connectedAccount: { findUnique: vi.fn(), update: vi.fn() } },
  axiosPost: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("axios", () => ({
  default: { post: (...a: unknown[]) => mocks.axiosPost(...a) },
  isAxiosError: () => false,
}));
vi.mock("@/lib/notifications", () => ({ sendTokenExpiryEmail: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

import { ensureFreshAccountToken } from "@/lib/token-refresh";

function account(provider: string, expiresAt: Date | null): ConnectedAccount {
  return {
    id: "acc1",
    userId: "u1",
    platform: "TIKTOK",
    provider,
    accessToken: "outstand:12345",
    refreshToken: null,
    tokenExpiresAt: expiresAt,
  } as unknown as ConnectedAccount;
}

beforeEach(() => vi.clearAllMocks());

describe("ensureFreshAccountToken", () => {
  // POST_FOR_ME is deliberately NOT parameterized in here: the old code already
  // skipped it, so that case cannot fail against the bug and would prove
  // nothing. The shared table is what keeps both providers on this path.
  it("returns an OUTSTAND row unchanged even with an expired tokenExpiresAt", async () => {
    const acc = account("OUTSTAND", new Date(Date.now() - 60 * 60 * 1000));

    await expect(ensureFreshAccountToken(acc)).resolves.toBe(acc);
    expect(mocks.axiosPost).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.findUnique).not.toHaveBeenCalled();
  });
});

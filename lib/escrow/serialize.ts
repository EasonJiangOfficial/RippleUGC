/**
 * JSON-boundary helper for EscrowAccount rows.
 *
 * `lifetimeDepositedCents` / `lifetimePaidOutCents` were widened Int -> BigInt
 * by U1's round-2 hardening pass (unbounded lifetime accumulators — an Int
 * caps at ~$21.4M). `NextResponse.json` (plain `JSON.stringify` underneath)
 * throws `TypeError: Do not know how to serialize a BigInt` on an
 * unconverted BigInt field — every route that returns an EscrowAccount row
 * (or a brand list containing one) MUST run it through this first. Converts
 * to `Number`, matching the codebase's established `sizeBytes`-style
 * convention for cents-scale monetary fields (see app/api/videos/route.ts,
 * app/api/posts/[id]/route.ts) rather than a string — no realistic escrow
 * lifetime total gets remotely close to Number.MAX_SAFE_INTEGER (2^53) cents.
 *
 * Copied verbatim from U6's lib/escrow/serialize.ts (feat/escrow-admin,
 * 69398e46) rather than merging that whole branch (69 files, unrelated
 * admin-UI surface) — this file has zero imports/dependencies, so a direct
 * copy is byte-identical to what a cherry-pick of just this file would give.
 */
export function serializeEscrowAccountForJson<
  T extends {
    lifetimeDepositedCents: bigint | number;
    lifetimePaidOutCents: bigint | number;
  },
>(
  account: T,
): Omit<T, "lifetimeDepositedCents" | "lifetimePaidOutCents"> & {
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
} {
  return {
    ...account,
    lifetimeDepositedCents: Number(account.lifetimeDepositedCents),
    lifetimePaidOutCents: Number(account.lifetimePaidOutCents),
  };
}

/** Null-safe wrapper — the overview/brand-detail routes' `account` can be
 * `null` (no EscrowAccount created yet for this brand). */
export function serializeEscrowAccountForJsonOrNull<
  T extends {
    lifetimeDepositedCents: bigint | number;
    lifetimePaidOutCents: bigint | number;
  },
>(account: T | null): ReturnType<typeof serializeEscrowAccountForJson<T>> | null {
  return account ? serializeEscrowAccountForJson(account) : null;
}

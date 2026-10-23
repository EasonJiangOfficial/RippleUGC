/**
 * In-memory fake Prisma client covering exactly the credit* model surface
 * lib/credits/* uses. NOT a test file itself (no `.test.` in the name) — a
 * shared helper imported by the credit suites.
 *
 * Deliberately modeled on lib/escrow/__tests__/fake-prisma.ts, including the
 * three properties that make a fake-Prisma test NON-VACUOUS. Read this before
 * writing a credit test, because a fake that lacks these lets a test pass while
 * asserting nothing about the real `where` clause or the real transaction:
 *
 *   1. `updateMany` is a GENERIC, field-by-field guarded update. Every key in
 *      `where` besides `id` must strictly equal the CURRENT row's value or the
 *      call returns `{ count: 0 }` and writes NOTHING. That is what makes the
 *      production `WHERE id = ? AND version = ?` CAS genuinely testable: delete
 *      `version` from the predicate and the concurrency test goes green — which
 *      is exactly why the concurrency test asserts the FINAL BALANCE, not just
 *      that an error was thrown.
 *   2. Unique constraints are REAL. Duplicate `idempotencyKey`, duplicate
 *      (creditAccountId, cycleKey, kind), and duplicate `userId` each throw an
 *      object that is `instanceof Prisma.PrismaClientKnownRequestError` with
 *      `code: "P2002"` — the same shape lib/credits/tx.ts's
 *      `isUniqueConstraintError` matches. A fake that returned success here
 *      would make every idempotency test meaningless.
 *   3. Advisory locks are OBSERVABLE, not swallowed. `$executeRaw` records the
 *      lock key and its ORDER (`lockLog`, `txLockScopes`), and
 *      `setLockEnforcement(true)` turns a balance-mutating write that skipped
 *      its lock into a loud `UnlockedCreditWriteError`. In the escrow suite this
 *      was originally a bare `return 0`, which meant deleting the lock
 *      acquisition outright left the whole suite green. Do not regress that.
 *
 * Also mirrors real Prisma semantics the code under test depends on:
 *   - `aggregate` sums return `null` (not 0) when nothing matches;
 *   - every read returns a fresh shallow copy, so a caller can never mutate the
 *     store by mutating a returned object.
 */
import { Prisma } from "@prisma/client";
import type { Plan } from "@prisma/client";
import type { PrismaTx } from "@/lib/credits/tx";

export interface FakeCreditAccountRow {
  id: string;
  userId: string;
  balanceCredits: number;
  planBalanceCredits: number;
  currentCycleKey: string | null;
  // ⚠️ `number`, NOT `bigint`, SINCE 2026-08-12 — see the DECIMAL COERCION
  // note below. Both rollups can hold a fractional value now.
  lifetimeGrantedCredits: number;
  lifetimeSpentCredits: number;
  status: "ACTIVE" | "FROZEN";
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface FakeCreditLedgerEntryRow {
  id: string;
  creditAccountId: string;
  userId: string;
  type: string;
  amountCredits: number;
  balanceAfterCredits: number;
  planAmountCredits: number | null;
  rateVersion: number;
  action: string | null;
  unitCount: number | null;
  cycleKey: string | null;
  refType: string | null;
  refId: string | null;
  idempotencyKey: string;
  memo: string | null;
  createdById: string | null;
  createdAt: Date;
}

/**
 * The columns `CREDIT_EFFECTIVE_PLAN_SELECT` asks for, plus `createdAt` — the
 * BILLING ANCHOR the cycle driver derives every `cycleKey` from
 * (lib/credits/billing-cycle.ts). Without it a driver test could not tell an
 * anniversary-billed user from a calendar-month one, which is the single
 * behaviour that suite exists to pin.
 */
export interface FakeUserRow {
  id: string;
  plan: Plan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  createdAt: Date;
  adminRole?: string | null;
  /** A SCOPED admin keeps `adminRole` USER and lists capabilities here. */
  adminCapabilities?: string[];
}

export interface FakeCreditCycleEventRow {
  id: string;
  creditAccountId: string;
  userId: string;
  cycleKey: string;
  kind: "GRANT" | "EXPIRY";
  // ⚠️ `number` here is the STORAGE type — see the DECIMAL COERCION note
  // below. SINCE 2026-08-15 (migration `20260815090000_credit_cycle_event_decimal`)
  // the real column is `Decimal`, not `Int`: `expireCycleCreditsInTx` writes
  // `creditsApplied: toExpire`, and `toExpire` is a fractional balance under
  // rate table v3. The client-facing boundary (`findUnique`/`create`) coerces
  // to `Prisma.Decimal`, same as the account/ledger delegates.
  creditsApplied: number;
  ledgerEntryId: string | null;
  idempotencyKey: string;
  createdAt: Date;
}

export interface FakeCreditKillSwitchRow {
  id: string;
  engaged: boolean;
  reason: string | null;
  engagedBy: string | null;
  engagedAt: Date | null;
  updatedAt: Date;
}

/**
 * ⚠️ DECIMAL COERCION — ADDED 2026-08-12 with the `Int` → `Decimal` migration
 * on `CreditAccount.{balanceCredits,lifetimeGrantedCredits,
 * lifetimeSpentCredits}` and `CreditLedgerEntry.{amountCredits,
 * balanceAfterCredits}`. Real Postgres/Prisma returns a `Prisma.Decimal`
 * instance for these columns, and `lib/credits/ledger.ts` calls `.plus()` /
 * `.toNumber()` / `.isNegative()` on them — a fake that stored and returned
 * plain numbers would make every one of those calls throw
 * "X is not a function" in a unit test while the real client works fine,
 * which is the exact non-vacuous-fake failure this file's header warns about.
 *
 * The Maps below keep storing PLAIN NUMBERS internally (so every existing
 * test that reads `fp.accounts.get(id).balanceCredits` as a number, or seeds
 * a row with a plain number, keeps working unchanged) — only the boundary
 * that mimics a Prisma round-trip (`findUnique`, `create`, `aggregate`'s
 * `_sum`, and the CAS write path) coerces to/from `Prisma.Decimal`, exactly
 * where a real client would.
 */
function toDecimal(n: number): Prisma.Decimal {
  return new Prisma.Decimal(n);
}

/** Unwrap whatever `applyUpdateData` might receive for a Decimal-column key:
 *  a `Prisma.Decimal` (from `ledger.ts`'s `.plus()`), a plain number (from a
 *  test seeding a row directly), or an `{ increment }` op (handled by the
 *  caller before this runs). */
function toStoredNumber(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  return value as number;
}

/**
 * The TYPE a real Prisma round-trip returns: every `K` field becomes
 * `Prisma.Decimal`, matching what the generated client actually types those
 * columns as now. Distinct from the STORAGE type (`T`, plain numbers) so a
 * caller of `findUnique`/`create`/etc. sees `.toNumber()` as a real method —
 * without this, TS infers the storage type's `number` for a field that is a
 * `Prisma.Decimal` at runtime, and every `.toNumber()` call in a test using
 * this fake would be a compile error despite being exactly what a real
 * `PrismaTx` caller must write.
 */
type DecimalRow<T, K extends keyof T> = Omit<T, K> & { [P in K]: Prisma.Decimal };

function decimalRow<T extends Record<string, unknown>, K extends keyof T>(
  row: T,
  decimalKeys: readonly K[],
): DecimalRow<T, K> {
  const out: Record<string, unknown> = { ...row };
  for (const key of decimalKeys) {
    const v = row[key];
    if (typeof v === "number") out[key as string] = toDecimal(v);
  }
  return out as DecimalRow<T, K>;
}

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

/**
 * Thrown when a balance-mutating credit write runs in a transaction that never
 * acquired the matching `credit-account:<id>` advisory lock. See property (3)
 * in the file header — this is what stops the lock from being an unobservable
 * no-op in every suite.
 */
export class UnlockedCreditWriteError extends Error {
  constructor(operation: string, expectedKey: string, held: readonly string[]) {
    super(
      `[fake-prisma] LOCK DISCIPLINE VIOLATION: ${operation} ran WITHOUT the advisory lock ` +
        `${expectedKey}. Locks held by this transaction: ${
          held.length ? held.join(", ") : "(none)"
        }. Every balance-mutating credit write must run inside a transaction whose FIRST ` +
        `statement is acquireCreditAccountLock(tx, creditAccountId) — see lib/credits/tx.ts.`,
    );
    this.name = "UnlockedCreditWriteError";
    Object.setPrototypeOf(this, UnlockedCreditWriteError.prototype);
  }
}

/**
 * Extract the advisory-lock KEY from the `Prisma.sql` template lib/credits/tx.ts
 * passes to `$executeRaw`. Returns null for any other raw statement, so a
 * non-lock `$executeRaw` is never mistaken for a lock.
 */
function extractLockKey(arg: unknown): string | null {
  if (!arg || typeof arg !== "object") return null;
  const sql = arg as { strings?: readonly string[]; values?: readonly unknown[] };
  const text = Array.isArray(sql.strings) ? sql.strings.join("") : "";
  if (!text.includes("pg_advisory_xact_lock")) return null;
  const key = sql.values?.[0];
  return typeof key === "string" ? key : null;
}

function creditAccountLockKey(creditAccountId: string): string {
  return `credit-account:${creditAccountId}`;
}

/** Generic CAS predicate check — see property (1) in the file header. */
function matchesWhere(row: object, where: Record<string, unknown>): boolean {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(where)) {
    if (key === "id" || value === undefined) continue;
    if (value !== null && typeof value === "object" && "in" in (value as object)) {
      const members = (value as { in: unknown[] }).in;
      if (!members.includes(target[key])) return false;
      continue;
    }
    if (target[key] !== value) return false;
  }
  return true;
}

/** Decimal-column keys on each row shape — see the DECIMAL COERCION note above. */
const ACCOUNT_DECIMAL_KEYS = [
  "balanceCredits",
  "planBalanceCredits",
  "lifetimeGrantedCredits",
  "lifetimeSpentCredits",
] as const;
const LEDGER_ENTRY_DECIMAL_KEYS = ["amountCredits", "balanceAfterCredits", "planAmountCredits"] as const;
const CYCLE_EVENT_DECIMAL_KEYS = ["creditsApplied"] as const;

function applyUpdateData(row: object, data: Record<string, unknown>): void {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && "increment" in (value as object)) {
      const inc = (value as { increment: unknown }).increment;
      const current = target[key];
      target[key] =
        typeof current === "bigint"
          ? current + (inc as bigint)
          : (current as number) + (inc as number);
    } else if (
      (ACCOUNT_DECIMAL_KEYS as readonly string[]).includes(key) ||
      (LEDGER_ENTRY_DECIMAL_KEYS as readonly string[]).includes(key)
    ) {
      // Store the PLAIN NUMBER even when `ledger.ts` wrote a `Prisma.Decimal`
      // (e.g. `newBalance` from `.plus()`) — see the DECIMAL COERCION note.
      target[key] = toStoredNumber(value);
    } else {
      target[key] = value;
    }
  }
}

export function createFakePrisma() {
  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_${idCounter}`;
  };

  const lockLog: string[] = [];
  const txLockScopes: string[][] = [];
  let currentTxLocks: string[] | null = null;
  let lockEnforcement = false;
  /** When set, the NEXT creditKillSwitch.findUnique throws this (fail-closed tests). */
  let killSwitchReadError: Error | null = null;

  const requireAccountLock = (operation: string, creditAccountId: string | undefined): void => {
    if (!lockEnforcement) return;
    if (!creditAccountId) return;
    const expected = creditAccountLockKey(creditAccountId);
    const held = currentTxLocks ?? [];
    if (!held.includes(expected)) {
      throw new UnlockedCreditWriteError(operation, expected, held);
    }
  };

  const accounts = new Map<string, FakeCreditAccountRow>();
  const accountsByUser = new Map<string, string>();
  const ledgerEntries = new Map<string, FakeCreditLedgerEntryRow>();
  const ledgerByIdemKey = new Map<string, string>();
  const cycleEvents = new Map<string, FakeCreditCycleEventRow>();
  const cycleEventsByIdemKey = new Map<string, string>();
  const cycleEventsByTriple = new Map<string, string>();
  const killSwitchRows = new Map<string, FakeCreditKillSwitchRow>();

  const tripleKey = (accountId: string, cycleKey: string, kind: string) =>
    `${accountId}\u0000${cycleKey}\u0000${kind}`;

  const creditAccount = {
    async findUnique({
      where,
    }: {
      where: { id?: string; userId?: string };
      select?: unknown;
    }) {
      if (where.id) {
        const row = accounts.get(where.id);
        return row ? decimalRow({ ...row }, ACCOUNT_DECIMAL_KEYS) : null;
      }
      if (where.userId) {
        const id = accountsByUser.get(where.userId);
        return id ? decimalRow({ ...accounts.get(id)! }, ACCOUNT_DECIMAL_KEYS) : null;
      }
      throw new Error("fake creditAccount.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string; userId?: string }; select?: unknown }) {
      const row = await creditAccount.findUnique(args);
      if (!row) throw new Error("fake creditAccount.findUniqueOrThrow: not found");
      return row;
    },
    async create({
      data,
    }: {
      data: Partial<FakeCreditAccountRow> & { userId: string };
    }): Promise<DecimalRow<FakeCreditAccountRow, (typeof ACCOUNT_DECIMAL_KEYS)[number]>> {
      if (accountsByUser.has(data.userId)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeCreditAccountRow = {
        id: nextId("cacct"),
        userId: data.userId,
        balanceCredits: data.balanceCredits ?? 0,
        planBalanceCredits: data.planBalanceCredits ?? 0,
        currentCycleKey: data.currentCycleKey ?? null,
        lifetimeGrantedCredits: data.lifetimeGrantedCredits ?? 0,
        lifetimeSpentCredits: data.lifetimeSpentCredits ?? 0,
        status: data.status ?? "ACTIVE",
        version: data.version ?? 0,
        createdAt: now,
        updatedAt: now,
      };
      accounts.set(row.id, row);
      accountsByUser.set(row.userId, row.id);
      return decimalRow({ ...row }, ACCOUNT_DECIMAL_KEYS);
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      // THE balance-mutating write — balanceCredits / lifetime* / status /
      // version all land here. Exactly what the advisory lock serializes.
      requireAccountLock("creditAccount.updateMany", where.id);
      const row = accounts.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      row.updatedAt = new Date();
      return { count: 1 };
    },
  };

  const creditLedgerEntry = {
    async findUnique({ where }: { where: { id?: string; idempotencyKey?: string } }) {
      if (where.idempotencyKey) {
        const id = ledgerByIdemKey.get(where.idempotencyKey);
        return id ? decimalRow({ ...ledgerEntries.get(id)! }, LEDGER_ENTRY_DECIMAL_KEYS) : null;
      }
      if (where.id) {
        const row = ledgerEntries.get(where.id);
        return row ? decimalRow({ ...row }, LEDGER_ENTRY_DECIMAL_KEYS) : null;
      }
      throw new Error("fake creditLedgerEntry.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string; idempotencyKey?: string } }) {
      const row = await creditLedgerEntry.findUnique(args);
      if (!row) throw new Error("fake creditLedgerEntry.findUniqueOrThrow: not found");
      return row;
    },
    async findMany({
      where,
      orderBy,
      take,
    }: {
      where?: {
        creditAccountId?: string;
        // `userId` is what lib/credits/statement.ts filters on — the
        // denormalized, server-derived column that makes "whose statement is
        // this?" structural rather than a parameter. The fake MUST honour it,
        // or a cross-user leak would pass its own scoping test.
        userId?: string;
        refType?: string | null;
        refId?: string | null;
        type?: { in: string[] } | string;
        // Swello share/cancel refunds are read back by key (remote-cancellation.ts).
        idempotencyKey?: { in: string[] };
      };
      select?: unknown;
      orderBy?: { createdAt?: "asc" | "desc" };
      /** `take + 1` is how the statement answers `hasMore` without a COUNT. */
      take?: number;
    } = {}) {
      const out: DecimalRow<FakeCreditLedgerEntryRow, (typeof LEDGER_ENTRY_DECIMAL_KEYS)[number]>[] =
        [];
      for (const e of ledgerEntries.values()) {
        if (where?.creditAccountId && e.creditAccountId !== where.creditAccountId) continue;
        if (where?.userId && e.userId !== where.userId) continue;
        if (where?.refType !== undefined && e.refType !== where.refType) continue;
        if (where?.refId !== undefined && e.refId !== where.refId) continue;
        if (typeof where?.type === "string" && e.type !== where.type) continue;
        if (where?.type && typeof where.type === "object" && !where.type.in.includes(e.type)) {
          continue;
        }
        if (where?.idempotencyKey && !where.idempotencyKey.in.includes(e.idempotencyKey)) continue;
        out.push(decimalRow({ ...e }, LEDGER_ENTRY_DECIMAL_KEYS));
      }
      const dir = orderBy?.createdAt === "desc" ? -1 : 1;
      // Ties on `createdAt` are real here: several entries can land inside one
      // millisecond in a test. `ledgerEntries` is a Map, so `out` arrives in
      // INSERTION order — decorate with that index and use it as the tiebreak
      // so "newest first" is deterministic rather than dependent on
      // Array.prototype.sort's stability.
      const decorated = out.map((row, index) => ({ row, index }));
      decorated.sort(
        (a, b) =>
          dir * (a.row.createdAt.getTime() - b.row.createdAt.getTime()) ||
          dir * (a.index - b.index),
      );
      const sorted = decorated.map((d) => d.row);
      return typeof take === "number" ? sorted.slice(0, take) : sorted;
    },
    async create({
      data,
    }: {
      data: Omit<FakeCreditLedgerEntryRow, "id" | "createdAt">;
    }): Promise<
      DecimalRow<FakeCreditLedgerEntryRow, (typeof LEDGER_ENTRY_DECIMAL_KEYS)[number]>
    > {
      requireAccountLock("creditLedgerEntry.create", data.creditAccountId);
      if (ledgerByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const row: FakeCreditLedgerEntryRow = {
        id: nextId("cled"),
        createdAt: new Date(),
        ...data,
        // `ledger.ts` passes `balanceAfterCredits` as a `Prisma.Decimal` (the
        // result of `.plus()`) and `amountCredits` as a plain number — store
        // BOTH as plain numbers internally, same as every other write path.
        amountCredits: toStoredNumber(data.amountCredits),
        balanceAfterCredits: toStoredNumber(data.balanceAfterCredits),
        planAmountCredits:
          data.planAmountCredits == null ? null : toStoredNumber(data.planAmountCredits),
      };
      ledgerEntries.set(row.id, row);
      ledgerByIdemKey.set(row.idempotencyKey, row.id);
      return decimalRow({ ...row }, LEDGER_ENTRY_DECIMAL_KEYS);
    },
    async aggregate({
      where,
    }: {
      where: {
        creditAccountId: string;
        refType?: string | null;
        refId?: string | null;
        type?: { in: string[] } | string;
      };
      _sum?: unknown;
      _count?: unknown;
    }) {
      let sum = 0;
      let matched = 0;
      for (const e of ledgerEntries.values()) {
        if (e.creditAccountId !== where.creditAccountId) continue;
        if (where.refType !== undefined && e.refType !== where.refType) continue;
        if (where.refId !== undefined && e.refId !== where.refId) continue;
        if (typeof where.type === "string" && e.type !== where.type) continue;
        if (where.type && typeof where.type === "object" && !where.type.in.includes(e.type)) {
          continue;
        }
        sum += e.amountCredits;
        matched += 1;
      }
      // `_sum.amountCredits` is a `Prisma.Decimal | null` on the real client
      // (the column is `Decimal`); `lib/credits/ledger.ts` and
      // `lib/credits/refund.ts` call `.toNumber()` on it.
      return {
        _sum: { amountCredits: matched === 0 ? null : toDecimal(sum) },
        _count: matched,
      };
    },
  };

  const creditCycleEvent = {
    async findUnique({
      where,
    }: {
      where: {
        id?: string;
        idempotencyKey?: string;
        creditAccountId_cycleKey_kind?: {
          creditAccountId: string;
          cycleKey: string;
          kind: string;
        };
      };
    }) {
      if (where.idempotencyKey) {
        const id = cycleEventsByIdemKey.get(where.idempotencyKey);
        return id ? decimalRow({ ...cycleEvents.get(id)! }, CYCLE_EVENT_DECIMAL_KEYS) : null;
      }
      if (where.creditAccountId_cycleKey_kind) {
        const { creditAccountId, cycleKey, kind } = where.creditAccountId_cycleKey_kind;
        const id = cycleEventsByTriple.get(tripleKey(creditAccountId, cycleKey, kind));
        return id ? decimalRow({ ...cycleEvents.get(id)! }, CYCLE_EVENT_DECIMAL_KEYS) : null;
      }
      if (where.id) {
        const row = cycleEvents.get(where.id);
        return row ? decimalRow({ ...row }, CYCLE_EVENT_DECIMAL_KEYS) : null;
      }
      throw new Error("fake creditCycleEvent.findUnique: unsupported where");
    },
    async findMany({
      where,
      orderBy,
    }: {
      where?: { creditAccountId?: string; cycleKey?: string; kind?: string };
      orderBy?: { cycleKey?: "asc" | "desc" };
    } = {}) {
      const out: DecimalRow<FakeCreditCycleEventRow, (typeof CYCLE_EVENT_DECIMAL_KEYS)[number]>[] =
        [];
      for (const e of cycleEvents.values()) {
        if (where?.creditAccountId && e.creditAccountId !== where.creditAccountId) continue;
        if (where?.cycleKey && e.cycleKey !== where.cycleKey) continue;
        if (where?.kind && e.kind !== where.kind) continue;
        out.push(decimalRow({ ...e }, CYCLE_EVENT_DECIMAL_KEYS));
      }
      if (orderBy?.cycleKey) {
        // `cycleKey` is `YYYY-MM-DD` (lib/credits/billing-cycle.ts), so the
        // driver relies on lexicographic order BEING chronological order.
        // Sorting as a plain string here is the same comparison Postgres does.
        const dir = orderBy.cycleKey === "desc" ? -1 : 1;
        out.sort((a, b) => dir * (a.cycleKey < b.cycleKey ? -1 : a.cycleKey > b.cycleKey ? 1 : 0));
      }
      return out;
    },
    /** `findFirst` = the first row of the ordered `findMany`, or null. Used by
     *  the cycle driver to locate the last cycle it actually granted. */
    async findFirst(args: {
      where?: { creditAccountId?: string; cycleKey?: string; kind?: string };
      orderBy?: { cycleKey?: "asc" | "desc" };
    } = {}) {
      const rows = await creditCycleEvent.findMany(args);
      return rows[0] ?? null;
    },
    async create({
      data,
    }: {
      data: Omit<FakeCreditCycleEventRow, "id" | "createdAt">;
    }): Promise<DecimalRow<FakeCreditCycleEventRow, (typeof CYCLE_EVENT_DECIMAL_KEYS)[number]>> {
      // BOTH unique constraints are real: the idempotencyKey AND the
      // (creditAccountId, cycleKey, kind) triple. The triple is what makes a
      // retried cron that invented a FRESH key still unable to double-grant.
      if (cycleEventsByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const triple = tripleKey(data.creditAccountId, data.cycleKey, data.kind);
      if (cycleEventsByTriple.has(triple)) throw uniqueConstraintError();
      const row: FakeCreditCycleEventRow = {
        id: nextId("cevt"),
        createdAt: new Date(),
        ...data,
        // Store the PLAIN NUMBER even if a caller passed a `Prisma.Decimal` —
        // same convention as the ledger-entry create() above.
        creditsApplied: toStoredNumber(data.creditsApplied),
      };
      cycleEvents.set(row.id, row);
      cycleEventsByIdemKey.set(row.idempotencyKey, row.id);
      cycleEventsByTriple.set(triple, row.id);
      return decimalRow({ ...row }, CYCLE_EVENT_DECIMAL_KEYS);
    },
  };

  /**
   * The four `User` columns `lib/credits/effective-plan.ts` reads, and nothing
   * else.
   *
   * Deliberately minimal: this fake exists to exercise the CREDIT modules, and
   * a broader `user` delegate would invite tests that quietly depend on user
   * behaviour this store does not model. `findUnique` returns `null` for an
   * unseeded id, which is the fail-CLOSED case the scheduling hook must handle.
   */
  const users = new Map<string, FakeUserRow>();

  /**
   * The cycle driver's candidate predicate, evaluated for real.
   *
   * ⚠️ IT THROWS ON A SHAPE IT DOES NOT UNDERSTAND, and that is deliberate. The
   * lazy alternative — return every row for an unrecognised `where` — would make
   * the driver suite VACUOUS in the worst direction: "a downgraded LITE user is
   * still swept so their balance expires" and "a stored-FREE user on an active
   * trial IS metered" both pass trivially if the filter matches everyone. A loud
   * failure when the production predicate changes shape is the point.
   */
  const matchesUserWhere = (row: FakeUserRow, where: unknown): boolean => {
    if (!where || typeof where !== "object") return true;
    const w = where as Record<string, unknown>;
    const keys = Object.keys(w);
    if (keys.length === 0) return true;
    if (keys.length !== 1 || keys[0] !== "OR") {
      throw new Error(
        `fake user.findMany: unsupported where shape ${JSON.stringify(keys)} — ` +
          `teach this fake the new predicate rather than letting it match everything`,
      );
    }
    const clauses = w.OR as Record<string, unknown>[];
    return clauses.some((clause) => {
      if ("adminRole" in clause) {
        return row.adminRole === clause.adminRole;
      }
      if ("plan" in clause) {
        const p = clause.plan as { in: string[] };
        return p.in.includes(row.plan);
      }
      if ("trialEndsAt" in clause) {
        const t = clause.trialEndsAt as { gt: Date };
        return row.trialEndsAt !== null && row.trialEndsAt.getTime() > t.gt.getTime();
      }
      // `creditAccount`, SINGULAR — `CreditAccount.userId` is `@unique`, so the
      // User side is a to-one and the driver's clause is `{ isNot: null }`.
      // This fake is the ONLY thing standing between a wrong relation name and
      // a runtime "Unknown argument" on the credit-cycle job: `candidateWhere`
      // is built untyped, so the compiler checks nothing. Keep this modelling
      // the clause the driver ACTUALLY sends, and let it throw loudly when it
      // stops matching, rather than quietly accepting both spellings.
      if ("creditAccount" in clause) {
        const c = clause.creditAccount as { isNot?: null };
        if (!("isNot" in c) || c.isNot !== null) {
          throw new Error(
            "fake user.findMany: only `creditAccount: { isNot: null }` is modelled",
          );
        }
        return accountsByUser.has(row.id);
      }
      throw new Error(
        `fake user.findMany: unsupported OR clause ${JSON.stringify(Object.keys(clause))}`,
      );
    });
  };

  /**
   * ⛳ NOT A CREDIT TABLE, AND HERE ANYWAY. `lib/scheduling/hooks.ts` reads a
   * row's real `PostTarget` count when an intent carries no explicit
   * `targetCount`, because defaulting to 1 under-charged every multi-platform
   * premium post the brand-approval seam billed. That read happens on the same
   * `tx` the debit does, so every suite that drives the charge through this
   * fake needs the delegate to exist.
   *
   * `postTargets` is a plain per-post count a test sets directly; 0 is the
   * "this row has no targets yet" case, which the charge floors at 1.
   */
  const postTargets = new Map<string, number>();
  // Refund transport ownership is read under the credit lock. An absent row
  // models a deleted legacy post; tests can supply actual owner/transport.
  const scheduledPosts = new Map<string, { userId: string; publishTransport: string | null }>();
  const scheduledPost = {
    async findUnique({ where }: { where: { id: string }; select?: unknown }) {
      return scheduledPosts.get(where.id) ?? null;
    },
  };
  const postTarget = {
    async count({ where }: { where: { scheduledPostId: string } }) {
      return postTargets.get(where.scheduledPostId) ?? 0;
    },
  };

  const user = {
    async findUnique({ where }: { where: { id: string }; select?: unknown }) {
      const row = users.get(where.id);
      return row ? { ...row } : null;
    },
    /**
     * Cursor paging as Prisma really does it: `orderBy` id ascending, `cursor`
     * naming a row and `skip: 1` excluding it. Modelled faithfully because the
     * driver's bound IS the paging — a `findMany` that ignored `take` would let
     * a "does it page?" test pass against an implementation that loaded the
     * whole table.
     */
    async findMany({
      where,
      orderBy,
      take,
      cursor,
      skip,
    }: {
      where?: unknown;
      select?: unknown;
      orderBy?: { id?: "asc" | "desc" };
      take?: number;
      cursor?: { id: string };
      skip?: number;
    } = {}) {
      if (orderBy && orderBy.id !== "asc") {
        throw new Error("fake user.findMany: only `orderBy: { id: 'asc' }` is modelled");
      }
      let rows = [...users.values()]
        .filter((r) => matchesUserWhere(r, where))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (cursor) {
        const at = rows.findIndex((r) => r.id === cursor.id);
        rows = at === -1 ? [] : rows.slice(at + (skip ?? 0));
      }
      if (typeof take === "number") rows = rows.slice(0, take);
      return rows.map((r) => ({ ...r }));
    },
  };

  /** Absent by default — the production module reads a missing row as DISENGAGED. */
  const creditKillSwitch = {
    async findUnique({ where }: { where: { id: string } }) {
      if (killSwitchReadError) {
        const err = killSwitchReadError;
        killSwitchReadError = null;
        throw err;
      }
      const row = killSwitchRows.get(where.id);
      return row ? { ...row } : null;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { id: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const existing = killSwitchRows.get(where.id);
      if (existing) {
        applyUpdateData(existing, update);
        existing.updatedAt = new Date();
        return { ...existing };
      }
      const row = {
        id: where.id,
        engaged: false,
        reason: null,
        engagedBy: null,
        engagedAt: null,
        updatedAt: new Date(),
        ...create,
      } as FakeCreditKillSwitchRow;
      killSwitchRows.set(row.id, row);
      return { ...row };
    },
  };

  const campaign = {
    async findUnique() {
      return null;
    },
    async findFirst() {
      return null;
    },
    async findMany() {
      return [];
    },
  };

  interface FakeClient {
    creditAccount: typeof creditAccount;
    creditLedgerEntry: typeof creditLedgerEntry;
    creditCycleEvent: typeof creditCycleEvent;
    creditKillSwitch: typeof creditKillSwitch;
    user: typeof user;
    postTarget: typeof postTarget;
    scheduledPost: typeof scheduledPost;
    campaign: typeof campaign;
    $transaction<T>(fn: (tx: FakeClient) => Promise<T>, options?: unknown): Promise<T>;
    $executeRaw(...args: unknown[]): Promise<number>;
  }

  const client: FakeClient = {
    creditAccount,
    creditLedgerEntry,
    creditCycleEvent,
    creditKillSwitch,
    user,
    postTarget,
    scheduledPost,
    campaign,
    async $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T> {
      // LOCK SCOPE: a nested $transaction REUSES the enclosing scope, mirroring
      // pg_advisory_xact_lock's real semantics (locks stack within one
      // transaction and all release together at COMMIT/ROLLBACK).
      if (currentTxLocks !== null) return fn(client);
      const locks: string[] = [];
      currentTxLocks = locks;
      txLockScopes.push(locks);
      try {
        return await fn(client);
      } finally {
        currentTxLocks = null;
      }
    },
    async $executeRaw(...args: unknown[]) {
      const key = extractLockKey(args[0]);
      if (key !== null) {
        lockLog.push(key);
        if (currentTxLocks) currentTxLocks.push(key);
      }
      return 0;
    },
  };

  return {
    client,
    /**
     * The SAME object as `client`, viewed as the production `PrismaTx` type
     * (which is `Omit<typeof prisma, ...>`, i.e. the FULL generated client
     * surface). The fake only implements the credit delegates +
     * $transaction/$executeRaw, so this is an intentional, single, contained
     * cast — NOT a claim that the fake satisfies the whole Prisma client.
     * Reassigning a method on `client` (the interleaving-hook tests) mutates
     * the SAME object `tx` points at, so both stay in sync.
     */
    tx: client as unknown as PrismaTx,
    lockLog,
    txLockScopes,
    setLockEnforcement(on: boolean) {
      lockEnforcement = on;
    },
    /** Make the NEXT kill-switch read throw — proves it FAILS CLOSED. */
    failNextKillSwitchRead(err: Error = new Error("simulated kill-switch read failure")) {
      killSwitchReadError = err;
    },
    /** Seed the EMERGENCY STOP singleton. null removes the row (= DISENGAGED). */
    setKillSwitch(state: Partial<FakeCreditKillSwitchRow> | null) {
      if (state === null) {
        killSwitchRows.clear();
        return;
      }
      killSwitchRows.set("default", {
        id: "default",
        engaged: false,
        reason: null,
        engagedBy: null,
        engagedAt: null,
        updatedAt: new Date(),
        ...state,
      });
    },
    accounts,
    ledgerEntries,
    /** Per-post `PostTarget` counts — see the `postTarget` delegate above. */
    postTargets,
    scheduledPosts,
    cycleEvents,
    killSwitchRows,
    users,
    /**
     * Seed the four columns the effective-plan rule reads. Defaults describe an
     * ordinary long-standing paid account (no trial dates, decision made), so a
     * test that cares only about the plan writes one field.
     */
    seedUser(row: { id: string } & Partial<Omit<FakeUserRow, "id">>) {
      users.set(row.id, {
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_seeded",
        trialDecisionMade: true,
        // Default billing anchor: the 1st. A test that cares about anniversary
        // billing (the cycle driver's whole point) sets this explicitly.
        createdAt: new Date("2025-01-01T00:00:00.000Z"),
        ...row,
      });
    },
    /** Clears every internal Map IN PLACE — keeps the same `client` identity so a
     * `vi.mock("@/lib/prisma", ...)` captured once at module load still sees a
     * freshly-empty store from `beforeEach`. */
    reset() {
      scheduledPosts.clear();
      accounts.clear();
      accountsByUser.clear();
      ledgerEntries.clear();
      ledgerByIdemKey.clear();
      cycleEvents.clear();
      cycleEventsByIdemKey.clear();
      cycleEventsByTriple.clear();
      killSwitchRows.clear();
      users.clear();
      lockLog.length = 0;
      txLockScopes.length = 0;
      currentTxLocks = null;
      lockEnforcement = false;
      killSwitchReadError = null;
      idCounter = 0;
    },
  };
}

export type FakeCreditPrisma = ReturnType<typeof createFakePrisma>;

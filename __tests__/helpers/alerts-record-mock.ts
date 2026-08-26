/**
 * Shared `vi.mock` factory for `@/lib/alerts/record`.
 *
 * WHY THIS EXISTS
 * A hand-written `vi.mock` factory is an EXHAUSTIVE substitute: an export the
 * factory omits is not `undefined` at call time, it is a hard throw. Over 100
 * suites hand-wrote their own factory, so adding ANY export to
 * `lib/alerts/record` broke all of them at once — and invisibly to the PR that
 * added it, because that PR runs a scoped suite. PR #1444 did exactly that
 * (`resolveAlert`, `resolveAlertClass`) and turned main red.
 *
 * WHAT IT DOES
 * `base` below is an object literal annotated as `AlertsRecordFns`, which is
 * derived from the REAL module's type. Add a function export to
 * `lib/alerts/record` and this ONE file stops compiling ("Property 'x' is
 * missing") — a `tsc --noEmit` failure in one place instead of a runtime
 * throw in a hundred. That move, run time -> build time, is the whole point.
 *
 * ⚠️ Deliberately NOT `importOriginal`/`importActual`: that loads the real
 * module and its Prisma writes into every suite. Nothing here imports the
 * real module at runtime — `typeof import(...)` is erased by the compiler.
 *
 * USAGE — the factory must `await import` this module, because `vi.mock` is
 * hoisted above any file-level import (same pattern as `date-field-mock.tsx`):
 *
 *     vi.mock("@/lib/alerts/record", async () =>
 *       (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock(),
 *     );
 *
 * Pass overrides for anything the suite asserts on. They win over the base,
 * so bespoke spies and rejections are layered on rather than replaced:
 *
 *     const mockRecordAlert = vi.hoisted(() => vi.fn());
 *     vi.mock("@/lib/alerts/record", async () =>
 *       (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
 *         recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
 *       }),
 *     );
 *
 * KNOWN CEILING: the guard covers FUNCTION exports only. A new non-function
 * export (a const) is filtered out of `AlertsRecordFns` and would still read
 * as `undefined` in the mocked module. No caller mocks a const today; widen
 * the mapped type if one appears.
 */
import { vi } from "vitest";

type AlertsRecordModule = typeof import("@/lib/alerts/record");

/** The real module's callable exports. Types/interfaces erase to nothing. */
type AlertsRecordFns = {
  [K in keyof AlertsRecordModule as AlertsRecordModule[K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never]: AlertsRecordModule[K];
};

/**
 * Inert stubs for every export, plus whatever the caller overrides.
 *
 * Overrides are intentionally loosely typed: suites legitimately pass
 * `(...a: unknown[]) => spy(...a)` shims and `vi.fn()` whose return type does
 * not match the real signature. The type safety that matters is on `base`.
 */
export function alertsRecordMock(
  overrides: Partial<Record<keyof AlertsRecordFns, unknown>> = {},
): Record<string, unknown> {
  const base: AlertsRecordFns = {
    computeFingerprint: vi.fn(
      (
        source: string,
        code: string,
        entityType?: string | null,
        entityId?: string | null,
      ) =>
        entityType && entityId
          ? `${source}:${code}:${entityType}:${entityId}`
          : `${source}:${code}`,
    ),
    nextRingBuffer: vi.fn(() => []),
    recordAlert: vi.fn(async () => {}),
    resolveAlert: vi.fn(async () => 0),
    resolveAlertClass: vi.fn(async () => 0),
  };
  return { ...base, ...overrides };
}

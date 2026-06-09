/**
 * Tiny Prisma error-code predicate shared by the matching mutation routes.
 *
 * Duck-typed on `code` (the same convention the unlink route uses for P2025)
 * rather than `instanceof Prisma.PrismaClientKnownRequestError` so it works
 * across Prisma client instances and under unit-test mocks alike.
 */
export function isPrismaErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

/** P2002 — a unique-constraint violation (e.g. UnifiedVideoLink.platformPostId). */
export function isUniqueConstraintViolation(err: unknown): boolean {
  return isPrismaErrorCode(err, "P2002");
}

/**
 * Shared P2002 detection for the Drive import's (userId, driveFileId) dedupe
 * unique on Video. Pure (no prisma / queue / Redis import) so it unit-tests
 * in-memory — the same pattern as lib/drive/slot-fill.ts.
 */

// ─── Shared P2002 detection (dedupe unique on Video) ─────────────────────────

/**
 * True ONLY for the additive `@@unique([userId, driveFileId])` dedupe violation
 * — the one P2002 that means "this Drive file was already imported by this
 * user" and is therefore a safe already-imported no-op (skip + free the
 * duplicate upload). Two overlapping poll ticks importing the same file race on
 * this and the loser lands here.
 *
 * CRITICAL: `Video.storagePath` is ALSO `@unique`, so a bare `code === "P2002"`
 * check would MISCLASSIFY a storagePath collision as already-imported. The
 * caller then deletes the just-uploaded storage object — and for a storagePath
 * clash that object can belong to an EXISTING Video (silent data loss). Any
 * other P2002 (or a P2002 whose target we can't confirm) must therefore
 * propagate as a real error and must NOT trigger the delete.
 *
 * Prisma reports the violated constraint in `meta.target`, whose shape varies by
 * connector/version — either the column-name array (`["userId","driveFileId"]`)
 * or the index-name string (`"Video_userId_driveFileId_key"`). Both are matched
 * defensively; an absent/unknown target fails closed (returns false).
 */
export function isDriveFileDedupeViolation(err: unknown): boolean {
  if (
    typeof err !== "object" ||
    err === null ||
    (err as { code?: unknown }).code !== "P2002"
  ) {
    return false;
  }
  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) {
    // Column-array shape: exactly the (userId, driveFileId) composite, any order.
    return (
      target.length === 2 &&
      target.includes("userId") &&
      target.includes("driveFileId")
    );
  }
  if (typeof target === "string") {
    // Index-name shape, e.g. "Video_userId_driveFileId_key": both halves present.
    return target.includes("userId") && target.includes("driveFileId");
  }
  // Unknown / absent target — cannot confirm the dedupe unique → fail closed.
  return false;
}

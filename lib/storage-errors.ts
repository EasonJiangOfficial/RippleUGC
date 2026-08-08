/**
 * lib/storage-errors.ts — "STORAGE IS BROKEN" AS A TYPE, NOT AS A 500.
 *
 * ═══ THE INCIDENT THIS EXISTS FOR (owner, 2026-08-08) ══════════════════════
 * *"also make sure upload works right now im getting a internal server error"*.
 *
 * He was right, and the message was the bug. `requireAwsCredentials()` throws
 * when `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` are unset; that throw escapes
 * the route handler; `withJsonErrorBoundary` catches everything it does not
 * recognise and answers `{"error":"Internal server error"}` with a 500. So a
 * MISCONFIGURATION was indistinguishable from a crash — to the creator, and to
 * whoever would have to debug it. In production, an expired key or a changed
 * bucket policy would look EXACTLY the same, and an operator reading the logs
 * would learn nothing except that something threw.
 *
 * ═══ WHY IT IS ITS OWN LEAF MODULE AND NOT PART OF lib/storage.ts ══════════
 * ⚠️ ~130 test files call `vi.mock("@/lib/storage")` with a factory that
 * exports only the handful of functions they use. If `lib/api/json-boundary.ts`
 * imported this class FROM that module, then inside every one of those tests
 * the import would resolve to `undefined` and the boundary's check would throw
 * a TypeError while handling an error — turning a legible refusal into a much
 * worse crash, in exactly the tests that would otherwise have caught it.
 *
 * A leaf with NO imports cannot be caught by that: nothing mocks it, and
 * `lib/storage.ts` re-exports it so the barrel is still complete.
 *
 * ═══ AND WHY THE CHECK IS DUCK-TYPED, NOT `instanceof` ════════════════════
 * Same class, two module instances (a `vi.resetModules()`, a dual CJS/ESM
 * resolution, a worker bundle) makes `instanceof` silently false. A `code`
 * string compares equal across every one of them, and the cost of being wrong
 * here is a 500 in front of a paying customer.
 */

/** The machine-readable discriminator. Compared by value, never by identity. */
export const STORAGE_NOT_CONFIGURED_CODE = "STORAGE_NOT_CONFIGURED";

/**
 * File storage is not usable AT ALL — a missing credential, a missing bucket
 * name. An OPERATOR problem: retrying will not help, and the caller must not be
 * told to try again.
 *
 * ⚠️ `setting` NAMES AN ENV VAR AND MUST NEVER REACH A BROWSER. It exists for
 * the server log line, which is the whole point of the exercise: an operator
 * reading "storage misconfigured: AWS_ACCESS_KEY_ID" fixes it in a minute.
 * `lib/api/json-boundary.ts` logs it and sends the creator a sentence with no
 * env var and no credential in it.
 */
export class StorageNotConfiguredError extends Error {
  readonly code = STORAGE_NOT_CONFIGURED_CODE;
  /** The env var that is missing or empty. SERVER-SIDE ONLY. */
  readonly setting: string;

  constructor(setting: string) {
    super(`${setting} env var is not configured (required for S3 access)`);
    this.name = "StorageNotConfiguredError";
    this.setting = setting;
  }
}

/** Is this thrown value a storage misconfiguration? Value-compared on `code`. */
export function isStorageNotConfiguredError(
  err: unknown,
): err is StorageNotConfiguredError {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === STORAGE_NOT_CONFIGURED_CODE
  );
}

/**
 * What the CREATOR is told. Deliberately free of env var names, bucket names
 * and anything else an attacker could use to map our infrastructure — and
 * deliberately explicit that retrying is pointless, because "try again" on a
 * misconfiguration is how a user spends ten minutes proving our bug to
 * themselves.
 */
export const STORAGE_NOT_CONFIGURED_MESSAGE =
  "Uploads are unavailable right now — file storage isn't set up on this server. This is on our side, so trying again won't help. We've been alerted.";

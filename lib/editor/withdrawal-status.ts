/**
 * lib/editor/withdrawal-status.ts — THE WITHDRAWAL VOCABULARY, AND NOTHING ELSE.
 *
 * ⚠️ SPLIT OUT OF `lib/editor/withdrawal.ts` ON 2026-08-28, AND THE REASON IS
 * NOT TIDINESS. That module imports `@/lib/prisma`, which pulls `ioredis`,
 * which needs node's `dns` — so a CLIENT component importing one string
 * constant from it takes the whole server graph into the browser bundle and
 * the dev server answers 500 `Module not found: Can't resolve 'dns'`. The
 * editor's earnings card needs exactly these three labels to localise them, so
 * they live in a module with NO imports at all, the same shape as
 * `lib/editor/tax-form-catalog.ts`.
 *
 * ⛔ NOTHING WITH AN IMPORT MAY BE ADDED HERE. That is the whole contract.
 *
 * `withdrawal.ts` re-exports all of it, so every existing import site is
 * unchanged and there is still exactly ONE definition of each of these words.
 */

/** The one open state. Everything else is terminal. */
export const EDITOR_WITHDRAWAL_OPEN_STATUS = "REQUESTED" as const;
/** The owner paid it by hand and said so. NOT the same word as an earning's. */
export const EDITOR_WITHDRAWAL_SETTLED_STATUS = "SETTLED" as const;
export const EDITOR_WITHDRAWAL_CANCELLED_STATUS = "CANCELLED" as const;

/**
 * The statuses whose amount is still COMMITTED against the editor's balance.
 * SETTLED stays here forever: the money left, so it must never become
 * withdrawable again.
 */
export const EDITOR_WITHDRAWAL_COMMITTED_STATUSES = [
  EDITOR_WITHDRAWAL_OPEN_STATUS,
  EDITOR_WITHDRAWAL_SETTLED_STATUS,
] as const;

/**
 * ═══ WHAT THE HUMAN READS — owner 2026-08-14 ═══════════════════════════════
 * Verbatim: *"when they hit request turn it to pending until I've done a slash
 * paid command in the discord channel with the editor or on the admin panel
 * I've switched the status to paid"*.
 *
 * ⚠️ THE OWNER IS DESCRIBING LABELS, NOT NEW STATES. The stored values are and
 * stay `REQUESTED` / `SETTLED` / `CANCELLED`: `status` is bounded by the CHECK
 * `EditorWithdrawalRequest_status_allowed`, so renaming them is a MIGRATION,
 * and a migration to rename two strings buys nothing — the owner wants to read
 * "Pending" and "Paid", not to store them.
 *
 * So the mapping lives HERE, once, and every surface reads it: the editor's
 * card, the admin queue, and the `/paid` reply. Three places rendering their
 * own word for the same row is exactly how the editor's screen and the owner's
 * screen come to disagree about whether somebody has been paid.
 *
 * ⚠️ "Paid" MEANS "THE OWNER SAYS HE SENT IT". It is a human's claim, not
 * provider-verified provenance, and it does NOT flip the underlying
 * `EditorEarning` rows — see the header.
 */
export const EDITOR_WITHDRAWAL_STATUS_LABELS: Readonly<Record<string, string>> = {
  [EDITOR_WITHDRAWAL_OPEN_STATUS]: "Pending",
  [EDITOR_WITHDRAWAL_SETTLED_STATUS]: "Paid",
  [EDITOR_WITHDRAWAL_CANCELLED_STATUS]: "Cancelled",
};

/**
 * The human label for a stored status. An UNKNOWN value returns itself rather
 * than "Unknown": if a fourth state ever reaches this function the screen
 * should show what the database actually holds, not hide it behind a word.
 */
export function editorWithdrawalStatusLabel(status: string): string {
  return EDITOR_WITHDRAWAL_STATUS_LABELS[status] ?? status;
}


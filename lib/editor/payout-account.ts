/**
 * lib/editor/payout-account.ts — THE ONE WRITER AND THE ONE READER of an
 * editor's stored PayPal destination.
 *
 * Owner, 2026-08-09: *"have them input their paypal email though"*.
 *
 * ═══ ⛔ NOTHING HERE PAYS ANYBODY, AND NOTHING HERE CALLS A PROVIDER ═══════
 * This module stores an address and hands back a MASKED view of it. It imports
 * no payout rail, no escrow module, and `lib/editor/payout.ts` — which is still
 * gated on the fail-closed `EDITOR_PAYOUT_ENABLED` and still has exactly one
 * (admin) caller — is not imported and gains no caller from this lane.
 *
 * ═══ THE ADDRESS IS ENCRYPTED AT REST ══════════════════════════════════════
 * AES-256-GCM through `lib/encrypt.ts`, which is the repo's ONE crypto path
 * (`.semgrep/rippleugc.yml` → `token-crypto-bypass` refuses a second, ad-hoc
 * implementation). The same choice `CreatorPayoutInfo.details` already makes
 * for the brand-side payout blob.
 *
 * ⚠️ THE MASK IS NOT DERIVED AT READ TIME, AND THAT IS DELIBERATE. It is
 * computed once, in `setEditorPayPalEmail`, and written in the SAME statement
 * as the ciphertext. The alternative — decrypt on every read to build the mask
 * — would drag the PLAINTEXT into every list query, every admin table render
 * and every dashboard poll, i.e. into exactly the code paths most likely to
 * log, serialise, or accidentally forward it. The mask cannot drift from the
 * ciphertext because a single statement writes both and nothing else writes
 * either (asserted structurally by
 * `lib/editor/__tests__/withdrawal-destination-privacy.test.ts`).
 *
 * ═══ WHO MAY SEE WHAT ══════════════════════════════════════════════════════
 *   · the EDITOR who owns it, in the app        → MASKED  (`...View`)
 *   · an ADMIN, in the admin queue              → MASKED  (`...View`)
 *   · the OWNER, in the notification email      → FULL    (`revealFor...`)
 * The last one is the only plaintext exit, it is named so it is greppable, and
 * it exists because the owner is the human who has to type the address into
 * PayPal. It is never reachable from a route response.
 *
 * lib-only + WORKER-SAFE: Prisma + lib/encrypt. No Next imports.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/encrypt";
import {
  maskPayPalEmail,
  parsePayPalEmail,
  type PayPalEmailRejection,
} from "./payout-destination";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * What a CLIENT is allowed to know about a stored destination. Note what is
 * absent: the ciphertext, and the address. `masked` is the whole disclosure.
 */
export interface EditorPayoutAccountView {
  readonly configured: boolean;
  /** `ed****@example.com`, or null when nothing is on file. */
  readonly paypalEmailMasked: string | null;
  /** Bumped on every change — lets a UI notice a destination moved. */
  readonly version: number | null;
  readonly updatedAt: Date | null;
}

export type SetEditorPayPalEmailResult =
  | {
      readonly ok: true;
      readonly view: EditorPayoutAccountView;
      /** True when this call created the row rather than updating it. */
      readonly created: boolean;
    }
  | {
      readonly ok: false;
      readonly rejection: PayPalEmailRejection;
      readonly error: string;
    };

/**
 * Store (or replace) ONE editor's PayPal destination.
 *
 * `editorUserId` MUST come from the server session, never from a request body.
 * Setting somebody else's destination is redirecting their pay, so this
 * function taking an id is only safe because every caller passes the acting
 * user's own — asserted by the route tests, which drive a body carrying a
 * FOREIGN userId and prove it is ignored.
 *
 * NEVER THROWS on bad input — a malformed address is a structured refusal, so
 * the route can render the reason without an exception path. A crypto or
 * database failure DOES throw: those are not user errors and must not be
 * swallowed into "your address was saved" when it was not.
 */
export async function setEditorPayPalEmail(
  editorUserId: string,
  rawEmail: unknown,
  client: PrismaOrTx = prisma,
): Promise<SetEditorPayPalEmailResult> {
  const parsed = parsePayPalEmail(rawEmail);
  if (!parsed.ok) {
    return { ok: false, rejection: parsed.rejection, error: parsed.error };
  }

  const existing = await client.editorPayoutAccount.findUnique({
    where: { userId: editorUserId },
    select: { id: true, version: true },
  });

  // Ciphertext and mask are written TOGETHER, in one statement, by this one
  // function. That is what makes the mask trustworthy as a stand-in.
  const ciphertext = encrypt(parsed.email);

  const row = await client.editorPayoutAccount.upsert({
    where: { userId: editorUserId },
    create: {
      userId: editorUserId,
      paypalEmailEncrypted: ciphertext,
      paypalEmailMasked: parsed.masked,
      version: 1,
    },
    update: {
      paypalEmailEncrypted: ciphertext,
      paypalEmailMasked: parsed.masked,
      // Monotonic. A withdrawal request snapshots the version it was raised
      // against, so "did the destination move after the owner was emailed?" is
      // answerable without decrypting anything.
      version: (existing?.version ?? 0) + 1,
    },
    select: { paypalEmailMasked: true, version: true, updatedAt: true },
  });

  return {
    ok: true,
    created: existing === null,
    view: {
      configured: true,
      paypalEmailMasked: row.paypalEmailMasked,
      version: row.version,
      updatedAt: row.updatedAt,
    },
  };
}

/**
 * The MASKED view of an editor's destination. This is what every route
 * response is built from — the ciphertext column is not even selected, so a
 * handler cannot accidentally spread it into a body.
 */
export async function getEditorPayoutAccountView(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<EditorPayoutAccountView> {
  const row = await client.editorPayoutAccount.findUnique({
    where: { userId: editorUserId },
    // ⚠️ `paypalEmailEncrypted` is ABSENT ON PURPOSE. Not selecting it is a
    // stronger guarantee than selecting-and-deleting: there is no variable
    // holding it for a later `...spread` to pick up.
    select: { paypalEmailMasked: true, version: true, updatedAt: true },
  });
  if (!row) {
    return {
      configured: false,
      paypalEmailMasked: null,
      version: null,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    paypalEmailMasked: row.paypalEmailMasked,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}

/**
 * ⚠️ THE ONLY PLAINTEXT EXIT IN THIS LANE. Named verbosely so it is greppable
 * and so no one reaches for it casually.
 *
 * The owner has to type the address into PayPal by hand, so his notification
 * email must contain the real one. Everything else — every route response,
 * every admin table, every log line — uses the mask.
 *
 * Takes the CIPHERTEXT already read by the caller rather than a userId, so this
 * function performs no query of its own and cannot be turned into "just fetch
 * and decrypt this editor's address" by a future caller with only an id.
 */
export function revealPayPalEmailForOwnerNotification(ciphertext: string): string {
  return decrypt(ciphertext);
}

/**
 * Re-derive a mask from a stored plaintext. Used only where a row predates the
 * stored mask or a manual fix left it blank — never as the normal read path.
 */
export function maskStoredPayPalEmail(email: string): string {
  return maskPayPalEmail(email);
}

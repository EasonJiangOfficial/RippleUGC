/**
 * lib/editor/payout-destination.ts — WHAT AN EDITOR'S PAYOUT ADDRESS IS, AND
 * WHAT MAY EVER BE SHOWN OF IT. PURE: no Prisma, no crypto, no Next.
 *
 * Owner, 2026-08-09, verbatim: *"dont make it automatically then just have it
 * send a notification to my email, have them input their paypal email though"*.
 *
 * So the destination is ONE PayPal email address. There is no rail choice on
 * the editor-facing model: `EditorPayoutRail = "WISE" | "PAYPAL"` still exists
 * in `lib/editor/payout.ts` for whenever automatic payouts are switched on, and
 * that file is untouched — but the thing the owner asked an editor to type is a
 * PayPal email, and offering a second rail nobody will pay over would be a
 * choice that misleads.
 *
 * ═══ ⚠️ THIS VALUE IS PII *AND* A MONEY DESTINATION ════════════════════════
 * Two different failure modes, and they need two different defences:
 *
 *   · DISCLOSURE — an editor's PayPal address in a response, a log line, or an
 *     error message is a real-world identity leak (it is usually their personal
 *     email). `maskPayPalEmail` is the only form a browser may see, and
 *     `EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS` is the list the route sentinels
 *     iterate to prove the ciphertext never rides along. THAT LIST NOW ALSO
 *     COVERS THE TAX CERTIFICATE'S STORAGE KEY (`formStoragePath`), which is a
 *     strictly worse disclosure than the address — see the list itself.
 *
 *   · SUBSTITUTION — if an attacker can set someone else's destination, they
 *     have redirected that person's pay. That is an AUTHORISATION property and
 *     it lives at the write path (every route scopes to the SESSION user's own
 *     id, never a caller-supplied one), not here.
 *
 * ⚠️ NEVER `console.log` A VALUE THAT PASSED THROUGH THIS MODULE. The masked
 * form is safe; the raw one is not, and a log line is the leak that survives
 * longest. `lib/editor/__tests__/withdrawal-destination-privacy.test.ts` scans
 * the lane's source for exactly that.
 */

/**
 * The columns of `EditorPayoutAccount` / `EditorWithdrawalRequest` that must
 * NEVER reach a browser-facing response body.
 *
 * Modelled on `lib/connected-account/forbidden-response-fields.ts`, which
 * exists because a projection drifted past a sentinel that omitted a key. Same
 * discipline here: ONE exported list, and every route sentinel iterates IT
 * rather than hand-listing what it happens to remember.
 *
 * `paypalEmailEncrypted` is the AES-256-GCM ciphertext. Returning it is not
 * "safe because it is encrypted" — `ENCRYPTION_KEY` is a single platform-wide
 * key, so shipping ciphertext to a browser turns any future key disclosure into
 * a retroactive bulk leak of every editor's address.
 */
export const EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS = [
  "paypalEmailEncrypted",
  // Whatever a handler happens to name a decrypted value. Present so a sentinel
  // that iterates this list catches the "I'll just add the plaintext for the
  // admin table" change, which is the realistic regression.
  "paypalEmail",
  // ═══ THE TAX CERTIFICATE'S STORAGE KEY (owner 2026-08-09, "can I just send
  // them a form through ripple and they have to fill it out and reupload it") ═
  //
  // `EditorTaxForm.formStoragePath` points at a SIGNED W-8BEN / W-9 — full
  // legal name, residential address, date of birth, often a foreign TIN. It is
  // added to THIS list rather than a second one, because a second list is how
  // the drift this list exists to prevent starts.
  //
  // ⚠️ IT IS NOT "JUST A PATH". `lib/storage-url.ts` records that the media
  // bucket still carries an unconditional public-read grant to
  // `Principal: "*"` (verified 2026-07-25; the lockdown is PLANNED, NOT DONE),
  // so anybody holding this string can fetch the document with no credentials
  // and no session. The key IS the document until that changes.
  "formStoragePath",
  // The names a future handler would plausibly give it while "just adding the
  // form to the admin table". Present so the sentinels catch that edit.
  "taxFormStoragePath",
  "storagePath",
] as const;

export type EditorPayoutForbiddenResponseField =
  (typeof EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS)[number];

/** Why a submitted PayPal email was refused. */
export type PayPalEmailRejection =
  /** Empty, whitespace-only, or not a string at all. */
  | "MISSING"
  /** Not shaped like an email address. */
  | "MALFORMED"
  /** Longer than the column (and than any real address). */
  | "TOO_LONG";

export type PayPalEmailParse =
  | { readonly ok: true; readonly email: string; readonly masked: string }
  | { readonly ok: false; readonly rejection: PayPalEmailRejection; readonly error: string };

/**
 * Upper bound. RFC 5321 caps a path at 254 octets; anything longer is either a
 * mistake or someone probing how much text they can park in the database.
 */
export const PAYPAL_EMAIL_MAX_LENGTH = 254;

/**
 * Deliberately CONSERVATIVE, and deliberately not a "full RFC 5322" regex.
 *
 * The cost of the two errors is asymmetric here. Rejecting a bizarre-but-legal
 * address costs one support message and is instantly visible to the editor who
 * typed it. ACCEPTING a malformed one costs a payment the owner tries to make
 * by hand to an address PayPal cannot resolve — discovered days later, if at
 * all. So: one `@`, a non-empty local part with no spaces, a domain with at
 * least one dot and a ≥2-char TLD.
 */
const EMAIL_SHAPE = /^[^\s@,;:<>()[\]\\"]+@[^\s@.,;:<>()[\]\\"]+(?:\.[^\s@.,;:<>()[\]\\"]+)+$/;

/**
 * Normalise + validate an editor-supplied PayPal email.
 *
 * LOWERCASED, because Postgres `=` is case-sensitive and a destination the
 * editor typed as `Ed@Example.com` must compare equal to the one they typed
 * yesterday as `ed@example.com` — the same reason `normaliseEmail` exists in
 * `lib/email/outbox.ts`. PayPal itself is case-insensitive on the address.
 */
export function parsePayPalEmail(raw: unknown): PayPalEmailParse {
  if (typeof raw !== "string") {
    return {
      ok: false,
      rejection: "MISSING",
      error: "A PayPal email address is required.",
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      rejection: "MISSING",
      error: "A PayPal email address is required.",
    };
  }
  if (trimmed.length > PAYPAL_EMAIL_MAX_LENGTH) {
    return {
      ok: false,
      rejection: "TOO_LONG",
      error: `That address is longer than ${PAYPAL_EMAIL_MAX_LENGTH} characters.`,
    };
  }
  if (!EMAIL_SHAPE.test(trimmed)) {
    return {
      ok: false,
      // ⚠️ The refused VALUE is never echoed back. An error message is logged,
      // rendered, and pasted into support threads far more casually than a
      // response body, and a mistyped address is still somebody's address.
      rejection: "MALFORMED",
      error: "That does not look like an email address.",
    };
  }
  const email = trimmed.toLowerCase();
  return { ok: true, email, masked: maskPayPalEmail(email) };
}

/**
 * The ONLY form of the address a browser-facing response may carry:
 * `editor@example.com` → `ed****@example.com`.
 *
 * The DOMAIN is kept whole on purpose. An editor needs to recognise WHICH of
 * their addresses is on file ("is that my gmail or my work one?") and the
 * domain is what carries that recognition, while the local part is what
 * identifies the person. Same trade-off `lib/referral/mask.ts` already makes.
 *
 * Total-star for a 1-character local part: `a@x.com` → `*@x.com`. Showing the
 * first character of a 1-character local part would be showing all of it.
 */
export function maskPayPalEmail(email: string): string {
  const at = email.lastIndexOf("@");
  // Defensive: `parsePayPalEmail` guarantees an `@`, but this is also called on
  // values read back from the database, which a migration or a manual fix could
  // have left in any shape. Never return the input unmasked on a surprise.
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 1 ? 0 : Math.min(2, local.length - 1);
  const stars = "*".repeat(Math.max(1, local.length - visible));
  return `${local.slice(0, visible)}${stars}@${domain}`;
}

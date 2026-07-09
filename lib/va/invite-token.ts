/**
 * lib/va/invite-token.ts — VA-invite token generation + SHA-256 hashing
 * (ultra-workflow-v2.md §5.5, Increment 9 invite hardening).
 *
 * The raw invite token is a 24-byte base64url secret that ONLY ever travels in
 * the invite email / accept URL. The database stores exclusively its SHA-256
 * hex digest (`VaInvite.tokenHash`, and `VaInvite.token` holds the same digest
 * to keep the legacy NOT NULL unique column additive-only) — so a DB leak
 * cannot be replayed into an accepted invite. Every lookup hashes the URL
 * param and queries by `tokenHash`; the raw token is never persisted.
 *
 * Hash formula parity note: the 20260708150000 migration backfills existing
 * rows with Postgres `encode(sha256(convert_to("token",'UTF8')),'hex')`, which
 * must equal `hashInviteToken(rawToken)` here — both are lowercase-hex
 * SHA-256 over the UTF-8 bytes — so outstanding emailed links keep working.
 */
import { createHash, randomBytes } from "crypto";

/** Raw token byte length — 24 bytes ⇒ 32-char base64url string (192 bits). */
const TOKEN_BYTES = 24;

/** Mint a new raw invite token. Email-only — never store the return value. */
export function generateInviteToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

/** Lowercase-hex SHA-256 of a raw token — the only form stored / queried. */
export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

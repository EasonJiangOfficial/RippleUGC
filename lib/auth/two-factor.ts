/**
 * Email-code 2FA orchestration helpers shared by the /2fa/start route.
 *
 * Thin layer over the store (Redis) + email (Resend) + device (Postgres)
 * modules so the route handler stays declarative.
 */
import { randomInt } from "crypto";
import { CODE_LENGTH } from "@/lib/auth/two-factor-store";

/**
 * Generate a cryptographically-random N-digit code, zero-padded so it is always
 * exactly CODE_LENGTH characters (a leading-zero code like `004217` keeps its
 * full length). Uses `randomInt` (CSPRNG) — not Math.random — so codes can't be
 * predicted.
 */
export function generateCode(): string {
  const max = 10 ** CODE_LENGTH; // exclusive upper bound
  return randomInt(0, max)
    .toString()
    .padStart(CODE_LENGTH, "0");
}

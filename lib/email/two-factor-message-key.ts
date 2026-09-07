import { createHash } from "node:crypto";

/** Header/outbox identity for one issued challenge. The code is deliberately
 * not an input: hashing a six-digit secret would still allow offline guessing.
 * start generates a cryptographically random UUID once, then carries it through
 * direct retries and the outbox fallback. A later start is a new challenge.
 */
export function twoFactorMessageKey(to: string, challengeId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) {
    throw new Error("A random two-factor challenge identity is required");
  }
  const identity = JSON.stringify([to.trim().toLowerCase(), challengeId]);
  return `2fa-challenge-${createHash("sha256").update(identity).digest("hex")}`;
}

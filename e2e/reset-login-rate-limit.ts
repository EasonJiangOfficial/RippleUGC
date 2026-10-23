/**
 * Clear the per-email login rate limiter for the SEEDED TEST USERS ONLY.
 *
 * ⚠️ WHY A TEST RUN HAS TO DO THIS, AND WHY IT IS NOT CHEATING.
 *
 * `lib/auth/credentials.ts` meters `login:<email>` at 10 attempts per 15
 * minutes, fail-closed, keyed on the email. Storage states
 * (`e2e/auth.setup.ts` and friends) keep the suite well under that — but a
 * handful of specs MUST sign in for real, because signing in IS what they
 * test: the role guards in `e2e/brand/login.spec.ts`, and the brand-sets →
 * creator-sees handshake in `e2e/brand/end-to-end-brand-flow.spec.ts` which
 * switches identity twice per test.
 *
 * One run fits inside the budget. TWO runs inside fifteen minutes do not, and
 * the second one fails in a way that looks like anything but a rate limit:
 * the sign-in page renders the generic "Invalid email or password" with
 * correct credentials, and whichever spec ran next reported a navigation
 * timeout. That misdiagnosis has now cost two separate debugging sessions —
 * re-running a suite must not change its result.
 *
 * SCOPE IS THE WHOLE POINT: only the seeded test emails are cleared, only in
 * the local e2e Redis, and only the login limiter. It resets the fixture's
 * own state between runs; it does not weaken the limiter under test — the
 * budget inside a single run is untouched, so a spec that genuinely burned
 * ten attempts still fails.
 */

import { sharedRedis } from "@/lib/rate-limit";
import { BRAND_EMAIL, CREATOR_EMAILS } from "./helpers/auth";

export async function resetLoginRateLimit(testUserEmail: string): Promise<void> {
  const adminEmail = process.env.TEST_ADMIN_EMAIL?.trim().toLowerCase();
  const emails = [testUserEmail, BRAND_EMAIL, ...CREATOR_EMAILS, ...(adminEmail ? [adminEmail] : [])];
  try {
    const redis = sharedRedis();
    // `checkRateLimit` prefixes its keys with `rl:` (lib/rate-limit.ts).
    await redis.del(...emails.map((e) => `rl:login:${e.trim().toLowerCase()}`));
  } catch {
    // No Redis reachable? Then the limiter is failing closed anyway and the
    // run has a much louder problem than a stale bucket. Do not mask it by
    // throwing from setup.
  }
}

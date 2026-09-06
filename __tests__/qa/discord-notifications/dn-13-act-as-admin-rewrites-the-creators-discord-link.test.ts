/**
 * discord-notifications-13 (BLOCKER) — an admin in a View-as session can
 * disconnect a creator's Discord account, and can bind their OWN Discord
 * account to that creator's Ripple row. Neither the link routes nor the
 * disconnect route call `guardAdminImpersonation`.
 *
 * `requireSession()` is the act-as chokepoint: with a live claim it returns the
 * TARGET user's id, not the admin's (lib/session.ts:15-24). That is correct for
 * reads and it is why every route that MUTATES an identity is expected to add
 * the second half — `guardAdminImpersonation()` — on top. 106 route files under
 * `app/api` do exactly that, `app/api/auth/change-password/route.ts:43-46`
 * among them, with the comment "changing the password is blocked while an admin
 * is logged in as this account".
 *
 * Three Discord identity routes do not:
 *   DELETE app/api/discord/link/route.ts:309   — clears `discordUserId` +
 *          `discordLinkedAt` on `where: { id: userId }`, and its own comment
 *          ("ALWAYS the session user. No id is read from the request.") is true
 *          and beside the point: under act-as, the session user IS the creator.
 *   GET    app/api/oauth/discord/link/route.ts:82 — signs the link state with
 *          `userId`, so the state is minted in the creator's name.
 *   GET    app/api/oauth/discord/link/callback/route.ts:210 — re-reads the same
 *          effective userId, so `state.userId === session userId` passes and the
 *          snowflake the ADMIN just authorised is claimed onto the CREATOR's row
 *          (:300-311), followed by `joinCommunityGuild` and `provisionNow`.
 *
 * `discordUserId` is an authorisation key, not a profile field. It is what
 * `/paid` resolves an editor from (lib/discord/commands/paid.ts:102-127), what
 * `resolveActingAdmin` reads (:83-92), and what the auto-edit and payout gates
 * check. Re-pointing it at another human's Discord account is a cross-identity
 * write, and clearing it silently revokes the creator's auto-editing gate and
 * their claim/withdrawal eligibility.
 *
 * WHAT THE USER IS TOLD: the creator sees the settings card flip to
 * "Connect Discord" (or to a connection they did not make) with no notification
 * and no audit line naming the admin. The admin sees an ordinary success.
 *
 * Black-box repro — EXECUTED on lane discord_notifications, db
 * ripplev2_qa_discord_notifications, no stub knobs, no worker. Transcript below
 * is the real output.
 *
 *   # 1. give a seeded creator a Discord link
 *   qa.sh tsx …/setlink.ts qa-user-creator-journey 900000000000013001
 *
 *   # 2. sign in as the seeded admin. The lane has 2FA on
 *   #    (TWO_FACTOR_ENABLED is unset ⇒ true) and the emailed code is hashed in
 *   #    Redis, so trust a device first — the documented "known device (any IP)
 *   #    → no code" path (app/api/auth/2fa/start/route.ts:134):
 *   qa.sh tsx …/trustdevice.ts admin@qa.ripple.local   # prints rc_device=<jwt>
 *   curl … POST /api/auth/callback/credentials
 *          admin@qa.ripple.local / qa-ripple-123 -b "rc_device=<jwt>"
 *     → 302 location: /dashboard          (session: id qa-user-admin, ADMIN)
 *
 *   # 3. View-as the creator
 *   curl … POST /api/admin/impersonate {"userId":"qa-user-creator-journey"}
 *     → 200 {"ok":true,"redirect":"/posts/create","target":{…journey…}}
 *
 *   # 4. read, then destroy, the CREATOR's Discord identity
 *   curl … GET /api/discord/link
 *     → 200 {"linked":true,"linkedAt":"2026-09-06T00:17:49.259Z", …}
 *          ← the CREATOR's link state; the admin has none of their own
 *   curl … DELETE /api/discord/link {"confirm":"DISCONNECT"}
 *     → 200 {"linked":false,"linkedAt":null,"membershipReason":"not_linked", …}
 *   qa.sh tsx …/setlink.ts qa-user-creator-journey READ
 *     → {"discordUserId":null,"discordLinkedAt":null}
 *
 * The creator's Discord identity was cleared by somebody else's click, with no
 * notification and no audit row naming the admin. Step 4 of the same shape —
 * GET /api/oauth/discord/link under act-as, minting a state in the creator's
 * name so the ADMIN's snowflake is claimed onto the creator's row — follows
 * from the same missing guard and was not driven (it needs a Discord authorize
 * round trip the lane's stub does not implement).
 *
 * This test is the white-box witness for that transcript. It is RED until the
 * three routes gate the way their 106 siblings do.
 *
 * Invariant broken: an act-as session may read as the target and must never
 * write the target's identity (lib/admin/impersonation.ts).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROUTES = [
  "app/api/discord/link/route.ts",
  "app/api/oauth/discord/link/route.ts",
  "app/api/oauth/discord/link/callback/route.ts",
] as const;

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

describe("discord-notifications-13 — the personal Discord link under act-as", () => {
  it("is the identity-mutating shape the guard exists for", () => {
    // Precondition: these routes really do write the session user's identity
    // columns, and really do take their user id from `requireSession`.
    const disconnect = read("app/api/discord/link/route.ts");
    expect(disconnect).toContain("requireSession()");
    expect(disconnect).toMatch(/discordUserId:\s*null/);
    expect(read("app/api/oauth/discord/link/callback/route.ts")).toContain(
      "discordUserId",
    );
  });

  it("blocks the write while an admin is logged in as that account", () => {
    const unguarded = ROUTES.filter(
      (r) => !/guardAdminImpersonation|assertNotImpersonatingMutation/.test(read(r)),
    );
    expect(unguarded).toEqual([]);
  });
});

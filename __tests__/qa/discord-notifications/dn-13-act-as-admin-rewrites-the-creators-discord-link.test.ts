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
 * Black-box repro (lane discord_notifications, db
 * ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs):
 *   1. Seed a creator with a `discordUserId` and an admin.
 *   2. POST /api/admin/impersonate {userId: <creator>} as the admin; keep the
 *      View-as cookie.
 *   3. In that session, DELETE http://localhost:3101/api/discord/link with
 *      {"confirm":"DISCONNECT"} → 200, and `User.discordUserId` for the CREATOR
 *      is now null.
 *   4. In the same session, GET /api/oauth/discord/link → a signed state in the
 *      creator's name; complete it against the lane's Discord stub and the
 *      admin's snowflake lands on the creator's row.
 *   Compare, in the same session: PUT /api/editor/payout-account → 403 "This
 *   action is disabled while logged in as another user (admin impersonation)."
 *
 * This is the white-box witness for that repro. It is RED until the three
 * routes gate the way their 106 siblings do.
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

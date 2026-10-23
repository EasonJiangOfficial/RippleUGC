/**
 * publishing-13 — one Post-for-Me disconnect webhook marks EVERY tenant's copy
 * of that social account disconnected, and notifies only one of them.
 *
 * app/api/webhooks/post-for-me/route.ts:154-158
 *
 *     const updated = await prisma.connectedAccount.updateMany({
 *       where: { providerAccountId: sa.id, provider: "POST_FOR_ME",
 *                disconnectedAt: null },
 *       data: { disconnectedAt: new Date() },
 *     });
 *
 * There is no `userId` in that WHERE. The notification below it is sent to
 * `sa.external_id`'s user only — one bell, whatever `updated.count` was.
 *
 * The shape is permitted by the schema: `ConnectedAccount`'s only uniqueness is
 * `@@unique([userId, platform, platformUserId])` — PER USER — and
 * `providerAccountId` carries no index or constraint at all. Two Ripple users
 * who connect the same social account therefore hold two rows with the same
 * `providerAccountId`.
 *
 * MEASURED (lane `publishing`): `qa-account-publishing-instagram-0`
 * (user `qa-user-creator-publishing`) and `qa-account-t2-shared-ig`
 * (user `qa-user-creator-tenancy`) both carry `providerAccountId: "sa_qa_62"`.
 * One authentic webhook —
 *   POST /api/webhooks/post-for-me
 *   post-for-me-webhook-secret: <the configured secret>
 *   {"event_type":"social.account.updated","data":{"id":"sa_qa_62",
 *    "external_id":"qa-user-creator-publishing","platform":"instagram",
 *    "status":"disconnected"}}
 * answered 200 `{"ok":true,"disconnected":2}`, and:
 *   rows:  qa-account-publishing-instagram-0 (publishing)  disconnectedAt set
 *          qa-account-t2-shared-ig           (tenancy)     disconnectedAt set
 *   ACCOUNT_DISCONNECTED notifications, by user:
 *          qa-user-creator-publishing: 1
 *          qa-user-creator-tenancy:    0
 *
 * What the second tenant is told: nothing. Their account shows disconnected
 * with no explanation, and from that moment every future PostTarget on it is
 * CANCELLED at publish time with `WARN Account @x disconnected — skipping
 * target` — a path that sends NO email and NO bell at settle
 * (lib/posts/publish-outcome-effects.ts only fires for PUBLISHED / FAILED /
 * PARTIALLY_PUBLISHED). So their posts stop going out silently.
 *
 * Two assertions, because the fix has two halves: scope the write to the event's
 * user, and notify every user whose row the write actually touched.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(
  path.join(process.cwd(), "app/api/webhooks/post-for-me/route.ts"),
  "utf8",
);

/** The disconnect write, from `updateMany(` to the closing `});`. */
function disconnectUpdateMany(): string {
  const at = src.indexOf('sa.status === "disconnected"');
  expect(at, "the disconnected branch should still exist").toBeGreaterThan(-1);
  const from = src.indexOf("updateMany({", at);
  const to = src.indexOf("});", from);
  return src.slice(from, to);
}

describe("publishing-13 — a PFM disconnect must not cross tenants", () => {
  it("the disconnect write is scoped to the user the event names", () => {
    const write = disconnectUpdateMany();
    expect(write).toContain("providerAccountId");
    expect(
      write,
      "app/api/webhooks/post-for-me/route.ts marks every ConnectedAccount with " +
        "that providerAccountId disconnected, across users — measured: one event, " +
        '{"ok":true,"disconnected":2}, two different userIds',
    ).toContain("userId");
  });

  it("the notification is not hard-wired to the event's external_id alone", () => {
    // The bell is created for `userId`, which is `sa.external_id` — read once,
    // before the write, and never re-derived from the rows that were touched.
    const notifyBlock = src.slice(
      src.indexOf("if (userId && updated.count > 0)"),
      src.indexOf("if (userId && updated.count > 0)") + 900,
    );
    expect(
      /rows|touched|for \(|map\(/.test(notifyBlock),
      "only the event's external_id user is notified; a second tenant whose row was " +
        "just disconnected is told nothing and their posts then cancel silently",
    ).toBe(true);
  });
});

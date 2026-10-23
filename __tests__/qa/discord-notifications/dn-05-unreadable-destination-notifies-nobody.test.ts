/**
 * discord-notifications-05 — an editor asks to be paid, is told it worked, and
 * NOBODY is notified: no admin inbox row, no admin e-mail, no owner Discord
 * ping, no nudge in the editor's own room. One console.error is the whole trace.
 *
 * `notifyOwnerOfWithdrawalRequest` decrypts the payout destination first. On a
 * decrypt failure it returns DESTINATION_UNREADABLE immediately
 * (lib/editor/withdrawal-notify.ts:165-189) — BEFORE `notifyAdminsInApp`
 * (:257-270), before the editor-room nudge (:195-208), before the owner ping.
 *
 * Its stated reason is sound for the channels that carry the address:
 *
 *     // No address means nothing useful to ping WITH — the owner cannot pay
 *     // somebody without a destination…
 *
 * It is not sound for the in-app admin row, which the very next block
 * documents as carrying no address at all:
 *
 *     // …MASKED-FREE by design: it carries no address at all, because an
 *     // in-app notification is read on whatever screen happens to be open.
 *
 * So the one channel that needs no destination is the one that is skipped, and
 * it is the channel whose whole job is to be "the fallback signal when no
 * recipient address resolves" (:255-257).
 *
 * The row itself commits FIRST (app/api/editor/withdrawals/route.ts:178), so
 * this is not a rollback — the money request is open and unannounced.
 *
 * Reachable exactly as the code says: "a decrypt failure means ENCRYPTION_KEY
 * rotated or the row is corrupt". A key rotation with existing open requests is
 * an ordinary ops event, and every open request written before the rotation
 * lands in this branch at once.
 *
 * WHAT THE USER IS TOLD:
 *   editor: the withdrawal page shows the request as **Requested** — the POST
 *     returned 200 and the row exists. Nothing says it was not announced.
 *   admin/owner: nothing on any surface. The request appears only if somebody
 *     happens to open /admin?tab=editors.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs — the ciphertext is corrupt, which
 * is what a rotated ENCRYPTION_KEY looks like to this reader):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-05-unreadable-destination-notifies-nobody.test.ts
 *
 * Invariant broken: a money request always reaches a human through at least one
 * channel that does not need the destination.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { notifyOwnerOfWithdrawalRequest } from "@/lib/editor/withdrawal-notify";

const ADMIN = "qa-dn05-admin";
const EDITOR = "qa-dn05-editor";
const REQUEST_ID = "qa-dn05-request";

async function wipe() {
  await prisma.notification.deleteMany({ where: { userId: { in: [ADMIN, EDITOR] } } });
  await prisma.emailOutbox.deleteMany({
    where: { messageKey: { startsWith: `editor-withdrawal-request:${REQUEST_ID}` } },
  });
  await prisma.user.deleteMany({ where: { id: { in: [ADMIN, EDITOR] } } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: ADMIN, email: "dn05-admin@qa.local", name: "DN05 Admin", adminRole: "ADMIN" },
      { id: EDITOR, email: "dn05-editor@qa.local", name: "DN05 Editor" },
    ],
  });
});

afterAll(wipe);

describe("discord-notifications-05 — an unreadable destination silences every channel", () => {
  it("still raises the address-free admin inbox row", async () => {
    const result = await notifyOwnerOfWithdrawalRequest({
      requestId: REQUEST_ID,
      editorUserId: EDITOR,
      editorName: "DN05 Editor",
      editorEmail: "dn05-editor@qa.local",
      amountCents: 5000,
      requestedAt: new Date("2026-09-10T09:00:00.000Z"),
      // What a rotated ENCRYPTION_KEY leaves behind on an already-written row.
      paypalEmailCiphertext: "v1:rotated:ciphertext-that-no-longer-decrypts",
    });

    // The function reports the state honestly to its caller…
    expect(result.notified).toBe(false);
    expect(result.reason).toBe("DESTINATION_UNREADABLE");

    // …and the route commits the row regardless, so the editor is told it worked.
    // The finding: the address-free channel is silent too.
    const adminInbox = await prisma.notification.findMany({
      where: { userId: ADMIN },
      select: { type: true, body: true },
    });
    expect(adminInbox.map((n) => n.type)).toEqual(["EDITOR_WITHDRAWAL_REQUESTED"]);
    // And it must stay address-free, which is exactly why it can be raised here.
    expect(adminInbox[0]?.body ?? "").not.toContain("@");
  });
});

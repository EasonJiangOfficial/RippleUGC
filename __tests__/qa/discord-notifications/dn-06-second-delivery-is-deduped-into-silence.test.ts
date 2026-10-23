/**
 * discord-notifications-06 — after a revision, the creator is never told their
 * edit is ready a second time. Both channels dedupe to silence.
 *
 * `notifyCreatorRequestDelivered` keys the inbox row on the request alone
 * (lib/editor/notifications.ts:729):
 *
 *     dedupeKey: `edit-request-delivered:${editRequestId}`
 *
 * and the e-mail on the same shape, with the reason written down
 * (lib/editor/request-emails.ts:521-522):
 *
 *     // Delivery is terminal, so the request id alone is a complete key.
 *
 * Delivery is NOT terminal on this rail. Revisions are unlimited and free
 * (owner 2026-08-14, quoted at prisma/schema.prisma:8379), and the flow is
 * deliver → creator requests a revision → the SAME editor delivers again.
 * `deliverEditRequest` calls the notifier on every delivery
 * (lib/editor/requests.ts:1580-1582); `Notification.dedupeKey` is globally
 * `@unique` and `enqueueEmail` is idempotent on `messageKey`, so the second
 * and every later delivery are silent no-ops.
 *
 * The sibling rail already solved this: the named/handoff rail keys delivery
 * `editor-delivery:<post>:<revisionCount>` (lib/notification-service.ts:592-732),
 * and a revision count is available here too — `EditRequest._count.revisions`
 * (prisma/schema.prisma:8272-8276).
 *
 * WHAT THE USER IS TOLD: on the first delivery, "Your edited video is ready".
 * On the re-delivery they asked for, nothing — no inbox row, no e-mail, no
 * badge. The request page shows DELIVERED if they open it, so the creator is
 * left refreshing the page they were promised a notification about, on the one
 * transition they are actively waiting for.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-06-second-delivery-is-deduped-into-silence.test.ts
 *
 * Invariant broken: one notification per transition the creator is waiting on.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { notifyCreatorRequestDelivered } from "@/lib/editor/notifications";

const CREATOR = "qa-dn06-creator";
const EDITOR = "qa-dn06-editor";
const REQ = "qa-dn06-request";

async function wipe() {
  await prisma.editRequestRevision.deleteMany({ where: { editRequestId: REQ } });
  await prisma.editRequest.deleteMany({ where: { id: REQ } });
  await prisma.notification.deleteMany({ where: { userId: CREATOR } });
  await prisma.emailOutbox.deleteMany({
    where: { messageKey: { startsWith: `creator-request-delivered:${REQ}` } },
  });
  await prisma.user.deleteMany({ where: { id: { in: [CREATOR, EDITOR] } } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: CREATOR, email: "dn06-creator@qa.local", name: "DN06 Creator" },
      { id: EDITOR, email: "dn06-editor@qa.local", name: "DN06 Editor" },
    ],
  });
  await prisma.editRequest.create({
    data: {
      id: REQ,
      creatorUserId: CREATOR,
      editorUserId: EDITOR,
      referenceVideoId: "qa-dn06-video",
      title: "DN06 raw cut",
      status: "DELIVERED",
      claimedAt: new Date("2026-09-10T09:00:00.000Z"),
      claimDeadlineAt: new Date("2026-09-11T09:00:00.000Z"),
      deliveredAt: new Date("2026-09-10T12:00:00.000Z"),
      deliveredAssetPath: "qa/dn06/cut-1.mp4",
    },
  });
});

afterAll(wipe);

describe("discord-notifications-06 — the re-delivery after a revision", () => {
  it("tells the creator their edit is ready both times", async () => {
    // Delivery 1.
    expect(await notifyCreatorRequestDelivered(REQ)).toBe(true);

    // The creator asks for a change. Unlimited and free, by the owner's ruling.
    await prisma.editRequestRevision.create({
      data: {
        editRequestId: REQ,
        revisionNumber: 1,
        note: "Cut the first three seconds.",
        requestedByUserId: CREATOR,
      },
    });
    await prisma.editRequest.update({
      where: { id: REQ },
      data: { status: "CLAIMED", deliveredAt: null, deliveredAssetPath: null },
    });

    // Delivery 2 — the editor delivers the revised cut.
    await prisma.editRequest.update({
      where: { id: REQ },
      data: {
        status: "DELIVERED",
        deliveredAt: new Date("2026-09-10T16:00:00.000Z"),
        deliveredAssetPath: "qa/dn06/cut-2.mp4",
      },
    });
    await notifyCreatorRequestDelivered(REQ);

    const inbox = await prisma.notification.findMany({
      where: { userId: CREATOR, type: "EDIT_REQUEST_DELIVERED" },
      select: { dedupeKey: true },
    });
    const mails = await prisma.emailOutbox.count({
      where: { messageKey: { startsWith: `creator-request-delivered:${REQ}` } },
    });

    expect(inbox).toHaveLength(2);
    expect(mails).toBe(2);
  });
});

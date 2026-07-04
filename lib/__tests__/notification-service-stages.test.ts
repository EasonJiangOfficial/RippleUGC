/**
 * Adversarial tests for decomposed notification stages (thermo #12).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.hoisted(() => vi.fn());
const userMock = vi.hoisted(() => vi.fn());
const enqueueMock = vi.hoisted(() => vi.fn());
const autoPingCreatorMock = vi.hoisted(() => vi.fn());
const autoPingWinMock = vi.hoisted(() => vi.fn());
const creatorAlertTypeMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { notification: { create: createMock }, user: { findUnique: userMock } },
}));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: enqueueMock }));
vi.mock("@/lib/alerts/auto-ping", () => ({
  autoPingCreatorAlert: autoPingCreatorMock,
  autoPingWin: autoPingWinMock,
}));
vi.mock("@/lib/alerts/alert-routing", () => ({
  creatorAlertTypeForNotification: creatorAlertTypeMock,
}));

process.env.NEXTAUTH_URL = "https://app.test.com";
process.env.NEXT_PUBLIC_APP_URL = "https://app.test.com";

import {
  createInAppNotification,
  maybeEnqueueNotificationEmail,
  maybePingCreatorAlert,
  createNotification,
  notifyPayoutSent,
} from "@/lib/notification-service";

beforeEach(() => {
  vi.clearAllMocks();
  createMock.mockResolvedValue({ id: "notif-1" });
  userMock.mockResolvedValue({ email: "user@test.com" });
  enqueueMock.mockResolvedValue(undefined);
  autoPingCreatorMock.mockResolvedValue(1);
  autoPingWinMock.mockResolvedValue(true);
  creatorAlertTypeMock.mockReturnValue(null);
});

describe("stage isolation", () => {
  it("createInAppNotification is DB-only", async () => {
    await createInAppNotification({ userId: "u1", type: "T", title: "t", body: "b" });
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(autoPingCreatorMock).not.toHaveBeenCalled();
  });

  it("P2002 dedupe is idempotent", async () => {
    createMock.mockRejectedValue({ code: "P2002" });
    const r = await createInAppNotification({
      userId: "u1", type: "T", title: "t", body: "b", dedupeKey: "k",
    });
    expect(r.deduped).toBe(true);
  });

  it("createNotification never pings Discord", async () => {
    creatorAlertTypeMock.mockReturnValue("campaign-pay-changed");
    await createNotification({ userId: "u1", type: "CAMPAIGN_PAY_UPDATED", title: "t", body: "b" });
    expect(autoPingCreatorMock).not.toHaveBeenCalled();
  });
});

describe("money-safety — notifyPayoutSent WIN ping", () => {
  it("WIN body never contains payout amount", async () => {
    await notifyPayoutSent({ userId: "c1", amount: 99.99, brandId: "b1", creatorName: "Jane" });
    const winBody = autoPingWinMock.mock.calls[0][0].body as string;
    expect(winBody).not.toMatch(/\$99\.99/);
    const inboxBody = createMock.mock.calls[0][0].data.body as string;
    expect(inboxBody).toMatch(/\$99\.99/);
  });

  it("skips WIN when brandId absent", async () => {
    await notifyPayoutSent({ userId: "c1", amount: 50 });
    expect(autoPingWinMock).not.toHaveBeenCalled();
  });
});

describe("maybePingCreatorAlert", () => {
  it("no-ops for non-routable types", async () => {
    await maybePingCreatorAlert({ userId: "u1", type: "PAYOUT_SENT", title: "t", body: "b" });
    expect(autoPingCreatorMock).not.toHaveBeenCalled();
  });

  it("swallows Discord errors", async () => {
    creatorAlertTypeMock.mockReturnValue("todo-due");
    autoPingCreatorMock.mockRejectedValue(new Error("down"));
    await expect(
      maybePingCreatorAlert({ userId: "u1", type: "TODO_DUE", title: "t", body: "b" }),
    ).resolves.toBeUndefined();
  });
});

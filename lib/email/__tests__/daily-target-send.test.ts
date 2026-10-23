/**
 * The send half of the daily target reminders:
 *  - the outbox re-counts a `daily-target:*` row at SEND time and drops it
 *    ("target-met") when the creator caught up, or sends the fresh render;
 *  - List-Unsubscribe headers ride ONLY those rows, through both providers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, renderMock, resendSendMock, sesSendMock } = vi.hoisted(() => ({
  prismaMock: {
    emailOutbox: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    user: { findFirst: vi.fn() },
    systemAlert: { updateMany: vi.fn() },
    usageMonthly: { upsert: vi.fn() },
  },
  renderMock: vi.fn(),
  resendSendMock: vi.fn(),
  sesSendMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/targets/daily-target-reminders", () => ({ renderDailyTargetForSend: renderMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn().mockResolvedValue(undefined),
    computeFingerprint: (source: string, code: string) => `${source}:${code}`,
  }),
);
vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function Resend() {
    return { emails: { send: resendSendMock } };
  }),
}));
vi.mock("@aws-sdk/client-ses", () => ({
  SESClient: vi.fn().mockImplementation(function SESClient() {
    return { send: sesSendMock };
  }),
  SendEmailCommand: vi.fn().mockImplementation(function SendEmailCommand(input) {
    return { kind: "simple", input };
  }),
  SendRawEmailCommand: vi.fn().mockImplementation(function SendRawEmailCommand(input) {
    return { kind: "raw", input };
  }),
}));

import { drainOutbox } from "../outbox";
import { ResendProvider, SESProvider, type EmailProvider } from "../providers";

const HEADERS = {
  "List-Unsubscribe": "<https://www.rippleugc.com/api/email/unsubscribe?t=abc.def>",
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
};

function row(messageKey: string) {
  return { id: "o1", messageKey, to: "mia@qa.local", subject: "queued", htmlBody: "<p>queued</p>", status: "PENDING", attempts: [], createdAt: new Date(), costOwnerUserId: null };
}
function stub(): EmailProvider & { send: ReturnType<typeof vi.fn> } {
  return { name: "resend", send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "m1" }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.emailOutbox.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.emailOutbox.update.mockResolvedValue({});
  prismaMock.user.findFirst.mockResolvedValue({ emailDeliveryStatus: "ok" });
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.usageMonthly.upsert.mockResolvedValue({});
});

describe("send-time recheck", () => {
  it("drops a reminder the creator already caught up on, without calling a provider", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValue([row("daily-target:u1:2026-10-22:CHECK_1")]);
    renderMock.mockResolvedValue({ skip: "target-met" });
    const provider = stub();
    const result = await drainOutbox({ providers: [provider] });
    expect(result.failed).toBe(1);
    expect(provider.send).not.toHaveBeenCalled();
    expect(renderMock).toHaveBeenCalledWith("daily-target:u1:2026-10-22:CHECK_1", "mia@qa.local");
    expect(prismaMock.emailOutbox.update.mock.calls[0][0].data).toMatchObject({ status: "FAILED", lastError: "target-met" });
  });

  it("sends the fresh render, with the List-Unsubscribe headers", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValue([row("daily-target:u1:2026-10-22:MORNING")]);
    renderMock.mockResolvedValue({ subject: "Today: 2 videos across 1 UGC deal", html: "<p>fresh</p>", headers: HEADERS });
    const provider = stub();
    expect((await drainOutbox({ providers: [provider] })).sent).toBe(1);
    expect(provider.send.mock.calls[0][0]).toMatchObject({ subject: "Today: 2 videos across 1 UGC deal", html: "<p>fresh</p>", headers: HEADERS });
  });

  it("a recheck that throws (DB timeout) puts the row back to PENDING, no meta-alert", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValue([row("daily-target:u1:2026-10-22:CHECK_1")]);
    renderMock.mockRejectedValue(new Error("connection timeout"));
    const { recordAlert } = await import("@/lib/alerts/record");
    const provider = stub();
    const result = await drainOutbox({ providers: [provider] });
    expect(result).toMatchObject({ retried: 1, failed: 0 });
    expect(provider.send).not.toHaveBeenCalled();
    expect(recordAlert).not.toHaveBeenCalled();
    expect(prismaMock.emailOutbox.update.mock.calls[0][0].data).toMatchObject({
      status: "PENDING",
      lastError: "daily-target-recheck: connection timeout",
    });
  });

  it("gives up after the retry budget instead of looping on a recheck that keeps throwing", async () => {
    const tried = Array.from({ length: 5 }, () => ({ provider: "(daily-target-recheck)", attemptedAt: "x", status: "retryable" }));
    prismaMock.emailOutbox.findMany.mockResolvedValue([{ ...row("daily-target:u1:2026-10-22:CHECK_1"), attempts: tried }]);
    renderMock.mockRejectedValue(new Error("connection timeout"));
    expect((await drainOutbox({ providers: [stub()] })).failed).toBe(1);
    expect(prismaMock.emailOutbox.update.mock.calls[0][0].data).toMatchObject({ status: "FAILED" });
  });

  it("leaves every other email alone: no recheck, no headers", async () => {
    prismaMock.emailOutbox.findMany.mockResolvedValue([row("post-success:p1")]);
    const provider = stub();
    await drainOutbox({ providers: [provider] });
    expect(renderMock).not.toHaveBeenCalled();
    expect(provider.send.mock.calls[0][0]).not.toHaveProperty("headers");
  });
});

describe("providers carry headers only when given", () => {
  const args = { to: "mia@qa.local", subject: "Today: 1 video", html: "<p>hi</p>", messageKey: "k1" };

  it("Resend", async () => {
    process.env.RESEND_API_KEY = "re_test";
    resendSendMock.mockResolvedValue({ data: { id: "r1" }, error: null });
    const provider = new ResendProvider();
    await provider.send({ ...args, headers: HEADERS });
    await provider.send(args);
    expect(resendSendMock.mock.calls[0][0].headers).toEqual(HEADERS);
    expect(resendSendMock.mock.calls[1][0]).not.toHaveProperty("headers");
  });

  it("SES sends raw MIME with the headers, and the simple form without", async () => {
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIATEST";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    sesSendMock.mockResolvedValue({ MessageId: "s1" });
    const provider = new SESProvider();
    expect(await provider.send({ ...args, headers: HEADERS })).toEqual({ status: "sent", providerMessageId: "s1" });
    await provider.send(args);
    const [raw, simple] = sesSendMock.mock.calls.map((c) => c[0]);
    expect(raw.kind).toBe("raw");
    const mime = Buffer.from(raw.input.RawMessage.Data).toString("utf8");
    expect(mime).toContain(`List-Unsubscribe: ${HEADERS["List-Unsubscribe"]}\r\n`);
    expect(mime).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n");
    expect(mime).toContain("To: mia@qa.local\r\n");
    expect(mime).toMatch(/\r\nDate: \w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000\r\n/);
    expect(mime.split("\r\n\r\n")[1].replace(/\r\n/g, "")).toBe(Buffer.from("<p>hi</p>").toString("base64"));
    expect(simple.kind).toBe("simple");
  });
});

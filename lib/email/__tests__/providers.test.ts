import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { sendMock, sesCtorMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  sesCtorMock: vi.fn(),
}));

vi.mock("@aws-sdk/client-ses", () => ({
  SESClient: vi.fn().mockImplementation(function SESClient(config) {
    sesCtorMock(config);
    return { send: sendMock };
  }),
  SendEmailCommand: vi.fn().mockImplementation(function SendEmailCommand(input) {
    return { input };
  }),
}));

const ORIGINAL_ENV = { ...process.env };

function resetEmailEnv() {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.AWS_SES_REGION;
  delete process.env.AWS_REGION;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  delete process.env.AWS_SES_FROM_EMAIL;
  delete process.env.RESEND_FROM;
}

describe("SESProvider", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    resetEmailEnv();
    sendMock.mockResolvedValue({ MessageId: "ses-msg-1" });
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("uses AWS_REGION and RESEND_FROM when SES-specific env vars are absent", async () => {
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIATEST";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    process.env.RESEND_FROM = "RippleUGC <noreply@rippleugc.com>";

    const { SESProvider } = await import("../providers");
    const aws = await import("@aws-sdk/client-ses");
    const provider = new SESProvider();

    const result = await provider.send({
      to: "creator@example.com",
      subject: "Post failed",
      html: "<p>failed</p>",
      messageKey: "post-failure:post-1",
    });

    expect(result).toEqual({
      status: "sent",
      providerMessageId: "ses-msg-1",
    });
    expect(sesCtorMock).toHaveBeenCalledWith(
      expect.objectContaining({ region: "us-east-1" }),
    );
    expect(vi.mocked(aws.SendEmailCommand).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        Source: "RippleUGC <noreply@rippleugc.com>",
        Destination: { ToAddresses: ["creator@example.com"] },
      }),
    );
  });

  it("removes subject line breaks and controls for the SES fallback", async () => {
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIATEST";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    const { SESProvider } = await import("../providers");
    const aws = await import("@aws-sdk/client-ses");
    await new SESProvider().send({ to: "creator@example.com", subject: "You claimed “Brooo😭\n❤️”", html: "<p>h</p>", messageKey: "claim:1" });
    expect(vi.mocked(aws.SendEmailCommand).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ Message: expect.objectContaining({ Subject: { Data: "You claimed “Brooo😭 ❤️”", Charset: "UTF-8" } }) }),
    );
  });

  it("classifies SES IAM send denial as systemic even when an identity email appears in the message", async () => {
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIATEST";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    const denial = Object.assign(new Error("User arn:aws:iam::123:user/auto-ugc is not authorized to perform ses:SendEmail on identity/x@example.com"), { $metadata: { httpStatusCode: 403 } });
    sendMock.mockRejectedValueOnce(denial);
    const { SESProvider } = await import("../providers");
    expect(await new SESProvider().send({ to: "creator@example.com", subject: "Normal subject", html: "<p>h</p>", messageKey: "k" })).toMatchObject({ status: "definite-failure", failureKind: "systemic" });
  });

  it("returns definite-failure when AWS credentials or region are missing", async () => {
    process.env.RESEND_FROM = "RippleUGC <noreply@rippleugc.com>";

    const { SESProvider } = await import("../providers");
    const provider = new SESProvider();

    const result = await provider.send({
      to: "creator@example.com",
      subject: "Post failed",
      html: "<p>failed</p>",
      messageKey: "post-failure:post-1",
    });

    // Unconfigured SES is a SYSTEMIC definite-failure (the fallback is dead for
    // EVERY recipient, not one bad address) — post-mortem #14. The message
    // names the missing env so the chain-level alert can say "fallback is
    // unconfigured" explicitly.
    expect(result.status).toBe("definite-failure");
    expect(result.failureKind).toBe("systemic");
    expect(result.error).toMatch(/SES not configured/);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

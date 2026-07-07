import { describe, it, expect } from "vitest";
import {
  buildUltraApplicationReceivedEmail,
  ultraApplicationReceivedMessageKey,
  buildUltraApplicationEmail,
  ultraApplicationDayKey,
  ultraApplicationMessageKey,
} from "@/lib/email/ultra-application";

describe("ultra application received email", () => {
  it("builds received email and stable message key", () => {
    const { subject, html } = buildUltraApplicationReceivedEmail({ creatorName: "Alex" });
    expect(subject).toContain("received");
    expect(html).toContain("View application status");
    expect(ultraApplicationReceivedMessageKey("u1")).toBe("ultra-application-received:u1");
  });
});

describe("ultra application decision email helpers", () => {
  it("builds distinct subjects per decision", () => {
    const approved = buildUltraApplicationEmail({
      creatorName: "Alex",
      decision: "APPROVED",
    });
    const rejected = buildUltraApplicationEmail({
      creatorName: "Alex",
      decision: "REJECTED",
    });
    expect(approved.subject).toContain("Welcome");
    expect(rejected.subject).toContain("update");
  });

  it("uses day-keyed message keys", () => {
    const day = ultraApplicationDayKey(new Date("2026-07-06T12:00:00.000Z"));
    expect(day).toBe("20260706");
    expect(ultraApplicationMessageKey("u1", "APPROVED", day)).toBe(
      "ultra-application:approved:u1:20260706",
    );
  });
});

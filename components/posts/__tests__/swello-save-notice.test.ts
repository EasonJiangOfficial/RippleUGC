/**
 * B8 / spec 2.7: what a Boosted save tells the creator, and the held-post
 * approval state. Pure helpers shared by the composer, the planner slideout,
 * the planner date cell and /posts/[id].
 */
import { describe, expect, it } from "vitest";
import { boostedSaveNotice, easternDeadlineLabel, heldApproval, heldApprovalText } from "../SwelloSubmissionStatus";

const OK = "Post rescheduled!";

describe("boostedSaveNotice", () => {
  it("an ordinary save (no Boosted fields) is a success", () => {
    expect(boostedSaveNotice(200, { id: "p" }, OK)).toEqual({ tone: "success", message: OK });
    expect(boostedSaveNotice(201, null, OK)).toEqual({ tone: "success", message: OK });
  });

  it("a confirmed remote edit is a success", () => {
    const body = { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_CONFIRMED" }] }, swello: "RESULTS", held: false };
    expect(boostedSaveNotice(200, body, OK).tone).toBe("success");
  });

  it("a HELD post is never a success, even when Swello took it", () => {
    const notice = boostedSaveNotice(201, { held: true, swello: "RECEIPT_PENDING" }, OK);
    expect(notice.tone).toBe("info");
    expect(notice.message).toMatch(/on hold/i);
    expect(notice.message).toMatch(/until you approve it/i);
  });

  it("a held remote edit that is confirmed is still held, not 'rescheduled'", () => {
    const body = { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_CONFIRMED" }] }, swello: "RESULTS", held: true };
    expect(boostedSaveNotice(200, body, OK).tone).toBe("info");
  });

  it.each(["BLOCKED", "REFUSED", "DISABLED", "PENDING_CONFIRMATION", "ERROR"])("%s is a warning that carries the server sentence", (swello) => {
    const notice = boostedSaveNotice(202, { held: false, swello, scheduleWarning: "Server sentence." }, OK);
    expect(notice).toEqual({ tone: "warning", message: "Server sentence." });
  });

  it.each(["BLOCKED", "REFUSED", "DISABLED", "PENDING_CONFIRMATION", "ERROR"])("%s without a server sentence still gets an honest one, never success", (swello) => {
    const notice = boostedSaveNotice(201, { swello }, "Locked in.");
    expect(notice.tone).toBe("warning");
    expect(notice.message).not.toBe("Locked in.");
    expect(notice.message.length).toBeGreaterThan(20);
  });

  it("an unconfirmed remote edit (202) is not a success", () => {
    const notice = boostedSaveNotice(202, { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_PENDING" }] } }, OK);
    expect(notice.tone).toBe("info");
    expect(notice.message).toMatch(/not confirmed/i);
  });

  it("a bare 202 is a warning, not a success", () => {
    expect(boostedSaveNotice(202, {}, OK).tone).toBe("warning");
  });

  it("Swello took it and nothing is held: told so, without claiming it is posted", () => {
    const notice = boostedSaveNotice(201, { held: false, swello: "RECEIPT_PENDING" }, OK);
    expect(notice.tone).toBe("info");
    expect(notice.message).toMatch(/sent to the posting partner/i);
  });

  it("approving a post that is already at Swello is a plain success", () => {
    expect(boostedSaveNotice(200, { held: false, swello: "AT_SWELLO" }, "Approved.")).toEqual({ tone: "success", message: "Approved." });
  });

  it("a scheduleWarning alone (no outcome field) is shown, not swallowed", () => {
    expect(boostedSaveNotice(201, { scheduleWarning: "Not confirmed." }, OK)).toEqual({ tone: "warning", message: "Not confirmed." });
  });
});

describe("heldApproval", () => {
  const base = { status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: "2026-10-20T18:00:00.000Z" };

  it("is null for anything that is not a held post at Swello", () => {
    expect(heldApproval({ ...base, status: "SCHEDULED" })).toBeNull();
    expect(heldApproval({ ...base, publishTransport: null })).toBeNull();
    expect(heldApproval({ ...base, publishTransport: undefined })).toBeNull();
  });

  it("uses the server's deadline when it sent one", () => {
    const held = heldApproval({ ...base, approvalDeadline: "2026-10-20T10:00:00.000Z" });
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T10:00:00.000Z") });
  });

  it("a server null deadline, or approvalTooLate, means it was taken off the schedule", () => {
    expect(heldApproval({ ...base, approvalDeadline: null })).toEqual({ kind: "too-late" });
    expect(heldApproval({ ...base, approvalDeadline: "2026-10-20T10:00:00.000Z", approvalTooLate: true })).toEqual({ kind: "too-late" });
  });

  it("derives the deadline from the earliest live Swello time minus 2h15m", () => {
    const held = heldApproval({
      ...base,
      targets: [
        { remoteScheduledFor: "2026-10-20T19:30:00.000Z", status: "PENDING_APPROVAL" },
        { remoteScheduledFor: "2026-10-20T17:40:00.000Z", status: "PENDING_APPROVAL" },
        { remoteScheduledFor: "2026-10-20T10:00:00.000Z", status: "FAILED" },
      ],
    });
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T15:25:00.000Z") });
  });

  it("with no Swello time yet, assumes the earliest jitter (an hour early) as the server does", () => {
    const held = heldApproval({ ...base, publishTransport: "SWELLO_PENDING", targets: [{ remoteScheduledFor: null, status: "PENDING_APPROVAL" }] });
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T14:45:00.000Z") });
  });
});

describe("chip copy", () => {
  it("names the deadline in Eastern time", () => {
    // 2026-10-20 is EDT (UTC-4): 14:45Z is 10:45 AM ET.
    expect(easternDeadlineLabel(new Date("2026-10-20T14:45:00.000Z"))).toBe("Oct 20, 10:45 AM ET");
    expect(heldApprovalText({ kind: "deadline", at: new Date("2026-10-20T14:45:00.000Z") })).toBe("Waiting for approval · approve by Oct 20, 10:45 AM ET");
  });

  it("says plainly when the post was taken off the schedule", () => {
    expect(heldApprovalText({ kind: "too-late" })).toMatch(/taken off the schedule/i);
  });
});

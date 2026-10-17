/**
 * B8 / spec 2.7: what a Boosted save tells the creator, and the held-post
 * approval state. Pure helpers shared by the composer, the planner slideout,
 * the planner date cell and /posts/[id].
 */
import { describe, expect, it } from "vitest";
import { boostedBatchSummaryLine, boostedSaveNotice, easternDeadlineLabel, HELD_TOO_LATE_SENTENCE, heldApproval, heldApprovalText, tapBoostedSaveNotices, type BoostedSaveNotice } from "../SwelloSubmissionStatus";
import { APPROVAL_DEADLINE_LEAD_MS } from "@/lib/scheduling/lead-time";

const OK = "Post rescheduled!";

describe("boostedSaveNotice", () => {
  it("an ordinary save (no Boosted fields) is a success", () => {
    expect(boostedSaveNotice(200, { id: "p" }, OK)).toEqual({ tone: "success", kind: "success", message: OK });
    expect(boostedSaveNotice(201, null, OK)).toEqual({ tone: "success", kind: "success", message: OK });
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
    expect(notice).toMatchObject({ tone: "warning", message: "Server sentence." });
    expect(notice.kind).toBe(["BLOCKED", "REFUSED", "DISABLED"].includes(swello) ? "not-taken" : "unconfirmed");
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
    expect(boostedSaveNotice(200, { held: false, swello: "AT_SWELLO" }, "Approved.")).toEqual({ tone: "success", kind: "success", message: "Approved." });
  });

  it("a scheduleWarning alone (no outcome field) is shown, not swallowed", () => {
    expect(boostedSaveNotice(201, { scheduleWarning: "Not confirmed." }, OK)).toEqual({ tone: "warning", kind: "warning", message: "Not confirmed." });
  });
});

describe("a held save past its approval cutoff", () => {
  it("is a plain warning, never the held 'success', even beside an unconfirmed edit", () => {
    expect(boostedSaveNotice(201, { held: true, swello: "RECEIPT_PENDING", approvalDeadline: "2026-10-20T10:00:00.000Z", approvalTooLate: true }, OK)).toEqual({ tone: "warning", kind: "warning", message: HELD_TOO_LATE_SENTENCE });
    expect(boostedSaveNotice(202, { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_PENDING" }] }, held: true, swello: "RESULTS", approvalTooLate: true }, OK).message).toBe(HELD_TOO_LATE_SENTENCE);
    expect(HELD_TOO_LATE_SENTENCE).toMatch(/3 hours before it posts/);
    expect(HELD_TOO_LATE_SENTENCE).toMatch(/taken off the schedule within minutes/);
  });
  it("a held save inside the cutoff still says on hold", () => {
    expect(boostedSaveNotice(201, { held: true, swello: "RECEIPT_PENDING", approvalTooLate: false }, OK).kind).toBe("held");
  });
});

describe("heldApproval", () => {
  const base = { status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: "2026-10-20T18:00:00.000Z" };
  // A fixed clock, well before every deadline below.
  const NOW = Date.parse("2026-10-19T00:00:00.000Z");

  it("is null for anything that is not a held post at Swello", () => {
    expect(heldApproval({ ...base, status: "SCHEDULED" })).toBeNull();
    expect(heldApproval({ ...base, publishTransport: null })).toBeNull();
    expect(heldApproval({ ...base, publishTransport: undefined })).toBeNull();
  });

  it("uses the server's deadline when it sent one", () => {
    const held = heldApproval({ ...base, approvalDeadline: "2026-10-20T10:00:00.000Z" }, NOW);
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T10:00:00.000Z") });
  });

  it("a server null deadline means it was taken off the schedule", () => {
    expect(heldApproval({ ...base, approvalDeadline: null }, NOW)).toEqual({ kind: "too-late" });
    expect(heldApproval({ ...base, approvalDeadline: null, approvalTooLate: true }, NOW)).toEqual({ kind: "too-late" });
  });

  it("approvalTooLate with a deadline: too late, still at the partner, coming off", () => {
    expect(heldApproval({ ...base, approvalDeadline: "2026-10-20T10:00:00.000Z", approvalTooLate: true }, NOW)).toEqual({ kind: "too-late", live: true });
  });

  it("never an 'approve by' time in the past: a served or derived deadline that passed is too late", () => {
    const served = Date.parse("2026-10-20T10:00:00.000Z");
    expect(heldApproval({ ...base, approvalDeadline: "2026-10-20T10:00:00.000Z", approvalTooLate: false }, served)).toEqual({ kind: "too-late", live: true });
    // Saved at the 3h minimum lead with Swello's time still unknown: the cutoff (time - 1h jitter - 3h) passed at save.
    const scheduledAt = Date.parse(base.scheduledAt);
    const savedAt = scheduledAt - 3 * 3_600_000;
    expect(heldApproval({ ...base, publishTransport: "SWELLO_PENDING", targets: [{ remoteScheduledFor: null, status: "PENDING_APPROVAL" }] }, savedAt)).toEqual({ kind: "too-late", live: true });
    // Swello jittered it 40 min early: the cutoff is that time minus exactly 3h.
    const jittered = scheduledAt - 40 * 60_000;
    const at = (now: number) => heldApproval({ ...base, targets: [{ remoteScheduledFor: new Date(jittered).toISOString(), status: "PENDING_APPROVAL" }] }, now);
    expect(at(jittered - APPROVAL_DEADLINE_LEAD_MS - 1)).toEqual({ kind: "deadline", at: new Date(jittered - 3 * 3_600_000) });
    expect(at(jittered - APPROVAL_DEADLINE_LEAD_MS)).toEqual({ kind: "too-late", live: true });
    expect(heldApprovalText({ kind: "too-late", live: true })).toBe("Too late to approve · coming off the schedule");
  });

  it("derives the deadline from the earliest live Swello time minus 3h", () => {
    const held = heldApproval({
      ...base,
      targets: [
        { remoteScheduledFor: "2026-10-20T19:30:00.000Z", status: "PENDING_APPROVAL" },
        { remoteScheduledFor: "2026-10-20T17:40:00.000Z", status: "PENDING_APPROVAL" },
        { remoteScheduledFor: "2026-10-20T10:00:00.000Z", status: "FAILED" },
      ],
    }, NOW);
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T14:40:00.000Z") });
  });

  it("with no Swello time yet, assumes the earliest jitter (an hour early) as the server does", () => {
    const held = heldApproval({ ...base, publishTransport: "SWELLO_PENDING", targets: [{ remoteScheduledFor: null, status: "PENDING_APPROVAL" }] }, NOW);
    expect(held).toEqual({ kind: "deadline", at: new Date("2026-10-20T14:00:00.000Z") });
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

describe("the batch path (B8): one notice per saved row, an honest summary", () => {
  const n = (status: number, body: unknown) => boostedSaveNotice(status, body, "");

  it("a held row is 'held', a refused or blocked one is 'not-taken', a 202 is 'unconfirmed'", () => {
    expect(n(201, { held: true, swello: "RECEIPT_PENDING" }).kind).toBe("held");
    expect(n(201, { swello: "REFUSED" }).kind).toBe("not-taken");
    expect(n(201, { swello: "BLOCKED" }).kind).toBe("not-taken");
    expect(n(201, { swello: "DISABLED" }).kind).toBe("not-taken");
    expect(n(201, { swello: "PENDING_CONFIRMATION" }).kind).toBe("unconfirmed");
    expect(n(202, {}).kind).toBe("unconfirmed");
    expect(n(201, { swello: "RECEIPT_PENDING" }).kind).toBe("sent");
    expect(n(201, {}).kind).toBe("success");
  });

  it("names every outcome and never says 'All N scheduled' while one is not a real success", () => {
    const rows: BoostedSaveNotice[] = [n(201, {}), n(201, {}), n(201, {}), n(201, { held: true }), n(201, { swello: "REFUSED" })];
    expect(boostedBatchSummaryLine(rows, 0)).toBe("3 scheduled, 1 waiting for approval, 1 not taken by the posting partner.");
    expect(boostedBatchSummaryLine([n(201, { swello: "RECEIPT_PENDING" }), n(202, {})], 2, "planned")).toBe("1 sent to the posting partner, 1 not confirmed by the posting partner yet, 2 failed.");
  });

  it("is null when every landed row is a real success, so the caller keeps its own line", () => {
    expect(boostedBatchSummaryLine([n(201, {}), undefined], 1)).toBeNull();
    expect(boostedBatchSummaryLine([], 0)).toBeNull();
  });

  it("the tap reads POST /api/posts and POST /api/posts/batch-plan answers, and nothing else", async () => {
    const answers: Record<string, unknown> = {
      "/api/posts": { id: "p-1", held: true, swello: "RECEIPT_PENDING" },
      "/api/posts/batch-plan": { outcomes: [{ ref: "a", status: "planned", postId: "p-2", swello: "BLOCKED" }, { ref: "b", status: "failed" }] },
      "/api/posts/p-1/review-link": { id: "p-9", swello: "REFUSED" },
    };
    const call = (async (input: RequestInfo | URL) => new Response(JSON.stringify(answers[String(input)]), { status: 201 })) as typeof fetch;
    const seen: Record<string, BoostedSaveNotice> = {};
    const tapped = tapBoostedSaveNotices(call, (id, notice) => { seen[id] = notice; });
    const res = await tapped("/api/posts", { method: "POST" });
    // The runner still reads the body itself.
    expect(await res.json()).toMatchObject({ id: "p-1" });
    await tapped("/api/posts/batch-plan", { method: "POST" });
    await tapped("/api/posts/p-1/review-link", { method: "POST" });
    await tapped("/api/posts", { method: "GET" });
    expect(Object.keys(seen).sort()).toEqual(["p-1", "p-2"]);
    expect(seen["p-1"].kind).toBe("held");
    expect(seen["p-2"].kind).toBe("not-taken");
  });

  it("the tap never breaks a response it cannot read", async () => {
    const call = (async () => ({ ok: true, status: 201, json: async () => ({ id: "x" }) }) as unknown as Response) as typeof fetch;
    const seen: string[] = [];
    const res = await tapBoostedSaveNotices(call, id => seen.push(id))("/api/posts", { method: "POST" });
    expect(await res.json()).toEqual({ id: "x" });
    expect(seen).toEqual([]);
  });
});

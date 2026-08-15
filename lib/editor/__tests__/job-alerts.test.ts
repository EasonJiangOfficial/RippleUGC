/**
 * THE EDITOR DASHBOARD JOB ALERT — lib/editor/job-alerts.ts.
 *
 * Owner: *"make it so that editors get allerts on their dashboard for new
 * jobs"*.
 *
 * ═══ WHAT THIS FILE EXISTS TO PIN ══════════════════════════════════════════
 * The alert must be offered to EXACTLY the population that can claim, because a
 * count is an invitation. `editorsInScopeForRequest` and `editRequestScopeWhere`
 * already define that population; the risk this file guards is a NEW surface
 * quietly deriving a SECOND, looser one — the failure the scope module's own
 * docblock names. So the three refusal states are asserted here directly:
 *
 *   · an applicant with `approvedAt: null` — can claim nothing, must be told
 *     nothing (the card renders on `inScope`, so a leak here becomes a visible
 *     "9 jobs waiting" over a board that refuses every one of them);
 *   · a REVOKED editor (`active: false`) — a different state with the same
 *     answer, checked separately so the two can never be collapsed;
 *   · a BRAND-scoped editor — sees their org's jobs and nothing else.
 *
 * ═══ AND THAT IT SENDS NOTHING ═════════════════════════════════════════════
 * This is a dashboard poll. If it ever enqueued mail, an editor with the page
 * open would out-spam the digest the digest exists to replace — so "the outbox
 * is untouched" is asserted, not assumed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

import { getEditorJobAlert, setEditorJobEmails } from "@/lib/editor/job-alerts";
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";
const ORG_A = "org_a";
const ORG_B = "org_b";
const HOUR = 3_600_000;
const NOW = new Date("2026-08-14T12:00:00Z");

let seq = 0;
function seedRequest(over: Record<string, unknown> = {}) {
  seq += 1;
  const id = (over.id as string) ?? `er_${seq}`;
  fake.editRequests.set(id, {
    id,
    creatorUserId: CREATOR,
    brandId: null,
    campaignId: null,
    referenceVideoId: "ref",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    title: `Job ${seq}`,
    caption: null,
    notes: null,
    status: EDIT_REQUEST_STATUS.AVAILABLE,
    editorUserId: null,
    claimedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    deliveredAssetPath: null,
    deliveryNote: null,
    reclaimCount: 0,
    creditsCharged: 4,
    claimDeadlineAt: new Date(NOW.getTime() + 20 * HOUR),
    deliveryDeadlineAt: null,
    refundedAt: null,
    scheduledPostId: null,
    autoEdit: false,
    autoEditStage: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  } as never);
  return id;
}

beforeEach(() => {
  fake.reset();
  seq = 0;
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
  fake.seedUser({ id: EDITOR, name: "Sam", email: "sam@example.test" });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("who the alert is offered to", () => {
  it("an approved, active, in-scope editor sees the real open-job count", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    seedRequest();

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(true);
    expect(a.openJobs).toBe(2);
  });

  it("⛔ an APPLICANT (approvedAt null) is out of scope and counted zero", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, approved: false });
    seedRequest();
    seedRequest();

    const a = await getEditorJobAlert(EDITOR, null);
    // Both halves matter: the card hides on `inScope`, and a nonzero count
    // leaking through would be visible the moment that gate is ever loosened.
    expect(a.inScope).toBe(false);
    expect(a.openJobs).toBe(0);
  });

  it("⛔ a REVOKED editor (active false) is out of scope and counted zero", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, active: false });
    seedRequest();

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(false);
    expect(a.openJobs).toBe(0);
  });

  it("⛔ a BRAND-scoped editor is not told about ANOTHER org's job", async () => {
    fake.seedEditor(EDITOR, { globalScope: false, brandId: ORG_B });
    seedRequest({ brandId: ORG_A });

    const a = await getEditorJobAlert(EDITOR, ORG_B);
    expect(a.inScope).toBe(true);
    expect(a.openJobs).toBe(0);
  });

  it("a BRAND-scoped editor IS told about their own org's job", async () => {
    fake.seedEditor(EDITOR, { globalScope: false, brandId: ORG_A });
    seedRequest({ brandId: ORG_A });
    seedRequest({ brandId: ORG_B });

    const a = await getEditorJobAlert(EDITOR, ORG_A);
    expect(a.openJobs).toBe(1);
  });

  it("a brand-scoped editor with NO seat reaches nothing (fail-closed)", async () => {
    fake.seedEditor(EDITOR, { globalScope: false });
    seedRequest({ brandId: ORG_A });

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(false);
    expect(a.openJobs).toBe(0);
  });

  it("an editor with no profile at all reaches nothing and is not opted in", async () => {
    seedRequest();

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(false);
    expect(a.emailOnNewJobs).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the count is the OPEN board, and nothing else", () => {
  it("zero open jobs is a real zero, not an absent state", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(true);
    expect(a.openJobs).toBe(0);
  });

  it("CLAIMED, DELIVERED and CANCELLED rows are not open jobs", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest();
    seedRequest({ status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId: "ed_other" });
    seedRequest({ status: EDIT_REQUEST_STATUS.DELIVERED, editorUserId: "ed_other" });
    seedRequest({
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelReason: "CLAIM_TIMEOUT",
    });

    expect((await getEditorJobAlert(EDITOR, null)).openJobs).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the 6-job cap is REPORTED, never used to hide the board", () => {
  it("an editor at the cap still gets an honest count, flagged at capacity", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS; i += 1) {
      seedRequest({
        id: `er_mine_${i}`,
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId: EDITOR,
      });
    }
    seedRequest({ id: "er_open" });

    const a = await getEditorJobAlert(EDITOR, null);
    // The digest SKIPS an at-capacity editor (a push they can only be annoyed
    // by). This is a pull they already opened, so it stays truthful — the card
    // changes its copy, not its number.
    expect(a.openJobs).toBe(1);
    expect(a.capacity.activeClaims).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
    expect(a.capacity.atCapacity).toBe(true);
  });

  it("an editor below the cap is not flagged", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    seedRequest({
      id: "er_mine",
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: EDITOR,
    });

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.capacity.activeClaims).toBe(1);
    expect(a.capacity.atCapacity).toBe(false);
  });

  it("a REVOKED editor's own claims are still counted, not faked to zero", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, active: false });
    seedRequest({
      id: "er_mine",
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: EDITOR,
    });

    const a = await getEditorJobAlert(EDITOR, null);
    expect(a.inScope).toBe(false);
    expect(a.capacity.activeClaims).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE ANTI-SPAM POLICY: this surface is a PULL", () => {
  it("reading the alert enqueues NO email, however many jobs are open", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    for (let i = 0; i < 20; i += 1) seedRequest();

    await getEditorJobAlert(EDITOR, null);
    await getEditorJobAlert(EDITOR, null);
    await getEditorJobAlert(EDITOR, null);

    // The whole reason the email half is a 4-hourly digest: a per-view (or
    // per-request) send is how an editor gets forty a day.
    expect([...fake.outbox.values()]).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the new-job email opt-out is the EDITOR's to set", () => {
  it("defaults on, matching the column", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    expect((await getEditorJobAlert(EDITOR, null)).emailOnNewJobs).toBe(true);
  });

  it("turning it off is what worker/editor-job-notify.ts reads per (job, editor) pair", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });

    expect(await setEditorJobEmails(EDITOR, false)).toBe(true);
    expect((await getEditorJobAlert(EDITOR, null)).emailOnNewJobs).toBe(false);
    // `sendEditorJobAvailableEmail` (lib/editor/request-emails.ts) reads this
    // SAME column via `editorProfile.findUnique` before building the mail —
    // asserted against the stored ROW, so this pins the column the send layer
    // actually reads, not just our own read-back.
    const recipients = [...fake.editorProfiles.values()].filter(
      (p) => p.active && p.emailOnNewJobs,
    );
    expect(recipients.map((p) => p.userId)).not.toContain(EDITOR);
  });

  it("and back on again", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, emailOnNewJobs: false });
    expect(await setEditorJobEmails(EDITOR, true)).toBe(true);
    expect((await getEditorJobAlert(EDITOR, null)).emailOnNewJobs).toBe(true);
  });

  it("⛔ NEVER mints a profile for someone an admin did not grant one", async () => {
    expect(await setEditorJobEmails("u_nobody", true)).toBe(false);
    expect(
      [...fake.editorProfiles.values()].some((p) => p.userId === "u_nobody"),
    ).toBe(false);
  });
});

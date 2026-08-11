/**
 * SELF-SERVE EDITOR SIGNUP + THE OWNER'S MANUAL APPROVAL GATE.
 *
 * Owner, 2026-08-11, verbatim: *"For editors… they should be able to just sign
 * up to Ripple and then start editing… Right now just make them the editor
 * accounts so they can sign up and then I manually approve them."* And: *"All
 * the editors on the platform should be already included in general for Ripple…
 * Don't limit them."*
 *
 * ═══ THE PROPERTY EVERY TEST HERE DEFENDS ═════════════════════════════════
 * A PENDING applicant must be able to exist without being able to WORK, and
 * must stay distinguishable from a REVOKED editor. Those are two different
 * columns (`approvedAt` vs `active`) precisely so the product can never show one
 * the other's message — and so a manual-approval queue cannot be emptied by
 * accident.
 *
 * Runs against the fake Prisma, which carries the REAL unique constraint on
 * `EditorProfile.userId`, so "applying twice creates one row" is proven by the
 * constraint rather than by a spy count.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
const fakeRef = fake;

vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({
    id: "org_platform",
    isPlatformOrg: true,
  })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  provisionMarketplaceEditor,
  registerSelfServeEditor,
  revokeMarketplaceEditor,
} from "@/lib/editor/provisioning";
import {
  editRequestScopeWhere,
  editorsInScopeForRequest,
  resolveEditorScope,
} from "@/lib/editor/scope";

const APPLICANT = "u_applicant";
const ADMIN = "u_admin";

beforeEach(() => {
  fake.reset();
  fake.seedUser({ id: ADMIN, plan: "ADMIN", adminRole: "ADMIN" });
  fake.seedUser({ id: APPLICANT, plan: "FREE" });
});

describe("a person can apply to edit without an admin", () => {
  it("creates a PENDING profile — visible to the owner, able to do nothing", async () => {
    const result = await registerSelfServeEditor({ userId: APPLICANT });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.state).toBe("pending");
    expect(result.created).toBe(true);

    // The row exists — that is the whole point, it is how the owner SEES them.
    expect(fake.editorProfiles.size).toBe(1);
    const row = [...fake.editorProfiles.values()][0];
    expect(row.approvedAt).toBeNull();
    expect(row.active).toBe(true);
    // "All the editors on the platform should be already included in general
    // for Ripple" — the pool membership is decided at signup, not at approval.
    expect(row.globalScope).toBe(true);
    // ⚠️ NO ADMIN TOUCHED THIS ROW. A non-null grantedByUserId here would mean
    // the application had been recorded as though someone had already acted.
    expect(row.grantedByUserId).toBeNull();
  });

  it("mints NO workspace seat — applying must not cost them their own account", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });

    // middleware.ts confines an account to /editor the moment it holds an EDITOR
    // seat. A seat at APPLICATION time would lock an ordinary Ripple creator out
    // of their own dashboard while they waited on a decision.
    const seats = [...fake.teamMembers.values()].filter(
      (m) => m.userId === APPLICANT,
    );
    expect(seats).toEqual([]);
  });

  it("is idempotent: re-applying returns the same row, still pending", async () => {
    const first = await registerSelfServeEditor({ userId: APPLICANT });
    const second = await registerSelfServeEditor({ userId: APPLICANT });

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.editorProfileId).toBe(first.editorProfileId);
    expect(second.created).toBe(false);
    expect(second.state).toBe("pending");
    expect(fake.editorProfiles.size).toBe(1);
  });

  it("404s for a user id with no account", async () => {
    const result = await registerSelfServeEditor({ userId: "u_nobody" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.status).toBe(404);
    expect(fake.editorProfiles.size).toBe(0);
  });

  it("⛔ re-applying NEVER resurrects a REVOKED editor as a new applicant", async () => {
    await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "ADMIN_DIRECT",
    });
    await revokeMarketplaceEditor({ actorUserId: ADMIN, targetUserId: APPLICANT });

    const again = await registerSelfServeEditor({ userId: APPLICANT });

    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("unreachable");
    // Reported as REVOKED, not "pending". If this said pending, a withdrawn
    // account would re-enter the owner's decision queue on every re-apply, and
    // the UI would tell someone whose access was taken away that their
    // application is under review.
    expect(again.state).toBe("revoked");
    const row = [...fake.editorProfiles.values()][0];
    expect(row.active).toBe(false);
  });
});

describe("a PENDING applicant can claim nothing", () => {
  it("editRequestScopeWhere refuses them even though globalScope is true", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });

    const scope = await resolveEditorScope(APPLICANT, null);
    expect(scope.globalScope).toBe(true);
    expect(scope.active).toBe(true);
    // Approved is the ONLY thing standing between them and the whole platform.
    expect(scope.approved).toBe(false);
    // null MUST be read by callers as an empty result set, never as an
    // unfiltered query — that distinction is how a scope bug becomes "every
    // applicant sees everything".
    expect(editRequestScopeWhere(scope)).toBeNull();
  });

  it("is never in the job-digest recipient set", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });
    fake.seedUser({ id: "u_approved", plan: "FREE" });
    fake.seedEditor("u_approved", { globalScope: true });

    const recipients = await editorsInScopeForRequest(null);

    // Emailing "3 new jobs waiting" to someone every one of those jobs will
    // refuse is the cruellest available bug.
    expect(recipients).toEqual(["u_approved"]);
  });

  it("is excluded even when they hold a BRAND seat in the requesting org", async () => {
    // The brand-seat half of the fan-out is a separate query from the global
    // half, so the approval gate has to be on BOTH or a pending applicant
    // arrives through the org door instead.
    fake.seedEditor(APPLICANT, { approved: false, brandId: "org_a" });
    fake.seedUser({ id: "u_org_editor", plan: "FREE" });
    fake.seedEditor("u_org_editor", { brandId: "org_a" });

    const recipients = await editorsInScopeForRequest("org_a");
    expect(recipients).toEqual(["u_org_editor"]);
    expect(recipients).not.toContain(APPLICANT);
  });
});

describe("approval is the admin's, and it is what unlocks the work", () => {
  it("stamps approvedAt, records the admin, and opens the pool", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });

    const approved = await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "EDITOR_SIGNUP_APPROVAL",
    });
    expect(approved.ok).toBe(true);

    const row = [...fake.editorProfiles.values()][0];
    expect(row.approvedAt).not.toBeNull();
    expect(row.grantedByUserId).toBe(ADMIN);
    expect(row.globalScope).toBe(true);

    const scope = await resolveEditorScope(APPLICANT, null);
    expect(scope.approved).toBe(true);
    // Global reach: no brandId term at all.
    expect(editRequestScopeWhere(scope)).toEqual({});
  });

  it("mints the workspace seat at APPROVAL, in the platform org, exactly one", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });
    await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "EDITOR_SIGNUP_APPROVAL",
    });

    const seats = [...fake.teamMembers.values()].filter(
      (m) => m.userId === APPLICANT,
    );
    expect(seats).toHaveLength(1);
    expect(seats[0].brandId).toBe("org_platform");
  });

  it("a NON-admin cannot approve", async () => {
    fake.seedUser({ id: "u_random", plan: "FREE" });
    await registerSelfServeEditor({ userId: APPLICANT });

    const result = await provisionMarketplaceEditor({
      actorUserId: "u_random",
      targetUserId: APPLICANT,
      source: "EDITOR_SIGNUP_APPROVAL",
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toBe("NOT_ADMIN");
    const scope = await resolveEditorScope(APPLICANT, null);
    expect(scope.approved).toBe(false);
  });

  it("⚠️ a LATER admin action never moves the original approval instant", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });
    await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "EDITOR_SIGNUP_APPROVAL",
    });
    const firstApproval = [...fake.editorProfiles.values()][0].approvedAt;
    expect(firstApproval).not.toBeNull();

    // An admin downgrading their scope months later is not a re-approval.
    await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "ADMIN_DIRECT",
      globalScope: false,
    });

    const row = [...fake.editorProfiles.values()][0];
    expect(row.approvedAt).toEqual(firstApproval);
    expect(row.globalScope).toBe(false);
  });

  it("revoking an APPROVED editor leaves approvedAt intact — revoked ≠ pending", async () => {
    await registerSelfServeEditor({ userId: APPLICANT });
    await provisionMarketplaceEditor({
      actorUserId: ADMIN,
      targetUserId: APPLICANT,
      source: "EDITOR_SIGNUP_APPROVAL",
    });
    await revokeMarketplaceEditor({ actorUserId: ADMIN, targetUserId: APPLICANT });

    const row = [...fake.editorProfiles.values()][0];
    expect(row.active).toBe(false);
    // THE distinction, in one assertion: a revoked editor still carries the
    // record that they were once let in. A pending applicant never does.
    expect(row.approvedAt).not.toBeNull();

    const scope = await resolveEditorScope(APPLICANT, null);
    expect(scope.active).toBe(false);
    expect(scope.approved).toBe(true);
    expect(editRequestScopeWhere(scope)).toBeNull();
  });
});

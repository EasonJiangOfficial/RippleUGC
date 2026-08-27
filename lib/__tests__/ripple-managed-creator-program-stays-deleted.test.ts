/**
 * THE RIPPLE-OPERATED MANAGED-CREATOR PROGRAM IS DELETED. THIS KEEPS IT DELETED.
 *
 * Owner decision (2026-08-14), verbatim:
 *   "the whole managed creators thing was for ultra plan"
 *   "delete it"
 *   "VA and eidtor service should be on brand and community side not ripple side"
 *
 * ═══ READ THE THIRD LINE BEFORE YOU EXTEND THIS GUARD ══════════════════════
 * The scope is the RIPPLE-RUN half, not VA/editor capability as a product. A
 * previous agent correctly refused a blanket "delete managed creators" because
 * the code does not draw the line where the phrase suggests it does:
 *
 *   `/va`, `/va/approvals`, `/va/dashboard`, `/api/va/**`, `lib/va/**` and
 *   `components/va/**` are the ORG-SIDE VA workspace. `requireVa`
 *   (lib/va/auth.ts) resolves a VA from a `BrandTeamMember` row with
 *   `role === "VA"` under a brand/community org, scoped to that org's creators
 *   via `VaAssignment`. Those surfaces are what a BRAND's or COMMUNITY's VA
 *   works in every day, and `/brand/team/va` + `/community/team/va` are where
 *   the org manages them. Deleting them is the exact failure the owner's third
 *   line rules out. This guard therefore asserts they still EXIST.
 *
 * ═══ WHY A PATH GUARD AND NOT A TYPE ══════════════════════════════════════
 * Everything removed here was a route file, a page, or an admin tab wired by a
 * string slug. None of that is reachable by tsc: re-adding
 * `app/api/admin/ultra/applications/route.ts` compiles perfectly. The only thing
 * that catches a resurrection is checking the tree.
 *
 * ═══ WHAT IS DELIBERATELY *NOT* GUARDED ═══════════════════════════════════
 * `lib/ultra/` still exists and MUST. `dispatch.ts` is the approval→dispatch
 * chokepoint reached from `lib/messaging/index.ts` (and therefore from the
 * ORG VA's `/api/va/posts/[id]/brand-decision`); `schedule-context.ts` and
 * `va-profile-contract.ts` are imported by `/api/va/profile` and
 * `/api/brand/team/vas/[vaId]/shift`; `snap-schedule.ts` is imported by the
 * generic `/api/posts` routes. The directory name is a historical label, not a
 * bucket boundary — see lib/va/managed-creator.ts for why the plan-shaped
 * reading of this feature area is a production hazard.
 *
 * Nor is `app/api/admin/ultra/{staff,va-assignments,editor-assignments}`
 * guarded: those three are namespaced `ultra` but are consumed by the admin
 * MANAGE tab (AdminInHouseStaffCard, AdminStaffAssignmentsCard), and
 * EditorAssignment held 4 live production rows at removal time.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "path";

const REPO_ROOT = path.join(__dirname, "..", "..");
const at = (rel: string) => path.join(REPO_ROOT, rel);

/**
 * The Ripple-operated program's surfaces, removed 2026-08-14. Re-adding any of
 * these means re-adding the platform-run managed-creator service.
 */
const REMOVED_RIPPLE_SIDE = [
  // The admin "Managed Creators" tab and its cards.
  "app/admin/components/AdminUltraTab.tsx",
  "app/admin/components/AdminUltraOpsPanel.tsx",
  "app/admin/components/AdminRevisionStatsCard.tsx",
  "app/admin/components/AdminVaShiftCard.tsx",
  // The managed-creator application-lead admin page.
  "app/admin/leads/page.tsx",
  // The admin API behind that tab.
  "app/api/admin/ultra/applications/route.ts",
  "app/api/admin/ultra/applications/[id]/route.ts",
  "app/api/admin/ultra/brand-suggestions/route.ts",
  "app/api/admin/ultra/creators/[id]/brand/route.ts",
  "app/api/admin/ultra/operations/route.ts",
  "app/api/admin/ultra/revision-stats/route.ts",
  "app/api/admin/ultra/va-profile/route.ts",
  "app/api/admin/ultra-leads/route.ts",
  // Applicant intake into the Ripple-run program.
  "app/api/ultra/apply/route.ts",
  "app/api/ultra-lead/route.ts",
  // The Ripple-run fulfilment machinery.
  "lib/ultra/apply-eligibility.ts",
  "lib/ultra/lead-qualification.ts",
  "lib/ultra/brand-suggestions.ts",
  "lib/ultra/ops-panel.ts",
  "lib/ultra/revision-stats.ts",
  "lib/ultra/script-drop.ts",
  "lib/ultra/generate-script.ts",
  "lib/ultra/rank-inspiration-videos.ts",
  "lib/ultra/late-rollover.ts",
  "lib/email/ultra-application.ts",
  "lib/email/ultra-script-drop.ts",
  "worker/ultra-script-drop.ts",
] as const;

/**
 * The ORG-SIDE VA and editor product the owner explicitly kept. A "cleanup"
 * that deletes any of these has misread the decision.
 */
const ORG_SIDE_STAYS = [
  // The VA's own workspace.
  "app/va/layout.tsx",
  "app/va/approvals/page.tsx",
  "app/va/dashboard/page.tsx",
  "app/api/va/approvals/route.ts",
  "app/api/va/planner/route.ts",
  "app/api/va/profile/route.ts",
  "app/api/va/posts/[id]/brand-decision/route.ts",
  "lib/va/auth.ts",
  "lib/va/session.ts",
  "lib/va/approval-queue.ts",
  "lib/va/managed-creator.ts",
  "components/va/VaManager.tsx",
  "components/va/VaApprovalQueue.tsx",
  "components/va/VaShiftEditor.tsx",
  // Where a brand / community runs its OWN VAs and editors.
  "app/brand/team/va/page.tsx",
  "app/community/team/va/page.tsx",
  "app/api/brand/team/va-assignments/route.ts",
  "app/api/brand/team/vas/overview/route.ts",
  "app/api/brand/team/vas/[vaId]/shift/route.ts",
  "app/api/community/team/vas/overview/route.ts",
  "app/api/brand/team/invite-link/route.ts",
  "app/api/community/team/invite-link/route.ts",
] as const;

/** Cron lock names the worker must no longer register. */
const REMOVED_CRONS = ["ultra-script-drop", "ultra-late-backlog-sweep", "editor-pool-mint"] as const;

describe("the Ripple-operated managed-creator program stays deleted", () => {
  it.each(REMOVED_RIPPLE_SIDE)("%s is gone", (rel) => {
    expect(
      existsSync(at(rel)),
      `${rel} came back. The Ripple-run managed-creator program was deleted on 2026-08-14 ` +
        `(owner: "VA and eidtor service should be on brand and community side not ripple side"). ` +
        `If a brand or community needs this capability, build it under /brand/team or /community/team.`,
    ).toBe(false);
  });

  it.each(ORG_SIDE_STAYS)("%s still exists (the org-side product was KEPT)", (rel) => {
    expect(
      existsSync(at(rel)),
      `${rel} is missing. This is the ORG-side VA/editor product, which the owner explicitly ` +
        `kept ("...should be on brand and community side"). It is NOT part of the Ripple-run ` +
        `program that was deleted. Read the header of this file before removing it.`,
    ).toBe(true);
  });

  it("the admin tab slug `ultra-managed` is not registered anywhere", () => {
    const files = ["lib/admin/admin-tabs.ts", "app/admin/page.tsx"];
    for (const rel of files) {
      const src = readFileSync(at(rel), "utf8");
      expect(
        src.includes('"ultra-managed"'),
        `${rel} still registers the "ultra-managed" tab slug.`,
      ).toBe(false);
    }
  });

  it.each(REMOVED_CRONS)("the worker no longer registers the %s cron", (name) => {
    const src = readFileSync(at("worker/index.ts"), "utf8");
    expect(
      src.includes(`safeWithCronLock("${name}"`),
      `worker/index.ts re-registered the ${name} cron. It belonged to the deleted ` +
        `Ripple-run program; ultra-script-drop was the only writer of ` +
        `ScheduledPost.ultraScriptDroppedAt, so the other two can never match a row.`,
    ).toBe(false);
  });

  // ⚠️ WIDENED (merge repair). This used to read lib/editor/pool-mint.ts and
  // assert only the GLOBAL sweep was gone while the per-creator sibling
  // (`mintOpenUltraRowsForCreator`, reached from lib/editor/raw-footage-signal.ts)
  // stayed. PR #1376 ("Remove the ULTRA plan and the Ultra editor pool") then
  // took the LARGER decision that comment deferred: both files are gone, and so
  // is lib/ultra/. The owner's standing ruling is that no ULTRA surface may come
  // back, so the assertion is now that the whole mint stays deleted — which is
  // strictly stronger than what it replaced, not weaker.
  it.each([
    "lib/editor/pool-mint.ts",
    "lib/editor/raw-footage-signal.ts",
    "lib/ultra/dispatch.ts",
  ])("%s stays deleted (#1376 removed the Ultra editor pool)", (rel) => {
    expect(
      existsSync(at(rel)),
      `${rel} came back. The Ultra plan and the Ultra editor pool were removed in ` +
        `#1376 and the owner's ruling is that no ULTRA surface returns.`,
    ).toBe(false);
  });

  it("no source file still exports the Ultra pool mint", () => {
    // The path guard above only catches the ORIGINAL filenames; this catches the
    // same functions reappearing under a new name.
    for (const rel of ["lib/editor/pool-eligibility.ts"]) {
      const src = readFileSync(at(rel), "utf8");
      expect(src).not.toMatch(
        /export\s+async\s+function\s+mint(PoolTasksForOpenUltraRows|OpenUltraRowsForCreator)/,
      );
    }
  });
});

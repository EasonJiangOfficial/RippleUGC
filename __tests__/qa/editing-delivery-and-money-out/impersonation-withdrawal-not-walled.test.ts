/**
 * editing-delivery-and-money-out-01 (SERIOUS) — an admin in a View-as session
 * can raise a WITHDRAWAL in the editor's name, because the money-out POST route
 * never calls `guardAdminImpersonation`. The payout-account PUT (a lesser write
 * on the same rail) IS walled, so the omission is an inconsistency, not a
 * deliberate exemption.
 *
 * Black-box repro on lane editing_delivery (QA_PORT=3102, worker role
 * housekeeping, lane DB ripplev2_qa_editing_delivery):
 *   1. Give qa-user-editor-boosted-writeback a payout account, a FILED W9, a
 *      discordUserId and ≥1000 cents of RECORDED earnings (claim two minted
 *      requests through /api/editor/requests/<id>/claim).
 *   2. POST /api/admin/impersonate {userId: qa-user-editor-boosted-writeback} as
 *      admin@qa.ripple.local; keep the returned View-as cookie.
 *   3. In that session POST /api/editor/withdrawals {amountCredits:"10"}.
 *      → 201, a REQUESTED EditorWithdrawalRequest is created in the EDITOR's
 *        name, ownerNotified:true, the owner is pinged on Discord to PayPal the
 *        editor — an action and an audit record the editor never took.
 *   4. In the SAME session PUT /api/editor/payout-account → 403 "This action is
 *        disabled while logged in as another user (admin impersonation)."
 *
 * This test is the white-box witness: the withdrawals route must gate the same
 * way the payout-account route does. It is RED until the POST handler calls
 * guardAdminImpersonation.
 *
 * Suspected cause: app/api/editor/withdrawals/route.ts postHandler (no
 * guardAdminImpersonation), vs app/api/editor/payout-account/route.ts:putHandler.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

describe("editing-delivery-and-money-out-01: withdrawal POST is not walled under impersonation", () => {
  it("payout-account PUT is walled — the control exists on the rail", () => {
    const src = read("app/api/editor/payout-account/route.ts");
    expect(src).toContain("guardAdminImpersonation");
  });

  it("the money-out withdrawal POST must be walled the same way (RED today)", () => {
    const src = read("app/api/editor/withdrawals/route.ts");
    // The withdrawal POST creates a REQUESTED row and pings the owner to pay a
    // human. It is a strictly bigger money action than the payout-account edit,
    // so it must refuse an impersonated session at least as strictly.
    expect(src).toContain("guardAdminImpersonation");
  });
});

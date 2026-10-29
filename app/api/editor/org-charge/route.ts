/**
 * /api/editor/org-charge — THE EDITOR'S OWN ORGANIZATION RATES AND VIDEO COUNTS.
 *
 * Owner, 2026-09-18: editors on an organization do not get Ripple credits, but
 * their finished videos are still tracked per creator so they can calculate
 * how much they made. They set a default rate, then a different rate on any
 * video that cost more or less effort.
 *
 *   GET   — orgs, default rates, each finished video and its effective rate.
 *   PATCH — default rates (brandId) OR one video's rate (scheduledPostId).
 *
 * Rates are USD only (owner 2026-10-23: no credits). A `creditsPerVideo` in
 * the body is IGNORED and the DB column is written as 0.
 *
 * ⛔ SCOPED TO THE SESSION USER. ALWAYS. A `userId` in the body is ignored.
 * ⛔ These rates never mint EditorEarning and never raise the Ripple withdrawal
 *    balance. They are a calculator the editor uses against the organization.
 * ⛔ PATCH refuses the platform org: Ripple pool work still uses Ripple pay.
 */
import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  listEditorOrgChargeOrgs,
  parseOrgChargeAmount,
  saveEditorOrgChargeRates,
  saveEditorOrgChargeVideoRate,
} from "@/lib/editor/org-staff-pay";

async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const orgs = await listEditorOrgChargeOrgs(userId);
  return NextResponse.json({ orgs });
}

async function patchHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const body = (await req.json().catch(() => null)) as
    | {
        brandId?: unknown;
        scheduledPostId?: unknown;
        clear?: unknown;
        usdPerVideo?: unknown;
      }
    | null;

  const scheduledPostId =
    typeof body?.scheduledPostId === "string" ? body.scheduledPostId.trim() : "";
  if (scheduledPostId) {
    if (body?.clear === true) {
      const cleared = await saveEditorOrgChargeVideoRate({
        editorUserId: userId,
        scheduledPostId,
        clear: true,
      });
      if (!cleared.ok) {
        return NextResponse.json({ error: cleared.error }, { status: cleared.status });
      }
      const orgs = await listEditorOrgChargeOrgs(userId);
      return NextResponse.json({ ok: true, orgs });
    }
    const usd = parseOrgChargeAmount(body?.usdPerVideo);
    if (!usd.ok) {
      return NextResponse.json({ error: usd.error }, { status: 400 });
    }
    const saved = await saveEditorOrgChargeVideoRate({
      editorUserId: userId,
      scheduledPostId,
      usdCentsPerVideo: usd.cents,
    });
    if (!saved.ok) {
      return NextResponse.json({ error: saved.error }, { status: saved.status });
    }
    const orgs = await listEditorOrgChargeOrgs(userId);
    return NextResponse.json({ ok: true, orgs });
  }

  const brandId = typeof body?.brandId === "string" ? body.brandId.trim() : "";
  if (!brandId) {
    return NextResponse.json({ error: "Pick an organization." }, { status: 400 });
  }

  const usd = parseOrgChargeAmount(body?.usdPerVideo);
  if (!usd.ok) {
    return NextResponse.json({ error: usd.error }, { status: 400 });
  }

  const saved = await saveEditorOrgChargeRates({
    editorUserId: userId,
    brandId,
    usdCentsPerVideo: usd.cents,
  });
  if (!saved.ok) {
    return NextResponse.json({ error: saved.error }, { status: saved.status });
  }

  const orgs = await listEditorOrgChargeOrgs(userId);
  return NextResponse.json({ ok: true, orgs });
}

export const GET = routeHandler("editor/org-charge GET", getHandler);
export const PATCH = routeHandler("editor/org-charge PATCH", patchHandler);

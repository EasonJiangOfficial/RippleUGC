/**
 * app/api/admin/ultra/editor-assignments/route.ts — admin EDITOR↔Ultra-creator
 * assignment (platform-wide). The admin counterpart to
 * app/api/admin/ultra/va-assignments/route.ts: pairs an in-house EDITOR /
 * HEAD_EDITOR staff seat (on the Ripple PLATFORM org) with ULTRA creators.
 *
 * Backed by the SHARED lib/editor/assignments.ts (assignEditorToStudent /
 * unassignEditor), which — for the platform org — AUTO-ATTACHES an unassigned
 * ULTRA creator to the org as part of the assignment (the same platform
 * auto-attach the VA path uses; lib/editor/assignments.ts:114-155).
 * EditorAssignment is many↔many (@@unique[editorUserId, creatorUserId]) — a
 * creator may have several editors, unlike the 1:1 VaAssignment.
 *
 * SECURITY POSTURE (mirrors the sibling va-assignments + staff routes):
 *  - `requireAdmin()` gates EVERY method, BEFORE any body parse or DB read.
 *  - The creator pool + the POST gate are restricted to ULTRA creators via
 *    `ULTRA_MANAGED_PLAN` (lib/ultra/managed.ts) — never a re-typed literal.
 *  - `{ error }` envelopes with 400/404/409 semantics consistent with the
 *    routes around it.
 *  - MONEY-FREE: only ids / names / emails are read.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { ULTRA_MANAGED_PLAN } from "@/lib/ultra/managed";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import {
  assignEditorToStudent,
  unassignEditor,
} from "@/lib/editor/assignments";

/**
 * Resolve the Ripple platform org id — READ ONLY (never creates it here). A
 * LIST or mutation before any staff exists has no platform org, hence no editor
 * seats to act on; callers treat null as "empty roster / idempotent no-op".
 */
async function resolvePlatformOrgId(): Promise<string | null> {
  const platform = await prisma.user.findFirst({
    where: { isPlatformOrg: true },
    select: { id: true },
  });
  return platform?.id ?? null;
}

/** GET — platform-org editors, the ULTRA creator pool, and current links. */
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  const platformOrgId = await resolvePlatformOrgId();

  const [editorSeats, creators, assignments] = await Promise.all([
    platformOrgId
      ? prisma.brandTeamMember.findMany({
          where: {
            brandId: platformOrgId,
            role: { in: [...EDITOR_STAFF_ROLES] },
          },
          select: {
            userId: true,
            role: true,
            user: { select: { name: true, email: true } },
          },
          orderBy: { invitedAt: "asc" },
        })
      : Promise.resolve([]),
    // (B2) The assignable pool is ULTRA creators — filter on ULTRA_MANAGED_PLAN,
    // never re-derive. Independent of the platform org: an unassigned ULTRA
    // creator is auto-attached to it as part of the assignment.
    prisma.user.findMany({
      where: { plan: ULTRA_MANAGED_PLAN, role: "CREATOR" },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
    }),
    platformOrgId
      ? prisma.editorAssignment.findMany({
          where: { brandId: platformOrgId },
          select: { id: true, editorUserId: true, creatorUserId: true },
        })
      : Promise.resolve([]),
  ]);

  return NextResponse.json({
    editors: editorSeats.map((s) => ({
      userId: s.userId,
      role: s.role,
      name: s.user.name,
      email: s.user.email,
    })),
    creators,
    assignments,
  });
}

const assignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** POST — assign an ULTRA creator to a platform-org editor seat. */
export async function POST(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { editorUserId, creatorUserId } = parsed.data;

  const platformOrgId = await resolvePlatformOrgId();
  if (!platformOrgId) {
    return NextResponse.json(
      { error: "No in-house org yet — create staff first." },
      { status: 409 },
    );
  }

  // (B2) Explicit ULTRA gate BEFORE the shared assign. assignEditorToStudent
  // only ULTRA-checks a creator on its auto-attach (unattached) branch — a
  // creator who already holds a platform membership would SKIP that check. This
  // surface assigns ULTRA creators ONLY, so a non-ULTRA creator is rejected here
  // with the SAME 404 the VA route uses (va-assignments/route.ts:129-131).
  const creator = await prisma.user.findUnique({
    where: { id: creatorUserId },
    select: { plan: true, role: true },
  });
  if (
    !creator ||
    creator.plan !== ULTRA_MANAGED_PLAN ||
    creator.role !== "CREATOR"
  ) {
    return NextResponse.json(
      { error: "Ultra creator not found" },
      { status: 404 },
    );
  }

  const result = await assignEditorToStudent(
    platformOrgId,
    editorUserId,
    creatorUserId,
  );
  if (result.status === "exclusive-elsewhere") {
    return NextResponse.json({ error: result.message }, { status: 403 });
  }
  if (result.status === "invalid-editor") {
    return NextResponse.json({ error: "Editor not found" }, { status: 404 });
  }
  if (result.status === "invalid-student") {
    // ULTRA was already asserted above, so the only way the shared auto-attach
    // still refuses is a creator COMMITTED to a DIFFERENT org — surface a
    // readable cross-org 409 (mirrors the VA path's cross-org rejection), never
    // steal the creator.
    return NextResponse.json(
      { error: "That creator belongs to a different organization." },
      { status: 409 },
    );
  }

  // Idempotent upsert (existing pair → same row) returns ok — matching the
  // shared lib's many↔many semantics; a double-assign is a graceful no-op.
  return NextResponse.json({ ok: true, id: result.id });
}

const unassignSchema = z.object({
  editorUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** DELETE — remove an editor↔creator link on the platform org (idempotent). */
export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = unassignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const platformOrgId = await resolvePlatformOrgId();
  // No platform org yet → nothing to unassign (idempotent no-op, like the
  // shared unassignEditor's own delete-of-absent behaviour).
  if (!platformOrgId) return NextResponse.json({ ok: true });

  await unassignEditor(
    platformOrgId,
    parsed.data.editorUserId,
    parsed.data.creatorUserId,
  );
  return NextResponse.json({ ok: true });
}

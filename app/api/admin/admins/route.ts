/**
 * /api/admin/admins — WHO IS AN ADMIN, AND WHAT ARE THEY ALLOWED TO DO.
 *
 * Owner, verbatim (2026-08-26): *"allow me to create admin accounts with
 * different priveledges"*.
 *
 *   GET  — every admin account: full admins and scoped ones, with their
 *          capabilities.
 *   POST — set an account's admin role and/or its capability list. This is
 *          the grant AND the revoke: an empty list revokes scoped admin
 *          access entirely, because "is a scoped admin" IS "holds at least
 *          one capability" (lib/admin/capabilities.ts).
 *
 * ═══ THE SECURITY BOUNDARY OF THE WHOLE FEATURE ════════════════════════════
 * `requireAdmin()` — NO ARGUMENT. That means FULL admin only, and it is the
 * one thing in this feature that must never be relaxed: a scoped admin that
 * could reach this route could grant itself every capability, which makes the
 * scoping decorative. There is deliberately no capability that unlocks this
 * file, so no grant issued through it can ever widen who may issue grants.
 * Asserted by __tests__/admin-capabilities/escalation-guard.test.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  ADMIN_GRANTS,
  ADMIN_GRANT_LABELS,
  ADMIN_GRANT_PRESETS,
  ADMIN_SURFACES,
  ADMIN_SURFACE_IDS,
  GRANT_IS_SENSITIVE,
  sanitizeGrants,
  type AdminGrant,
} from "@/lib/admin/surfaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface AdminAccountRow {
  readonly id: string;
  readonly email: string | null;
  readonly name: string | null;
  /** "ADMIN" for a full admin; anything else is a scoped one. */
  readonly adminRole: string;
  readonly capabilities: readonly AdminGrant[];
}

const postSchema = z.object({
  /** Either is enough; `email` is what an owner typing into a box actually has. */
  userId: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  /** Full admin or not. Omitted ⇒ unchanged. */
  fullAdmin: z.boolean().optional(),
  /**
   * The complete capability list to store. NOT a delta — the screen sends the
   * whole set of ticked boxes, so a revoke is just a shorter array and there
   * is no "remove" verb to forget to call.
   */
  capabilities: z.array(z.string()).optional(),
});

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const rows = await prisma.user.findMany({
    where: {
      OR: [{ adminRole: "ADMIN" }, { adminCapabilities: { isEmpty: false } }],
    },
    select: { id: true, email: true, name: true, adminRole: true, adminCapabilities: true },
    orderBy: [{ adminRole: "asc" }, { email: "asc" }],
    take: 200,
  });

  const admins: AdminAccountRow[] = rows.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    adminRole: u.adminRole,
    capabilities: sanitizeGrants(u.adminCapabilities),
  }));

  return NextResponse.json(
    {
      admins,
      /**
       * The grant screen renders whatever the registry holds, so adding a
       * surface needs zero edits here or in the component. `capabilities` keeps
       * its key name: the column, the token field and this payload all still
       * say "capabilities", only the VOCABULARY inside changed (owner
       * 2026-08-27: *"pages as a higher level thing"*).
       */
      allCapabilities: ADMIN_GRANTS,
      grantLabels: ADMIN_GRANT_LABELS,
      grantSensitive: GRANT_IS_SENSITIVE,
      presets: ADMIN_GRANT_PRESETS,
      surfaces: ADMIN_SURFACE_IDS.filter((id) => ADMIN_SURFACES[id].grantable).map(
        (id) => ({
          id,
          label: ADMIN_SURFACES[id].label,
          group: ADMIN_SURFACES[id].group,
          actions: ADMIN_SURFACES[id].actions.map((a) => `${id}.${a}`),
        }),
      ),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "A userId or email is required." },
      { status: 400 },
    );
  }
  const { userId, email, fullAdmin, capabilities } = parsed.data;
  if (!userId && !email) {
    return NextResponse.json(
      { error: "A userId or email is required." },
      { status: 400 },
    );
  }

  const target = await prisma.user.findFirst({
    where: userId
      ? { id: userId }
      : { email: (email as string).trim().toLowerCase() },
    select: { id: true },
  });
  if (!target) {
    return NextResponse.json({ error: "No account with that email." }, { status: 404 });
  }

  // Anything unrecognised in the request is DROPPED, never stored. A future
  // grant name typed by hand grants nothing rather than sitting in the column
  // waiting for a build that understands it. `sanitizeGrants` also drops
  // `page:admins` (ungrantable — no grant may unlock this file) and any action
  // whose page grant is absent, so neither is storable even from curl.
  const nextCapabilities =
    capabilities === undefined ? undefined : sanitizeGrants(capabilities);

  const updated = await prisma.user.update({
    where: { id: target.id },
    data: {
      ...(fullAdmin === undefined ? {} : { adminRole: fullAdmin ? "ADMIN" : "USER" }),
      ...(nextCapabilities === undefined ? {} : { adminCapabilities: nextCapabilities }),
    },
    select: { id: true, email: true, name: true, adminRole: true, adminCapabilities: true },
  });

  return NextResponse.json(
    {
      admin: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        adminRole: updated.adminRole,
        capabilities: sanitizeGrants(updated.adminCapabilities),
      } satisfies AdminAccountRow,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

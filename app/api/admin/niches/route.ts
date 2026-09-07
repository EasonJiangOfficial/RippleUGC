/**
 * Admin Niche CRUD — manages the shared niche taxonomy.
 *
 * GET    /api/admin/niches — list all niches with usage counts
 * POST   /api/admin/niches — create a niche
 * PATCH  /api/admin/niches — update a niche (rename / describe / reorder)
 * DELETE /api/admin/niches — delete a niche
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAny } from "@/lib/admin-auth";
import type { AdminGrant } from "@/lib/admin/surfaces";

/**
 * SHARED ROUTE — read by the UGC Deals tab AND the Inspiration tab, so gating
 * it on one grant would make the other tab unusable for the admin who
 * legitimately holds it. ANY-of, never all-of.
 */
const NICHES_GRANTS: readonly AdminGrant[] = [
  "page:campaigns",
  "page:inspiration-content",
];
import {
  listNiches,
  createNiche,
  updateNiche,
  deleteNiche,
  createNicheSchema,
  updateNicheSchema,
  deleteNicheSchema,
} from "@/lib/inspiration/niches";

export async function GET() {
  const { error } = await requireAdminAny(NICHES_GRANTS);
  if (error) return error;

  const niches = await listNiches();
  return NextResponse.json({ niches });
}

export async function POST(req: NextRequest) {
  const { error } = await requireAdminAny(NICHES_GRANTS);
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createNicheSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const niche = await createNiche(parsed.data);
    return NextResponse.json({ niche }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create niche";
    if (message.includes("Unique constraint")) {
      return NextResponse.json(
        { error: "A niche with that name already exists" },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdminAny(NICHES_GRANTS);
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = updateNicheSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const niche = await updateNiche(parsed.data);
    return NextResponse.json({ niche });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update niche";
    if (message.includes("Record to update not found")) {
      return NextResponse.json({ error: "Niche not found" }, { status: 404 });
    }
    if (message.includes("Unique constraint")) {
      return NextResponse.json(
        { error: "A niche with that name already exists" },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdminAny(NICHES_GRANTS);
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = deleteNicheSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    await deleteNiche(parsed.data.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete niche";
    if (message.includes("Record to delete does not exist")) {
      return NextResponse.json({ error: "Niche not found" }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

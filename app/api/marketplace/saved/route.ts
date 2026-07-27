/**
 * /api/marketplace/saved — DISABLED (owner directive 2026-07-17).
 *
 * The brand shortlist backed the /marketplace directory, which has been taken
 * down. All methods (GET/POST/DELETE) now return 404. The original
 * implementation is preserved (commented) below — restore by deleting the
 * disabled handlers and un-commenting the block (strip the leading "// ").
 */
import { NextResponse } from "next/server";

export function GET(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

export function POST(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

export function DELETE(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

// ----------------------------------------------------------------------------
// ORIGINAL IMPLEMENTATION (disabled — restore by un-commenting) ---------------
// ----------------------------------------------------------------------------
// import { NextRequest, NextResponse } from "next/server";
// import { z } from "zod";
// import { requireBrandSession } from "@/lib/brand-auth";
// import {
//   saveCreator,
//   unsaveCreator,
//   listSavedCreators,
// } from "@/lib/marketplace/saved";
//
// /** Body for POST/DELETE — a single public creator slug. */
// const slugBodySchema = z.object({
//   slug: z.string().trim().min(1).max(120),
// });
//
// /** Parse + validate the JSON body, or return a 400 NextResponse. */
// async function readSlug(
//   req: NextRequest,
// ): Promise<{ slug: string } | { error: NextResponse }> {
//   let body: unknown;
//   try {
//     body = await req.json();
//   } catch {
//     return { error: NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }) };
//   }
//   const parsed = slugBodySchema.safeParse(body);
//   if (!parsed.success) {
//     return { error: NextResponse.json({ error: "A creator slug is required." }, { status: 400 }) };
//   }
//   return { slug: parsed.data.slug };
// }
//
// export async function GET() {
//   const brand = await requireBrandSession();
//   if (brand.error) return brand.error;
//
//   const creators = await listSavedCreators(brand.brandId);
//   return NextResponse.json({ creators });
// }
//
// export async function POST(req: NextRequest) {
//   const brand = await requireBrandSession();
//   if (brand.error) return brand.error;
//
//   const parsed = await readSlug(req);
//   if ("error" in parsed) return parsed.error;
//
//   const result = await saveCreator(brand.brandId, parsed.slug);
//   if (!result.ok) {
//     return NextResponse.json({ error: result.error }, { status: result.status });
//   }
//   return NextResponse.json({ ok: true });
// }
//
// export async function DELETE(req: NextRequest) {
//   const brand = await requireBrandSession();
//   if (brand.error) return brand.error;
//
//   const parsed = await readSlug(req);
//   if ("error" in parsed) return parsed.error;
//
//   const result = await unsaveCreator(brand.brandId, parsed.slug);
//   if (!result.ok) {
//     return NextResponse.json({ error: result.error }, { status: result.status });
//   }
//   return NextResponse.json({ ok: true });
// }

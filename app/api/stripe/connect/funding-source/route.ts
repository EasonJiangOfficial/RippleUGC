import { NextResponse } from "next/server";
import { STRIPE_CONNECT_ENABLED } from "@/lib/feature-flags";
import { requireBrandSession } from "@/lib/brand-auth";
import { getBrandFundingSourceStatus } from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function GET() {
  if (!STRIPE_CONNECT_ENABLED) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const source = await getBrandFundingSourceStatus(brandId);
  return NextResponse.json(source);
}

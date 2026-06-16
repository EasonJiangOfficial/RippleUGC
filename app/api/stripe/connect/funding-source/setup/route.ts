import { NextResponse } from "next/server";
import { STRIPE_CONNECT_ENABLED } from "@/lib/feature-flags";
import { requireBrandSession } from "@/lib/brand-auth";
import { createBrandFundingSetupIntent } from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function POST() {
  if (!STRIPE_CONNECT_ENABLED) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const setupIntent = await createBrandFundingSetupIntent(brandId);
  return NextResponse.json({
    setupIntentId: setupIntent.id,
    clientSecret: setupIntent.client_secret,
  });
}

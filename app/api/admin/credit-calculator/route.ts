import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { creditCalculatorEconomicsPayload } from "@/lib/admin/credit-plan-economics";

export const dynamic = "force-dynamic";

/** Full-admin-only because this response contains Ripple's direct costs and margins. */
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  return NextResponse.json(creditCalculatorEconomicsPayload(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}

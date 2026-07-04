import { NextResponse } from "next/server";
import { subDays } from "date-fns";
import { requireVa } from "@/lib/va/auth";
import { getVaSelfPerformance } from "@/lib/va/analytics";

export async function GET(req: Request) {
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const period = new URL(req.url).searchParams.get("period") ?? "30d";
  const since =
    period === "7d"
      ? subDays(new Date(), 7)
      : period === "90d"
        ? subDays(new Date(), 90)
        : subDays(new Date(), 30);

  return NextResponse.json({
    performance: await getVaSelfPerformance(vaUserId, creatorIds, { since }),
    period,
  });
}

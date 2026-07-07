/**
 * Ultra in-app apply eligibility — creator-only, not brand or VA staff.
 */
import { prisma } from "@/lib/prisma";
import { VA_ROLE } from "@/lib/va/auth";

export type UltraApplyBlockReason = "brand" | "va-staff";

export async function getUltraApplyBlockReason(
  userId: string,
  role: string | undefined,
): Promise<UltraApplyBlockReason | null> {
  if (role === "BRAND") return "brand";

  const vaSeat = await prisma.brandTeamMember.findFirst({
    where: { userId, role: VA_ROLE },
    select: { id: true },
  });
  if (vaSeat) return "va-staff";

  return null;
}

export function ultraApplyBlockMessage(
  reason: UltraApplyBlockReason,
): string {
  switch (reason) {
    case "brand":
      return "Brand accounts cannot apply for Ultra. Ultra is for creators.";
    case "va-staff":
      return "VA staff accounts cannot apply for Ultra.";
  }
}

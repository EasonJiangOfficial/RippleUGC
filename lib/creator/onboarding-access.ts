import { prisma } from "@/lib/prisma";
import { sessionIsEditor } from "@/lib/editor/session";

/** Read current seats before rendering creator setup; JWT membership claims can lag an invite. */
export async function editorOnlyOnboardingHome(userId: string): Promise<"/editor" | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true,
      teamMemberships: { select: { role: true } },
    },
  });
  if (!user) return null;
  return sessionIsEditor(user) ? "/editor" : null;
}
